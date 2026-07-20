/**
 * Rebuild-from-folder authoring — replaces runExperience()'s schema-driven
 * storyboard->critics->buildHtml() path (pipeline.ts, beat-player-template.ts)
 * for THIS flow only. That generic-engine path is what produced the rejected
 * candidate-#2 Reciprocals build; the approved Reciprocals/Factors lessons
 * were hand-authored HTML instead (single file, renderBeat() ladder, loc/t()
 * trilingual, inline SVG fractions). This gives an LLM agent real file tools
 * (Read/Write/Edit/Bash/Glob/Grep) and a real prior-approved HTML+test pair as
 * a structural few-shot, so it authors the same way a human did — not by
 * filling in a JSON schema that gets rendered by a generic template engine.
 *
 * Same real-tool-session shape as agents-claude/agents/pmew-builder/
 * capability-agent.ts: one continuous query() with file tools, ending in a
 * single forced "submit_authoring_done" tool call. Unlike that agent, this one
 * writes directly into the run folder (not a scratch copy) — the target files
 * (exp.file_name + its sibling walkthrough test) are new, isolated files, not
 * edits to the shared engine, so there's nothing to gate before adopting.
 *
 * The agent's own "tests pass" claim is never trusted — verifyLessonFile()
 * (harness/tools/lesson-verify.ts) independently re-checks after every
 * attempt, and its failures become the next attempt's continuation note, the
 * same retry-with-feedback shape rung-build-loop.ts uses for PMEW capabilities.
 */
import { query, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { recordClaudeUsage } from '../../shared/cost-tracker.ts';
import { CLAUDE_MODEL_OPUS, requireAnthropicKey } from '../../shared/claude-client.ts';
import { verifyLessonFile } from '../../shared/lesson-verify.ts';
import { findManipulatives } from '../../manipulatives/extract-manipulative.ts';
import type { ExperienceDescriptor } from '../../shared/types.ts';

export interface FewShotPair {
  /** Absolute path to a prior-approved, fully self-contained lesson HTML file. */
  htmlPath: string;
  /** Absolute path to that file's sibling *.walkthrough.test.ts. */
  testPath: string;
  /** Human label for the prompt, e.g. "Reciprocals / context_model_work". */
  label: string;
}

export interface AuthorLessonHtmlOptions {
  /** The run folder containing spec.json, learning_design.json, plan.json,
   *  manipulative_design_brief.json, asset_production_plan.json,
   *  interaction_checks.json, and (if present) USER-DECISIONS-*.md. The agent
   *  Reads these itself — they are not re-serialized into the prompt. */
  runDir: string;
  exp: ExperienceDescriptor;
  fewShotPairs: FewShotPair[];
  /** Set when re-invoked from the review loop with human annotations folded in. */
  fixInstructions?: string;
  /** lesson-engine root — used to run `npx vitest run` during verification. */
  repoRoot: string;
  /** 'fixture' authors a minimal standalone page exercising ONLY the chosen
   *  manipulative in isolation (gate 1 — "engine first, verified in isolation",
   *  per BUILD-PLAN-reciprocals.md's Phase A discipline), written to
   *  runDir/checkpoints/engine-fixture.html rather than exp.file_name. Defaults
   *  to 'lesson' (a full experience file). */
  mode?: 'fixture' | 'lesson';
}

export interface AuthorLessonHtmlResult {
  htmlPath: string;
  testPath: string;
  attempts: number;
}

/** Same total-attempts shape as rung-build-loop.ts's MAX_GATE_RETRIES_PER_CAPABILITY —
 *  a component that never converges must fail loudly, not loop forever. */
const MAX_AUTHOR_ATTEMPTS = 4;

/** Maximum time (ms) to wait for the agent query stream to produce REAL progress
 *  (genuine token streaming via includePartialMessages, tool activity, or a full
 *  SDK message — NOT connection keepalive dribble). If nothing real arrives within
 *  this window the stream has hung silently (TCP drop mid-stream, Bedrock overload
 *  that never returns an error chunk). We abort and throw so the attempt counter
 *  increments and the next attempt starts fresh. */
const NO_PROGRESS_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

/** Hard per-attempt wall-clock cap — armed ONCE per attempt, NEVER reset.
 *  Backstop for the Bedrock large-context "trickle-stall" (observed 2026-07-10:
 *  a message dribbles in every few minutes forever — 32→33 msgs over 5 min, 15+
 *  min with no HTML written — so any message-reset idle timer never fires).
 *  Calibrated against the longest observed HEALTHY authoring attempt (18m26s,
 *  run mrbyr1d0-inj5sd) plus margin. Do not lower below ~20 minutes. */
const ATTEMPT_WALL_CLOCK_CAP_MS = 25 * 60 * 1000; // 25 minutes

/** Base backoff before retrying after a session error (stall / timeout / stream
 *  drop). Doubles per attempt: 30s → 60s → 120s. Bedrock stalls are often
 *  load/throttle-shaped; retrying instantly tends to hit the same wall (the
 *  2026-07-10 run stalled at the same point three times in a row). */
const SESSION_ERROR_BACKOFF_BASE_MS = 30_000;

/** How often to emit a "still authoring…" progress tick while the stream is
 *  alive. Makes the run's liveness visible to log-based observers (the
 *  dashboard's updated_at / "Now:" line) during the long, otherwise-silent body
 *  of an authoring attempt — so a healthy run is never mistaken for a stalled one. */
const HEARTBEAT_INTERVAL_MS = 60 * 1000; // 60 seconds

/** Assistant TEXT (the model "talking") can arrive in bursts; throttle those log
 *  lines to at most one per this window so the activity feed stays readable.
 *  Tool ACTIONS (Write/Bash/…) are always logged — they are the real signal. */
const ACTIVITY_TEXT_THROTTLE_MS = 15 * 1000;

// ─── Mid-experience resume ────────────────────────────────────────────────────
// When authoring freezes and the dashboard restarts, a FRESH process can resume
// the exact SDK session that was in flight instead of re-authoring the whole
// experience from scratch. This is deliberately conservative — see the safety
// design (adversarial review found the SDK's interrupt() is a no-op for
// string-prompt queries, and process.exit doesn't kill the SDK's CLI child on
// Windows, so resume must not assume "the old writer is dead"):
//   • Resume is used ONLY cross-process, ONLY on attempt 1 of a fresh call.
//   • It uses the FULL author prompt + a preamble that says "rewrite from
//     scratch, do NOT trust the partial files on disk" — a crash truncates the
//     on-disk HTML mid-write, so it is never treated as ground truth.
//   • forkSession:true → the resumer writes a NEW transcript and can never
//     corrupt one an orphaned CLI child may still be appending to.

/** Below this size the on-disk HTML means "no real authoring happened yet", so a
 *  present session id is not worth resuming — fall back to a fresh write. Guards
 *  against resuming against a near-empty transcript. */
const RESUME_MIN_HTML_BYTES = 2048;

/** A resumed session must emit its first (init) message within this window, else
 *  the reconnect stalled and we abandon it fast rather than burning the full
 *  10-min idle window before falling back to a fresh attempt. */
const RESUME_INIT_TIMEOUT_MS = 60_000;

/** A FRESH attempt must emit its first (init) message within this window, else the
 *  SDK CLI child stalled at STARTUP — the stream never produced a single message
 *  (throttled auth handshake / dropped connection before first token / spawn wedge),
 *  which otherwise sits undetected until the 10-min idle window elapses. Larger than
 *  the resume window: a cold start legitimately takes longer than a reconnect (spawn +
 *  MCP server init + time-to-first-token), so this must not false-abort a slow-but-live
 *  start. */
const FRESH_INIT_TIMEOUT_MS = 180_000; // 3 minutes

/** Turn budget for a resumed attempt — slightly above the fresh 100 to hedge the
 *  unverified chance the CLI counts loaded transcript history toward --max-turns. */
const RESUME_MAX_TURNS = 120;

/** Orphan-writer guard: if the target HTML was modified more recently than this, a
 *  writer may still be actively writing it (possibly an orphaned CLI child from the
 *  dead process that Windows' process.exit didn't kill) — refuse to resume so two
 *  writers never share one file. Kept well below the dashboard restart time (~tens
 *  of seconds) so a genuinely-dead writer's file is stale and legitimate resumes
 *  still proceed. This is the ACTUAL orphan gate (the SDK doesn't expose the child
 *  pid, so the childPid probe is a no-op bonus). */
const HTML_WRITER_STALE_MS = 30_000;

interface SessionSidecar {
  sessionId: string;
  htmlPath: string;
  testPath: string;
  mode: 'lesson' | 'fixture';
  /** 'fix' when authored under review feedback; a base-author call NEVER resumes
   *  a 'fix' sidecar (the driving annotations are in-memory only and are gone). */
  phase: 'author' | 'fix';
  /** cwd passed to query() — resume only if it still matches (the session JSONL
   *  path is keyed on a sanitized cwd; any drift points at a different folder). */
  repoRoot: string;
  /** CLAUDE_CONFIG_DIR at capture time (or null) — resume only if it still matches. */
  configDir: string | null;
  /** SDK CLI child pid if the Query object exposes it; resume is refused if this
   *  pid is still alive (an orphaned writer would race the resumer on htmlPath). */
  childPid: number | null;
  updatedAt: string;
}

/** Sidecar path: runDir/checkpoints/.<tag>-session.json — inside the output
 *  folder (NOT under DATA_DIR), so it survives the dashboard's startup wipe. */
export function sessionSidecarPath(runDir: string, tag: string): string {
  return path.join(runDir, 'checkpoints', `.${tag}-session.json`);
}

/** Returns a resumable sessionId ONLY when every safety guard passes; else
 *  undefined (the caller then deletes any stale sidecar and authors fresh). */
function readResumableSessionId(
  sidecarPath: string,
  cur: { htmlPath: string; mode: 'lesson' | 'fixture'; repoRoot: string }
): string | undefined {
  let s: SessionSidecar;
  try {
    s = JSON.parse(fs.readFileSync(sidecarPath, 'utf8')) as SessionSidecar;
  } catch {
    return undefined; // missing or corrupt
  }
  if (!s || typeof s.sessionId !== 'string' || !s.sessionId) return undefined;
  if (s.phase !== 'author') return undefined;                     // never resume a fix session from a base author
  if (s.mode !== cur.mode || s.htmlPath !== cur.htmlPath) return undefined;
  if (s.repoRoot !== cur.repoRoot) return undefined;              // cwd drift → wrong project dir
  if ((s.configDir ?? null) !== (process.env.CLAUDE_CONFIG_DIR ?? null)) return undefined; // env drift
  // Real-progress proxy + orphan-writer guard: the target HTML must exist and be
  // non-trivial (real authoring happened), AND must not have been written very
  // recently — a fresh mtime means a writer (possibly an orphaned CLI child the
  // restart didn't kill) may still be active, and resuming would put two writers
  // on one file. After a normal restart the file is stale, so resumes still work.
  try {
    const st = fs.statSync(cur.htmlPath);
    if (st.size < RESUME_MIN_HTML_BYTES) return undefined;
    if (Date.now() - st.mtimeMs < HTML_WRITER_STALE_MS) return undefined; // a writer may still be active
  } catch {
    return undefined; // missing or unreadable
  }
  // Bonus (currently a no-op — the SDK Query object does not expose a child pid):
  // if a pid was recorded and that process is still alive, refuse. Do NOT rely on
  // this alone; the mtime-staleness check above is the working orphan gate.
  if (s.childPid != null) {
    let alive = false;
    try { process.kill(s.childPid, 0); alive = true; } catch { alive = false; }
    if (alive) return undefined;
  }
  return s.sessionId;
}

function writeSidecar(sidecarPath: string, s: Omit<SessionSidecar, 'configDir' | 'updatedAt'>): void {
  try {
    fs.mkdirSync(path.dirname(sidecarPath), { recursive: true });
    const full: SessionSidecar = { ...s, configDir: process.env.CLAUDE_CONFIG_DIR ?? null, updatedAt: new Date().toISOString() };
    fs.writeFileSync(sidecarPath, JSON.stringify(full, null, 2), 'utf8');
  } catch { /* best-effort — the sidecar is an optimization, never fatal */ }
}

/** Delete a session sidecar (best-effort). Exported so build-experiences.ts can
 *  clear it on an explicit rebuild or after an experience is approved. */
export function clearSessionSidecar(runDir: string, tag: string): void {
  try { fs.rmSync(sessionSidecarPath(runDir, tag), { force: true }); } catch { /* best-effort */ }
}

export async function authorLessonHtml(opts: AuthorLessonHtmlOptions): Promise<AuthorLessonHtmlResult> {
  requireAnthropicKey();

  const mode = opts.mode ?? 'lesson';
  // plan.json is normally self-generated, but buildExperiencesFromDisk accepts
  // arbitrary run folders, so file_name is not fully trusted. A name containing
  // a path separator or traversal segment (`../x.html`, `sub/x.html`) would let
  // authoring write outside the run folder. Require a plain basename.
  if (mode === 'lesson') {
    const fn = opts.exp.file_name;
    if (!fn || path.basename(fn) !== fn || fn.includes('..') || path.isAbsolute(fn)) {
      throw new Error(`author-lesson-html: unsafe experience file_name "${fn}" — must be a bare file name with no path separators.`);
    }
  }
  const htmlPath = mode === 'fixture'
    ? path.join(opts.runDir, 'checkpoints', 'engine-fixture.html')
    : path.join(opts.runDir, opts.exp.file_name);
  const testBase = mode === 'fixture' ? 'engine-fixture' : opts.exp.file_name.replace(/\.html$/i, '');
  const testPath = mode === 'fixture'
    ? path.join(opts.runDir, 'checkpoints', `${testBase}.walkthrough.test.ts`)
    : path.join(opts.runDir, `${testBase}.walkthrough.test.ts`);

  if (mode === 'fixture') fs.mkdirSync(path.dirname(htmlPath), { recursive: true });

  const tag = mode === 'fixture' ? 'engine-fixture' : opts.exp.type;
  const sidecarPath = sessionSidecarPath(opts.runDir, tag);
  const phase: 'author' | 'fix' = opts.fixInstructions ? 'fix' : 'author';

  // Cross-process resume candidate — used ONLY on attempt 1 of this fresh call.
  // A fix pass is always authored fresh (its annotations live only in memory),
  // so we clear any sidecar up front; the phase gate is the backstop.
  let resumeCandidate: string | undefined;
  if (opts.fixInstructions) {
    clearSessionSidecar(opts.runDir, tag);
  } else {
    resumeCandidate = readResumableSessionId(sidecarPath, { htmlPath, mode, repoRoot: opts.repoRoot });
    if (!resumeCandidate && fs.existsSync(sidecarPath)) clearSessionSidecar(opts.runDir, tag); // drop stale/unresumable
    if (resumeCandidate) {
      console.log(`  [author-lesson-html] ${opts.exp.type}: found a resumable session — attempt 1 will continue it.`);
    }
  }

  let continuationNote = opts.fixInstructions;
  let lastErrors: string[] = [];

  for (let attempt = 1; attempt <= MAX_AUTHOR_ATTEMPTS; attempt++) {
    console.log(`  [author-lesson-html] ${opts.exp.type}: authoring attempt ${attempt}/${MAX_AUTHOR_ATTEMPTS}...`);
    // Resume ONLY on attempt 1. Every attempt >=2 is a fresh full-buildPrompt
    // rewrite — this guarantees the clean-slate fallback is always reached, and
    // never resumes a session that could share a live/zombie writer.
    const resumeId = attempt === 1 ? resumeCandidate : undefined;
    try {
      await runAuthoringSession(opts, htmlPath, testPath, continuationNote, attempt, { sidecarPath, tag, phase, resumeId });
    } catch (err: any) {
      // Surface stream-idle timeouts as a retryable failure (attempt increments),
      // not a hard crash — the next attempt gets a fresh API connection.
      console.warn(`  [author-lesson-html] ${opts.exp.type}: attempt ${attempt} session error: ${err.message}`);
      // Any abandoned/idle-timed-out session must never be resumable across a
      // restart landing in the pre-next-message window — clear unconditionally,
      // regardless of whether this attempt itself was a resume.
      clearSessionSidecar(opts.runDir, tag);
      resumeCandidate = undefined;
      continuationNote = `Previous attempt failed (session error: ${err.message}). Start fresh — write both files from scratch.`;
      lastErrors = [err.message];
      // Backoff before the retry: stalls are often load/throttle-shaped on
      // Bedrock, and an instant retry tends to hit the exact same wall.
      if (attempt < MAX_AUTHOR_ATTEMPTS) {
        const waitMs = SESSION_ERROR_BACKOFF_BASE_MS * 2 ** (attempt - 1);
        console.warn(`  [author-lesson-html] ${opts.exp.type}: backing off ${Math.round(waitMs / 1000)}s before attempt ${attempt + 1}...`);
        await new Promise(res => setTimeout(res, waitMs));
      }
      continue;
    }

    const result = await verifyLessonFile(htmlPath, testPath, opts.repoRoot, {
      requireTrilingual: mode !== 'fixture',
      expType: mode === 'lesson' ? opts.exp.type : undefined,
      runDir: mode === 'lesson' ? opts.runDir : undefined,
    });
    if (result.ok) {
      console.log(`  [author-lesson-html] ${opts.exp.type}: verified clean on attempt ${attempt}.`);
      clearSessionSidecar(opts.runDir, tag);
      return { htmlPath, testPath, attempts: attempt };
    }

    lastErrors = result.errors;
    console.warn(`  [author-lesson-html] ${opts.exp.type}: attempt ${attempt} failed verification:\n${lastErrors.join('\n')}`);
    // Never re-resume after a verification failure: the next attempt is a fresh
    // full-buildPrompt rewrite (keeping the "start over if the whole approach was
    // wrong" escape hatch), exactly as before this feature existed.
    resumeCandidate = undefined;
    continuationNote =
      `Your previous attempt failed independent verification (NOT your own test run — a separate, ` +
      `authoritative check). Fix these specific issues in the existing files (don't start over unless ` +
      `the failures mean the whole approach was wrong):\n\n${lastErrors.join('\n\n')}`;
  }

  // Exhausted all attempts, all failing verification. Clear the sidecar so a
  // later re-run never RESUMES this verify-failed session (the verify-fail branch
  // above only nulls resumeCandidate in-memory; without this the last attempt's
  // sidecar survives on disk and would be honored on the next process).
  clearSessionSidecar(opts.runDir, tag);
  throw new Error(
    `author-lesson-html: "${opts.exp.type}" did not pass verification after ${MAX_AUTHOR_ATTEMPTS} attempts. ` +
    `Last errors:\n${lastErrors.join('\n')}`
  );
}

const SubmitDoneShape = {
  html_file_written: z.string().describe('Absolute path to the lesson HTML file you wrote.'),
  test_file_written: z.string().describe('Absolute path to the sibling *.walkthrough.test.ts you wrote.'),
  summary: z.string().describe('One paragraph: what you built and how you verified it yourself.'),
};

/** Prepended to the FULL author prompt on a resumed attempt. Honest, neutral
 *  wording (no false "you were interrupted / your work is complete" claims), and
 *  it explicitly forbids trusting the on-disk partial files — a stopped process
 *  can leave them truncated. The resume restores conversation CONTEXT, not file
 *  integrity, so the agent must rewrite complete files from scratch. */
function buildResumePreamble(htmlPath: string, testPath: string): string {
  return (
    `== RESUMED SESSION ==\n` +
    `This authoring session was resumed after the previous process stopped. Your prior\n` +
    `planning context (references read, screen plan, chosen assets) MAY be restored in this\n` +
    `conversation. Do NOT read, trust, or edit any partial files that may exist at:\n` +
    `  ${htmlPath}\n  ${testPath}\n` +
    `A stopped process can leave those files TRUNCATED. Produce the COMPLETE final files now\n` +
    `by writing them from scratch (overwrite whatever is on disk), following every step below\n` +
    `in full. If your restored context is missing anything, treat the steps below as\n` +
    `authoritative and complete them as a fresh authoring task.\n` +
    `== END RESUMED SESSION ==`
  );
}

interface ResumeControl {
  sidecarPath: string;
  tag: string;
  phase: 'author' | 'fix';
  /** When set, this attempt resumes (forks) the given SDK session id. */
  resumeId: string | undefined;
}

/** Collapse whitespace and clip to `max` chars for a one-line log entry. */
function oneLine(s: string, max: number): string {
  const c = String(s).replace(/\s+/g, ' ').trim();
  return c.length > max ? c.slice(0, max) + '…' : c;
}

/** Human one-liner for a tool_use block — the concrete "activity" the agent is
 *  performing right now (which file it's writing, what command it's running). */
function describeToolUse(block: { name?: string; input?: Record<string, unknown> }): string {
  const name = block?.name ?? 'tool';
  const inp = block?.input ?? {};
  const base = (p: unknown) => { const s = String(p ?? ''); return s.split(/[\\/]/).pop() || s; };
  switch (name) {
    case 'Write': return `→ writing ${base(inp.file_path)}`;
    case 'Edit':  return `→ editing ${base(inp.file_path)}`;
    case 'Read':  return `→ reading ${base(inp.file_path)}`;
    case 'Bash':  return `→ running: ${oneLine(String(inp.command ?? ''), 90)}`;
    case 'Glob':  return `→ searching files: ${oneLine(String(inp.pattern ?? ''), 60)}`;
    case 'Grep':  return `→ searching text: ${oneLine(String(inp.pattern ?? ''), 60)}`;
    default:
      if (name.includes('submit_authoring_done')) return '→ submitting finished work for verification';
      return `→ ${name}`;
  }
}

/** Extract a concise activity/communication line from an SDK stream message, or
 *  null when there's nothing worth surfacing. 'action' = a tool call (always
 *  logged); 'text' = the model talking (throttled). Defensive against the exact
 *  SDK message shape — anything unexpected simply yields null. */
function describeActivity(msg: unknown): { kind: 'action' | 'text'; text: string } | null {
  const m = msg as { type?: string; message?: { content?: unknown } };
  const content = m?.message?.content;
  if (m?.type === 'assistant' && Array.isArray(content)) {
    // Prefer the concrete action (a tool call) over the surrounding narration.
    const toolBlock = content.find((b: any) => b?.type === 'tool_use');
    if (toolBlock) return { kind: 'action', text: describeToolUse(toolBlock as any) };
    const textBlock = content.find((b: any) => b?.type === 'text' && typeof b.text === 'string' && b.text.trim());
    if (textBlock) return { kind: 'text', text: '💬 ' + oneLine((textBlock as { text: string }).text, 160) };
    return null;
  }
  if (m?.type === 'user' && Array.isArray(content)) {
    // Only surface tool ERRORS from results — successful results would flood the feed.
    const err = content.some((b: any) => b?.type === 'tool_result' && b?.is_error);
    if (err) return { kind: 'action', text: '⚠ a tool call returned an error (the agent will react)' };
    return null;
  }
  return null;
}

/** True when an SDK stream message represents REAL forward progress — genuine
 *  token streaming (partial-message deltas), tool activity, or a complete SDK
 *  message. Everything else (pings, status/rate-limit chatter) is keepalive
 *  dribble: it proves the socket is alive but NOT that the model is working, so
 *  it must not reset the no-progress watchdog (the 2026-07-10 trickle-stall
 *  limped for 15+ minutes on exactly such dribble). */
function isRealProgress(msg: unknown): boolean {
  const m = msg as { type?: string; event?: { type?: string } };
  if (m?.type === 'stream_event') {
    const t = m.event?.type;
    return t === 'message_start' || t === 'content_block_start' || t === 'content_block_delta';
  }
  return m?.type === 'assistant' || m?.type === 'user' || m?.type === 'system' || m?.type === 'result';
}

async function runAuthoringSession(
  opts: AuthorLessonHtmlOptions,
  htmlPath: string,
  testPath: string,
  continuationNote: string | undefined,
  attempt: number,
  resume: ResumeControl
): Promise<void> {
  const base = buildPrompt(opts, htmlPath, testPath, continuationNote, attempt);
  // A resumed attempt uses the FULL author prompt plus a preamble that forbids
  // trusting the (possibly mid-write-truncated) on-disk files and mandates a
  // complete rewrite from restored context — never a "read the partial + finish".
  const prompt = resume.resumeId ? buildResumePreamble(htmlPath, testPath) + '\n\n' + base : base;

  let done = false;

  const submitDone = tool(
    'submit_authoring_done',
    'Call this exactly once, as your last step, after you have written both files and your own test run passes.',
    SubmitDoneShape,
    async () => {
      done = true;
      return { content: [{ type: 'text' as const, text: 'received' }] };
    }
  );

  const serverName = 'lesson-authoring';
  const server = createSdkMcpServer({ name: serverName, version: '0.0.1', tools: [submitDone] });

  // Ring buffer of the CLI child's most recent stderr lines — teed to our log as
  // they arrive AND appended to every watchdog error, so the next Bedrock
  // throttle/timeout is visible in the trace instead of silently swallowed.
  const stderrLines: string[] = [];
  const onStderr = (data: string) => {
    const line = oneLine(data, 300); // clip BEFORE storing — stderrTail() feeds error
    if (!line) return;               // messages and thus the next attempt's continuation note
    stderrLines.push(line);
    if (stderrLines.length > 40) stderrLines.shift();
    console.error(`  [author-lesson-html] ${opts.exp.type} [cli stderr] ${line}`);
  };
  const stderrTail = () => stderrLines.length
    ? `\nLast CLI stderr:\n${stderrLines.slice(-8).join('\n')}`
    : ' (no CLI stderr captured)';

  // ── Bedrock safe mode (default ON; set AUTHOR_BEDROCK_SAFE_MODE=0 to revert) ──
  // 2026-07-10: raw Bedrock probes streamed EVERY tested shape cleanly (31K/67K
  // input, 8K/20K output, both models), yet the CLI's large-generation turns
  // trickle-stall. The probes never exercised three features the CLI adds:
  //   (1) extended thinking — SDK default is { type: 'adaptive' }, i.e. it has
  //       been ON for every authoring session;
  //   (2) prompt caching (incl. tool definitions);
  //   (3) unbounded per-turn output length.
  // Safe mode strips all three for the authoring child only. If authoring works
  // in safe mode, the stall is one of these interactions on Bedrock (thinking is
  // the prime suspect), not the transport.
  const safeMode = process.env.AUTHOR_BEDROCK_SAFE_MODE !== '0';
  if (safeMode) {
    console.log(`  [author-lesson-html] ${opts.exp.type}: Bedrock safe mode ON (thinking disabled, prompt cache off, 16K output cap). Set AUTHOR_BEDROCK_SAFE_MODE=0 to revert.`);
  }

  const q = query({
    prompt,
    options: {
      model: CLAUDE_MODEL_OPUS,
      cwd: opts.repoRoot,
      ...(safeMode ? {
        thinking: { type: 'disabled' as const },
        // Spread of process.env preserves full inheritance (incl. CLAUDE_CONFIG_DIR,
        // which resume depends on) — we only ADD the two safe-mode knobs.
        env: {
          ...(process.env as Record<string, string>),
          DISABLE_PROMPT_CACHING: '1',
          CLAUDE_CODE_MAX_OUTPUT_TOKENS: '16384',
        },
      } : {}),
      mcpServers: { [serverName]: server },
      allowedTools: ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', `mcp__${serverName}__submit_authoring_done`],
      permissionMode: 'bypassPermissions',
      // 100 (was 80): the chunked-write mandate in buildPrompt deliberately
      // spends more, smaller turns instead of one giant streamed response (the
      // request shape Bedrock's large-context path kept timing out on).
      maxTurns: resume.resumeId ? RESUME_MAX_TURNS : 100,
      // Emit partial-message stream events so the no-progress watchdog can tell
      // genuine token streaming from keepalive dribble (the trickle-stall signature).
      includePartialMessages: true,
      // Tee the CLI child's stderr into our log (see onStderr above).
      stderr: onStderr,
      // forkSession → the resumer writes a NEW transcript, so it can never corrupt
      // (or be corrupted by) a JSONL an orphaned CLI child may still be appending
      // to. When we pass `env` (safe mode above) it is a SUPERSET of process.env,
      // so the subprocess still inherits CLAUDE_CONFIG_DIR and resume still
      // resolves the same project dir.
      ...(resume.resumeId ? { resume: resume.resumeId, forkSession: true } : {}),
    },
  });

  type ResultUsage = { usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null }; total_cost_usd: number };
  let resultMessage: ResultUsage | null = null;

  // Wrap the stream in THREE watchdogs:
  //   1. no-progress timeout — resets ONLY on real progress (token deltas / tool
  //      activity / full messages), never on keepalive dribble;
  //   2. init timeout — the first message must arrive fast (startup stall);
  //   3. wall-clock cap — armed once per attempt, NEVER reset; the backstop for
  //      the trickle-stall, which dribbles just enough to evade any resettable timer.
  await new Promise<void>((resolve, reject) => {
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let wallTimer: ReturnType<typeof setTimeout> | null = null;
    // A resumed attempt also arms a short init watchdog (armed in the loop below):
    // if the reconnect produces no message within RESUME_INIT_TIMEOUT_MS we abandon
    // it fast rather than waiting out the full 10-min idle window before falling
    // back to a fresh attempt.
    let initTimer: ReturnType<typeof setTimeout> | null = null;
    // Once we've resolved/rejected, this attempt is over — the settled guard
    // stops a late stream error or a second timer tick from double-settling,
    // and stops the loop below from consuming (and acting on) messages from a
    // session we've already abandoned.
    let settled = false;

    const finish = (fn: (arg?: any) => void, arg?: any) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      if (initTimer) clearTimeout(initTimer);
      if (wallTimer) clearTimeout(wallTimer);
      fn(arg);
    };

    const resetTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        // CRITICAL: interrupt the underlying query BEFORE rejecting. Otherwise
        // the abandoned "zombie" session keeps running and still holds Write/Edit
        // access to htmlPath/testPath — it could overwrite the next attempt's
        // verified-clean output after verification, silently shipping unreviewed
        // content. interrupt() signals the SDK to stop the turn; the settled
        // guard + `break` below stop us reacting to anything it emits after.
        try { void (q as { interrupt?: () => Promise<void> }).interrupt?.(); } catch { /* best-effort */ }
        finish(reject, new Error(
          `author-lesson-html: no real progress (token streaming / tool activity) for ` +
          `${NO_PROGRESS_TIMEOUT_MS / 60_000} minutes — stream hung or dropped mid-attempt. ` +
          `Interrupted the session; will retry on next attempt.` + stderrTail()
        ));
      }, NO_PROGRESS_TIMEOUT_MS);
    };

    (async () => {
      resetTimer();
      // Wall-clock cap — armed ONCE, never reset. Dribble can reset the
      // no-progress window forever; it cannot extend this cap. A healthy attempt
      // does not reach it (longest observed: 18m26s — see the constant's comment).
      wallTimer = setTimeout(() => {
        try { void (q as { interrupt?: () => Promise<void> }).interrupt?.(); } catch { /* best-effort */ }
        finish(reject, new Error(
          `author-lesson-html: attempt exceeded the ${ATTEMPT_WALL_CLOCK_CAP_MS / 60_000}-minute ` +
          `wall-clock cap without completing — Bedrock trickle-stall suspected. ` +
          `Interrupted; will retry on a fresh connection.` + stderrTail()
        ));
      }, ATTEMPT_WALL_CLOCK_CAP_MS);
      // Init watchdog — armed on EVERY attempt (not just resumes). The first (init)
      // message must arrive within this window, else the stream stalled at startup and
      // would otherwise hang undetected until the full 10-min idle window elapsed. A
      // resume that never reconnects is abandoned fast (60s); a fresh cold start gets a
      // longer, non-false-aborting window (180s). Interrupt before rejecting, same as the
      // idle timer: a startup-stalled session that later wakes could still hold file access.
      const initTimeoutMs = resume.resumeId ? RESUME_INIT_TIMEOUT_MS : FRESH_INIT_TIMEOUT_MS;
      initTimer = setTimeout(() => {
        try { void (q as { interrupt?: () => Promise<void> }).interrupt?.(); } catch { /* best-effort */ }
        finish(reject, new Error(
          (resume.resumeId
            ? `author-lesson-html: resumed session produced no init within ${RESUME_INIT_TIMEOUT_MS / 1000}s — ` +
              `abandoning resume; will author fresh on the next attempt.`
            : `author-lesson-html: no init message within ${FRESH_INIT_TIMEOUT_MS / 1000}s — SDK stream stalled ` +
              `at startup (likely throttled or dropped before first token). Interrupted; will retry on a fresh connection.`
          ) + stderrTail()
        ));
      }, initTimeoutMs);
      // Best-effort: the SDK CLI child pid, recorded in the sidecar so a later
      // resume can refuse to run while that original writer is still alive.
      const qAny = q as unknown as { pid?: unknown };
      const childPid = typeof qAny.pid === 'number' ? qAny.pid : null;
      let capturedSession = false;
      // Heartbeat: a healthy authoring attempt streams SDK messages for many
      // minutes but only console.logs at its start and end, so to any log-based
      // observer (the dashboard) the run looks frozen for the whole attempt.
      // Emit a throttled progress tick on message activity so liveness is
      // visible and stall detection can trust "no output = actually stuck".
      const sessionStart = Date.now();
      let lastHeartbeat = sessionStart;
      let lastTextLog = 0;
      let msgCount = 0;
      let lastProgressReset = 0;
      try {
        for await (const msg of q) {
          if (settled) break; // abandoned attempt — stop consuming the zombie stream
          // Progress-gated watchdog reset: only REAL work (token deltas, tool
          // activity, full SDK messages) resets the no-progress clock. Keepalive
          // dribble keeps the socket warm but must NOT keep the attempt alive.
          // Lightly throttled so per-token deltas don't churn the timer.
          if (isRealProgress(msg)) {
            const nowReset = Date.now();
            if (nowReset - lastProgressReset >= 1000) {
              lastProgressReset = nowReset;
              resetTimer();
            }
          }
          // Count only FULL messages (not partial stream events) so the
          // heartbeat's "N msgs" stays comparable with pre-partial-message logs.
          if ((msg as { type?: string }).type !== 'stream_event') msgCount++;
          // Capture the session id the instant it appears (the system/init msg is
          // first and carries it) so a freeze mid-turn still leaves a resumable id
          // on disk. With forkSession the resumer reports a NEW id, which we
          // capture here too — a subsequent crash then resumes the fork, chaining.
          if (!capturedSession) {
            const sid = (msg as { session_id?: string }).session_id;
            if (typeof sid === 'string' && sid) {
              capturedSession = true;
              if (initTimer) { clearTimeout(initTimer); initTimer = null; }
              writeSidecar(resume.sidecarPath, {
                sessionId: sid, htmlPath, testPath,
                mode: opts.mode ?? 'lesson', phase: resume.phase,
                repoRoot: opts.repoRoot, childPid,
              });
            }
          }
          const nowMs = Date.now();
          // ── Minute-by-minute activity feed ──────────────────────────────────
          // Log what the agent actually DOES (tool calls) and SAYS (text), so a
          // run is legible in real time instead of a silent multi-minute gap that
          // reads as "frozen". Tool actions always log (the real signal); assistant
          // text is throttled; any real activity line also counts as a heartbeat.
          const activity = describeActivity(msg);
          if (activity && (activity.kind === 'action' || nowMs - lastTextLog >= ACTIVITY_TEXT_THROTTLE_MS)) {
            if (activity.kind === 'text') lastTextLog = nowMs;
            lastHeartbeat = nowMs;
            console.log(`  [author-lesson-html] ${opts.exp.type}: ${activity.text}`);
          } else if (nowMs - lastHeartbeat >= HEARTBEAT_INTERVAL_MS) {
            // No parseable activity for a while (e.g. a long Bash/vitest run that
            // emits nothing until it returns) — tick liveness so it isn't mistaken
            // for a stall.
            lastHeartbeat = nowMs;
            console.log(
              `  [author-lesson-html] ${opts.exp.type}: still authoring… ` +
              `(${Math.round((nowMs - sessionStart) / 1000)}s, ${msgCount} msgs, attempt ${attempt})`
            );
          }
          if ((msg as { type?: string }).type === 'result') {
            resultMessage = msg as unknown as ResultUsage;
          }
        }
        finish(resolve);
      } catch (err) {
        finish(reject, err);
      }
    })();
  });

  const completedResult = resultMessage as ResultUsage | null;
  if (completedResult && typeof completedResult.total_cost_usd === 'number' && completedResult.usage) {
    recordClaudeUsage(`author-lesson-html-${opts.exp.type}-attempt${attempt}`, CLAUDE_MODEL_OPUS, completedResult.usage, completedResult.total_cost_usd);
  }

  // Log a resumed attempt's terminal reason + turn count so a max_turns
  // exhaustion (possible if the CLI counts loaded history) is distinguishable
  // from a real hang in the run log.
  if (resume.resumeId && completedResult) {
    const rm = completedResult as { stop_reason?: string; subtype?: string; num_turns?: number };
    console.log(
      `  [author-lesson-html] ${opts.exp.type}: resumed attempt ended ` +
      `(stop=${rm.stop_reason ?? rm.subtype ?? '?'}, turns=${rm.num_turns ?? '?'}).`
    );
  }

  if (!done) {
    throw new Error(
      `author-lesson-html: session for "${opts.exp.type}" (attempt ${attempt}) never called submit_authoring_done within maxTurns.`
    );
  }
}

const MANIPULATIVES_DIR = path.resolve(import.meta.dirname, '..', 'manipulatives');
const GLOBAL_RULES_PATH = path.join(MANIPULATIVES_DIR, 'global-authoring-rules.md');

/** If the manipulative library has an approved engine that is an EXACT topic match
 *  for the current run, surface it as a reference — but the bias is still to CREATE.
 *  Reuse is only mandatory when the topic slug and keywords are an exact match. */
function buildManipulativeLibraryInjection(runDir: string): string {
  let topicHint = path.basename(runDir);
  const runMetaPath = path.join(runDir, 'run_meta.json');
  if (fs.existsSync(runMetaPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(runMetaPath, 'utf8'));
      topicHint = m?.stage?.stage_id ?? topicHint;
    } catch { /* fall through */ }
  }

  const matches = findManipulatives(topicHint);
  if (matches.length === 0) return '';

  const entries = matches.map(m => {
    const engineAbsPath = path.join(MANIPULATIVES_DIR, m.engine_path);
    return (
      `  • "${m.topic}" (approved ${m.approved_at.slice(0, 10)})\n` +
      `    Engine JS: ${engineAbsPath}\n` +
      `    Preview:   ${path.join(MANIPULATIVES_DIR, m.preview_path)}\n` +
      `    Covers experience types: ${m.experience_types.join(', ')}\n` +
      `    Keywords: ${m.keywords.join(', ')}`
    );
  }).join('\n\n');

  return `
== MANIPULATIVE LIBRARY — REFERENCE (create-first bias) ==

The default bias is ALWAYS to create a new manipulative designed specifically for this
lesson's mathematical action. Reuse an existing engine ONLY when ALL three conditions hold:
  (a) the topic slug is an exact match (same concept, same grade),
  (b) the interaction type the lesson requires is already covered by the library engine, AND
  (c) you would otherwise produce an identical mechanic — not just a similar one.

If those conditions are met, read the engine JS and copy the class/functions verbatim,
adapting ONLY the initial state/data (numbers, pre-fill level for this experience type).
If in doubt, create. State your choice in the submit_authoring_done summary.

Matching engine(s) found in the library for this topic:

${entries}

== END MANIPULATIVE LIBRARY ==
`;
}

/** If global-authoring-rules.md exists, inject it as standing rules. */
function buildGlobalRulesInjection(): string {
  if (!fs.existsSync(GLOBAL_RULES_PATH)) return '';
  try {
    const rules = fs.readFileSync(GLOBAL_RULES_PATH, 'utf8').trim();
    if (!rules) return '';
    return `
== STANDING RULES FROM PAST HUMAN FEEDBACK ==
These rules were distilled from annotations left during previous review sessions.
They have the same force as the policy rules above — violating them will cause the
reviewer to reject the lesson.

${rules}

== END STANDING RULES ==
`;
  } catch { return ''; }
}

/**
 * Policy injection for ENGINE / FIXTURE mode.
 * Only the Screen Design Policy §3 (Interactivity Design) applies here —
 * the manipulative's mathematical contract, state visibility, constraints,
 * drag alternative, control density, and error recovery.
 * No lesson structure (beats, story arc, language levels, TTS) is relevant.
 */
function buildEnginePolicy(): string {
  return `
== ENGINE / MANIPULATIVE DESIGN POLICY (Screen Design Policy §3) ==

You are building a MATHEMATICAL ENGINE — a self-contained JS class or function
that models the core mathematical operation the learner will act on.
This is not a lesson: no beats, no narration, no trilingual strings.
Your only job is to get the mathematical mechanic right.

These are the rules that govern engine construction.  Every rule comes directly
from Screen Design Policy §3 and defines what makes a valid manipulative.

ENGINE RULE 1 — MATHEMATICAL STATE CONTRACT.
   Before writing any code, define the engine's state contract:
   - What mathematical action does the learner perform?
   - What changes visibly when they act?
   - What is a correct state?  What is an incorrect state?
   - What is the recovery action (undo / deselect / reset)?
   Write this as a comment block at the top of your script before any code.

ENGINE RULE 2 — MANIPULATION VALIDITY (§3.2).
   Every interaction MUST change a mathematical or conceptual state variable.
   Decorative interactions (drag with no mathematical consequence, tap with
   no state change) are invalid.  If an event listener fires, something in
   the mathematical model must change as a result.

ENGINE RULE 3 — DIRECT OBJECT CONTROL (§3.1).
   The active representation MUST be the primary control.
   The learner acts ON the mathematical object itself (the digit card, the
   fraction bar, the block), not on detached buttons away from it.
   Detached controls (sliders, dropdowns, button groups) are only valid when
   direct manipulation would reduce precision, hide state, or create ambiguity.
   If you add a detached control, state why in a comment.

ENGINE RULE 4 — DRAG ALTERNATIVE (§3.8).
   Every drag interaction MUST have a tap / click alternative on the SAME
   target element.  A drag-only interaction is invalid.
   Pattern:  element.addEventListener('pointerdown', handler) — handles both
   drag-start and tap in one listener.  No separate "click the button instead"
   workaround — the object itself must respond to both.

   ⚠ SYNTHETIC-CLICK GUARD (MANDATORY whenever a drag AND its tap fallback commit
   the same action). After every pointer drag the browser fires a *synthetic*
   \`click\` on \`pointerup\`. If \`pointerup\` commits the drop AND a \`click\` listener
   also commits, the action fires TWICE — the exact defects found in shipped
   number-line lessons: a WRONG drag silently re-snapped onto the correct tick
   (misconception feedback erased), on_correct narration played twice, the
   wrong-count feedback ramp skipped, a successor step overshot by one unit. Wire
   drag + tap EXACTLY like this so the tap path stays alive for assistive tech
   (screen readers fire \`click\` with NO preceding pointer events) and keyboard,
   without ever double-firing:
     var dragging = false, moved = false, suppressClick = false;
     function onDown(e){ dragging = true; moved = false; /* setPointerCapture */ }
     function onMove(e){ if (!dragging) return; moved = true; /* follow finger */ }
     function onUp(e){
       if (!dragging) return; dragging = false;
       if (!moved) return;                 // pure tap: fall through to click below
       commit();                           // a REAL drag commits here
       suppressClick = true; setTimeout(function(){ suppressClick = false; }, 0);
     }
     obj.addEventListener("pointerdown", onDown);
     svg.addEventListener("pointermove", onMove);
     svg.addEventListener("pointerup", onUp);
     obj.addEventListener("click", function(){
       if (dragging) return;
       if (suppressClick){ suppressClick = false; return; }  // swallow the drag's trailing click
       commit();                           // genuine tap / AT / keyboard-synthesised click
     });
     obj.addEventListener("keydown", function(e){ if (e.key === "Enter" || e.key === " ") commit(); });
   For a SELECTABLE chip/token that commits on TAP (a compare symbol, a chip you
   drop on the axis): pick on \`pointerup\`, set \`swallowClick = true\` (reset via
   setTimeout(...,0)), and have the \`click\` handler \`return\` when swallowClick is
   set — keeping \`click\` for AT and \`keydown\` for keyboard. NEVER bind the same
   commit to BOTH \`pointerup\` and \`click\` unguarded — that double-fires on every tap.

ENGINE RULE 5 — STATE VISIBILITY (§3.6).
   No meaningful state may remain hidden after a learner action.
   - If the learner places a digit → show digit + place value immediately.
   - If the learner changes direction → show direction.
   - If the learner completes a transformation → show before AND after state.
   Every state transition must produce a visible change on screen.

ENGINE RULE 6 — MATHEMATICAL CONSTRAINTS (§3.7).
   The engine MUST constrain action to valid mathematical moves.
   Examples: digit card snaps to a column (not free-float), fraction shading
   respects equal partitions, place-value blocks align to grid cells.
   The constraint IS the mathematical model — it teaches the boundary.
   Free movement is only valid if the primary function is estimation.

ENGINE RULE 7 — CONTROL DENSITY (§3.9).
   The engine MUST NOT require the learner to manage more than 2 detached
   controls for one manipulation.  If you need more, redesign.

ENGINE RULE 8 — ERROR RECOVERY (§3.10).
   If the learner can create a multi-step state (e.g. place 3 of 5 digit cards),
   the engine MUST include at least one recovery action:
   undo / reset current item / clear selection / tap placed item to remove it.
   The recovery action must be directly on the object (tap placed card to unplace).

ENGINE RULE 9 — FEEDBACK CONTRACT.
   The engine must expose exactly three feedback states per interaction:
   - Correct: green visual on the element + mathematical state confirmed.
   - Wrong: red shake on the element + mathematical state unchanged (no lockout).
   - Hint (after 2nd wrong): attention cue pointing to the relevant relation.
   Feedback must appear ON or beside the manipulated object, not in a
   separate panel far from the action.

ENGINE RULE 10 — VARIANTS MUST SHARE ONE CODEBASE.
   The manipulative_design_brief.json defines scaffold variants per experience
   type (guided / faded / independent / misconception_repair).  All variants
   MUST be driven by configuration parameters to the same class/function —
   not separate implementations.  The fixture exercises at least 2 variants
   side-by-side so a reviewer can see both in one page.

== END ENGINE POLICY ==
`;
}

/**
 * Builds the policy injection block that is appended to every lesson-mode
 * authoring prompt.  This encodes the two governing policies
 * (Screen Design Policy + Language Policy) as numbered imperatives so a
 * lower-capability executor LM can follow them without judgment calls.
 * Source of truth: the two policy PDFs under "documents policy/"
 * (Screen Design Policy, Language Policy). NOTE: these 22 numbered rules are a
 * SYNTHESIZED DIGEST of those PDFs, not a 1:1 transcription — several PDF
 * MUST-rules are compressed or omitted, and a few rules here (manipulative
 * brief, story shapes, narration gate, Back-button stack, data-tag adaptivity,
 * tts_manifest) are project-operational rules with no direct PDF clause.
 */
function buildPolicyInjection(opts: AuthorLessonHtmlOptions): string {
  const storyShapeLookup: Record<string, string> = {
    context_model_work:
      'PHASE 1 (1 beat): Establish the activity — no interaction. ' +
      'PHASE 2 (2-3 beats): Student uses it — at least 2 different numbers, each followed by confirm/reveal. ' +
      'PHASE 3 (1-2 beats): Student practises the assessed skill — production interaction. ' +
      'PHASE 4 (1 beat): Why — one choose_reason after building. Aim 8-10 beats total.',
    completion_practice:
      'PROBLEM 1 (early, full support): build then confirm reveal. ' +
      'PROBLEM 2: production interaction on the assessed skill. ' +
      'PROBLEM 3+ (fading): same skill, progressively less visual support. ' +
      'CLOSING BEAT: one choose_reason why. Aim ~6 beats.',
    misconception_repair:
      'BEAT 1: wrong state displayed (seeded error visible). ' +
      'BEAT 2: learner identifies the exact error location. ' +
      'BEAT 3: why it fails + route to correct. Aim 3 beats per misconception.',
    exit:
      'BEAT 1: core evidence — production interaction on L0 skill, no scaffolding. ' +
      'BEAT 2: second production interaction, different angle. ' +
      'BEAT 3-4: one/two choose_reason reason-trap beats. Narration: state task only. Aim 4 beats.',
  };

  const storyShape = storyShapeLookup[opts.exp.type] ?? storyShapeLookup['completion_practice']!;

  const isLands = opts.exp.type === 'completion_practice' || opts.exp.type === 'exit';
  const practiceRule = isLands
    ? `\nENOUGH PRACTICE RULE (mandatory for this experience type):
   The practice ramp must include at least 3 distinct exercise numbers with visibly decreasing
   support across problems (guided → faded → independent). A single check-question does NOT count.
   Use the numbers and phases from interaction_checks.json practice_ramp_numbers in order.\n`
    : '';

  return `
== SCREEN DESIGN + LANGUAGE POLICY (read before writing any beat) ==

These rules govern every word and every screen in this lesson.  Violating them
causes the verifier to fail the file and the attempt counter to increment.

RULE 1 — GLOSSARY FIRST.
   Read glossary.json from the run folder.  Every term on screen must match the
   approved term in glossary.json for the concept.  Never invent synonyms
   (e.g. "positional value" instead of "place value" is a violation).

RULE 2 — MANIPULATIVE FROM BRIEF.
   Read manipulative_design_brief.json and use the variant for experience type
   "${opts.exp.type}" (its scaffold level and pre_fill).  Implement the
   manipulative as a self-contained inline JS function — no CDN, no fetch.

RULE 3 — STORY SHAPE FOR THIS EXPERIENCE TYPE.
   This experience is "${opts.exp.type}".  Its required story shape is:
   ${storyShape}
${practiceRule}
RULE 4 — SCREEN JOBS.
   Every screen must have exactly one declared job (one of the 9 from Screen
   Design Policy §1.2).  Mark it as an HTML comment at the start of the beats
   for that screen:  <!-- screen: <job> -->
   The 9 allowed jobs: Concept Establishment, Guided Demonstration,
   Direct Manipulation, Comparison, Misconception Repair, Faded Practice,
   Rule Consolidation, Check / Assessment, Transition.

RULE 5 — MANDATORY ELEMENTS PER SCREEN JOB.
   Direct Manipulation MUST contain ALL 5: action prompt, active representation,
   manipulable element, visible state change, state-based feedback.
   Concept Establishment MUST contain: representation, labelled parts or visible
   structure, concise explanation.  No assessment demand.
   Guided Demonstration MUST contain ALL 4: starting state, transformation/action,
   ending state, explanation of what changed.  MAY use animation but must be
   understandable if animation is skipped.
   Rule Consolidation MUST contain: rule statement, ≥2 compact examples,
   connection between rule and examples.
   Check / Assessment MUST require a committed learner response
   (choose/build/drag/mark/complete/arrange/classify) + feedback based on state.
   Transition MUST be short (≤2 sentences), state only what changes next, no full
   explanation of the next phase.
   Every screen EXCEPT Transition MUST have a visible active representation.
   A screen containing only text (no representation) is invalid unless it is Transition.

RULE 6 — LANGUAGE LEVELS PER SCREEN JOB.
   Concept Establishment  → loc keys: L2 (observe), L3 (meaning) only.
   Guided Demonstration   → L1 (action), L2, L3.
   Direct Manipulation    → L0 (UI label), L1, L2.
   Faded Practice         → L0, L1 only.
   Rule Consolidation     → L3, L4 (formal rule after examples only).
   Check / Assessment     → L0, L1.
   Writing text at a higher level than allowed is a language violation.

RULE 7 — SENTENCE FUNCTIONS.
   Every learner-facing sentence must have exactly one function:
   Orientation | Action | Attention | Observation | Concept naming |
   Reasoning | Rule | Feedback.
   If a sentence fits none of these, remove it.
   A sentence with mixed functions (part instruction, part explanation) must be
   split into two separate sentences, each with one function.

RULE 8 — PURE VERNACULAR (critical for loc.hi and loc.pa).
   Each language version must stand on its own.  No casual code-mixing.
   ALLOWED in loc.hi / loc.pa: the approved loanwords from glossary.json
   (approved_loanwords field).  ALL OTHER English words are banned.
   Test yourself: if a loc.hi value contains any Latin-alphabet word not in
   approved_loanwords, rewrite the whole sentence in Hindi.
   Bad:  "Place value find करो."
   Good: "स्थानीय मान ज्ञात करो।"
   Pure vernacular does NOT mean overly Sanskritised or formal.  The language
   must sound like a real classroom explanation — natural, Grade 5-6 appropriate,
   grammatically correct Hindi/Punjabi.  Avoid both code-mixing AND archaic register.
   Vernacular strings must preserve the exact mathematical meaning of the English
   version.  A word-for-word translation that uses English sentence structure written
   in Hindi script is NOT acceptable.  Review as a learning language, not a translation.

RULE 9 — ACADEMIC TERM SEQUENCING.
   Introduce academic terms in this order ONLY:
   (1) action language first ("swap the top and bottom numbers"),
   (2) visual demonstration,
   (3) learner acts on the concept,
   (4) then name the term ("this is called the reciprocal"),
   (5) then state the formal rule.
   NEVER put a definition before the learner has acted on the concept.

RULE 10 — MISCONCEPTION FEEDBACK.
   For any screen tagged with a misconception, use the repair text from
   spec.json misconception_repair_texts[].  Never use just "Wrong." or
   "Incorrect." or "Try again." alone — always add the specific error
   and what relation to inspect next.

RULE 11 — FEEDBACK PROGRESSION.
   Correct: green highlight + "Correct." chip (L0).
   Wrong 1st attempt: red shake + "Not quite." chip (L0); NO lockout.
   Wrong 2nd attempt: red shake + Hint 1 (Attention sentence, L2).
   Wrong 3rd+ attempt: red shake + Hint 2 (Concept naming, L3).
   Hint order MUST be: attention cue → conceptual cue → procedural cue.
   Hints must NOT give away the final answer.
   The walkthrough test must verify: green on correct, red + hint after 2 wrong.

RULE 12 — EXPLANATION ANCHORING.
   Explanation is mandatory for Concept Establishment, Guided Demonstration,
   Misconception Repair, and Rule Consolidation screens.
   When explanation appears it MUST be attached to one of:
   a labelled part of the representation, a visible state change, a before/after
   comparison, an error state, a rule example, or a feedback strip.
   A free-floating paragraph of explanation with no representation anchor is invalid.

RULE 13 — SIDE-BY-SIDE LAYOUT.
   A two-panel side-by-side layout is ONLY valid when the primary function is
   Comparison, Guided Demonstration, or Misconception Repair.
   Valid uses: before vs after, correct vs incorrect, visual model vs symbolic form.
   INVALID use: left = manipulative, right = instruction card (unless the screen's
   declared job is Comparison).

RULE 14 — MANIPULATIVE CONSTRAINTS AND STATE VISIBILITY.
   Every manipulative MUST constrain action to valid mathematical moves
   (e.g. digit cards snap to columns, blocks align to grid cells, angle arm rotates
   around the vertex).  Unconstrained free movement is invalid.
   If the learner changes a value, direction, or quantity — the changed state MUST
   be immediately visible on screen.  No meaningful state may remain hidden.
   Complex multi-step manipulatives (where learner can create multiple-step state)
   MUST include recovery: undo / reset / clear-selection / deselect.

RULE 15 — POP-UP RULES.
   Every pop-up must have exactly one purpose from: attention cue, action cue,
   feedback, misconception repair, hint, rule consolidation, phase transition,
   system decision, completion recap.  A pop-up with two competing purposes is invalid.
   Placement priority: (1) attached to object → (2) near changed state →
   (3) bottom feedback strip → (4) side explanation card → (5) centred modal.
   Centred modal ONLY for: system decision, major phase transition, completion recap.
   Pop-up MUST NOT cover the active representation during manipulation.
   Only one instructional pop-up may be active at a time.
   A blocking pop-up MUST have a clear dismissal or completion path.

RULE 16 — NARRATION-GATED ADVANCE (audio is external — see RULE 21).
   The Continue / Next button for a beat MUST be disabled (visually dimmed,
   pointer-events: none) until the beat's narration has finished, and MUST
   carry the attribute data-tts-gate so the audio runtime can gate it.
   Do NOT embed audio and do NOT implement an audio player — a separate TTS
   engine injects a window.Tts runtime that owns playback and the gate.
   Implementation, on each beat render:
     var g = document.querySelectorAll('[data-tts-gate]');
     g.forEach(disableFn);
     if (window.Tts) { Tts.play('<screen_id>_b<beat>_on_enter', { gate: true }); }
     else { setTimeout(function(){ g.forEach(enableFn); }, estMs); }  // pre-audio fallback
   where estMs = narration words ÷ 3 words/sec × 1000, minimum 2000 — never 0.
   The window.Tts branch re-enables the gated controls on the audio's 'ended';
   the setTimeout branch is the fallback used before any audio exists. A
   Continue button active before the narration ends is invalid.
   BOOTSTRAP TIMING (mandatory): the window.Tts runtime is injected in a
   SEPARATE <script> that loads AFTER your script. Therefore the FIRST render
   (the initial renderBeat() / startLesson() call) MUST run on DOMContentLoaded,
   never at parse time — otherwise window.Tts is still undefined when beat 1
   renders and its on_enter narration is silently skipped (beats 2+ narrate but
   beat 1 does not). Bootstrap exactly like this, never a bare top-level call:
     function startLesson(){ renderBeat(); }
     if (document.readyState === 'loading')
       document.addEventListener('DOMContentLoaded', startLesson);
     else startLesson();

RULE 17 — BACK NAVIGATION.
   Every beat (except Beat 1) MUST have a Back button that returns to the
   previous beat.  The Back button MUST:
   - Always be visible and enabled (never disabled or hidden).
   - Restore the previous beat's full state (manipulative state, any
     partially-filled form, the narration progress indicator).
   - Not re-fire the previous beat's narration automatically on back-navigation
     (learner has already heard it; re-trigger only if they explicitly tap the
     audio replay icon).
   Implementation: maintain a beatHistory stack; Back pops the stack and
   calls renderBeat(previousBeat) with the stored state.
   The Back button MUST be visually distinct from Continue (different label,
   different colour/position — e.g. left side vs right side).

RULE 18 — VOICEOVER.
   Voiceover must match screen text exactly in meaning and use the same approved
   terms.  It must NOT introduce new terminology not shown on screen.
   Voiceover must NOT reveal the answer before the learner acts.
   Keep voiceover short: ~6–10 seconds when read aloud (≈10–15 words).
   When learner selects Hindi, voiceover must be in Hindi (loc.hi).
   Voiceover = attention + pacing.  Screen text = stable instruction / key idea.

RULE 19 — CHROME.
   The active representation MUST be visually more prominent than chrome.
   Chrome (header, language selector, progress bar, nav controls) must not
   dominate the learning area.

RULE 20 — ADAPTIVITY TAGS.
   Every interactive beat must have a data-tag attribute:
   data-tag='{"job":"<job>","difficulty":"low|medium|high","misconception":"M1|M2|M3|none"}'
   difficulty: low = guided (full scaffold), medium = faded, high = independent.

RULE 21 — TTS MANIFEST + AUDIO HOOKS (event-aware, external files).
   After writing the HTML, ALSO write tts_manifest.json in the same run folder,
   in the event-aware shape shown in interaction_checks.json → tts_manifest_format:
   one entry per audio CLIP (NOT per language), each with:
     { key, screen_id, beat_number, trigger:{type,...}, gates_advance,
       sentence_function, text:{ en, hi, pa } }
   Emit a clip entry for EVERY point the lesson should speak:
     • on_enter   — the beat's narration (gates_advance: true).
     • on_correct — plays when the learner answers correctly.
     • on_incorrect — plays on a wrong answer; set trigger.misconception_id
       (M1/M2/…) when the wrong answer maps to a known misconception, and use the
       repair text from spec.json misconception_repair_texts (RULE 10).
     • on_hint    — plays with the hint (set trigger.level 1 or 2, per RULE 11).
   Key shape: "<screen_id>_b<beat_number>_<trigger_type>[_<M-id or level>]" — one
   key per clip, language-agnostic (the three languages live in text{}).
   HOOK each clip to its event: audio is NOT embedded — a separate TTS engine
   generates audio/<key>_<lang>.<ext> and injects a window.Tts runtime. In your
   handlers, call it (guarded, so the lesson still works before audio exists):
     if (window.Tts) Tts.play('<key>');            // in the correct/wrong/hint handler
     if (window.Tts) Tts.play('<key>', {gate:true}); // the on_enter narration (RULE 16)
   Do NOT implement Tts, do NOT create <audio> elements, do NOT inline base64
   audio. Every Tts.play('<key>') call must have a matching manifest entry.

RULE 22 — 15 BANNED SCREEN PATTERNS (Screen Design Policy §6).
   Never create any of these:
   [1]  A screen with no declared job (<!-- screen: ... --> comment missing from
        the beat group).
   [2]  A screen where explanation, action demand, and assessment all compete
        equally — narration + interactive demand + rule statement must not all
        appear on the same beat.
   [3]  A two-panel layout used only to visually separate narration from action,
        with no mathematical comparison relation between the panels.
   [4]  A manipulative controlled ONLY through detached controls (buttons or
        sliders away from the object) — the object itself must be directly
        tappable/draggable.
   [5]  Drag-only interaction — every drag target MUST have a pointerdown/click
        fallback on the same element.
   [6]  Essential information inside an auto-disappearing toast — any setTimeout
        that removes an element containing a mathematical concept label is banned.
   [7]  A feedback pop-up or overlay that covers the active manipulative object
        during an interaction (z-index conflict with the working area).
   [8]  A rule card with no visible example or worked trace (rule must follow
        examples, never precede them).
   [9]  A two-column comparison layout with no marked comparison relation
        (must have data-relation or an explicit "same/different/before/after" label).
   [10] A non-scrollable screen that clips essential content below the viewport —
        all information must be reachable without scrolling on a 360×640 screen.
   [11] A responsive layout that only shrinks font-size without recomposing the
        layout — at least one CSS @media breakpoint must change layout, not just
        font size.
   [12] A decorative interaction whose event listener does NOT modify a
        mathematical state variable — every interaction must change real state.
   [13] A correction message that is only "Wrong", "Incorrect", or "Try again"
        with no additional sentence naming the specific error and what to check.
   [14] A dense control panel (more than 2 buttons or selects outside the active
        representation) for a single simple manipulation.
   [15] A translated loc.hi or loc.pa string whose value is empty, or that breaks
        layout due to text overflow — every key must have a non-empty value that
        fits the same layout as loc.en.

== END SCREEN DESIGN + LANGUAGE POLICY ==
`;
}

function buildPrompt(
  opts: AuthorLessonHtmlOptions,
  htmlPath: string,
  testPath: string,
  continuationNote: string | undefined,
  attempt = 1
): string {
  const mode = opts.mode ?? 'lesson';
  // Bedrock reliability: the 2026-07-10 trickle-stalls hit the first big
  // inference turn AFTER the agent had read ~126 KB of references + artifacts.
  // From attempt 3 onward, shed the extra reference pair(s) — a leaner context
  // is less exposed to the large-request stall, and one full reference pair
  // still carries the structural few-shot.
  const pairs = (mode === 'lesson' && attempt >= 3) ? opts.fewShotPairs.slice(0, 1) : opts.fewShotPairs;
  const fewShotList = pairs
    .map(p => `  - ${p.label}\n    HTML: ${p.htmlPath}\n    walkthrough test: ${p.testPath}`)
    .join('\n');

  const artifactList = [
    'spec.json', 'learning_design.json', 'plan.json', 'manipulative_design_brief.json',
    'asset_production_plan.json', 'interaction_checks.json',
  ].map(f => path.join(opts.runDir, f)).join('\n  ');

  const targetDescription = mode === 'fixture'
    ? `a MINIMAL standalone fixture page exercising ONLY the chosen manipulative component(s) in
   isolation — no lesson content, no narration, no beats, just the manipulative(s) wired up so a human
   can try the interaction itself before any full lesson gets built around it (the same "engines first,
   verified in isolation" discipline the reference run's own engine/engine-sandbox.html followed)`
    : `one self-contained lesson HTML file, the same way the approved reference lessons below were built`;

  const writeStep = mode === 'fixture'
    ? `4. Write ${htmlPath} — ${targetDescription}:
   - Engine contract comment block first (from step 3), then JS class/function.
   - One <style> block, all markup in <body>, one inline <script> at the end. No external files, no
     CDN links, no build step, no runtime fetch(), no remote fonts.
   - Reuse the reference engine's manipulative implementation VERBATIM as the structural starting
     point (same drag/pointer mechanic pattern, same state-model shape, same feedback states).
   - Instantiate at least 2 scaffold variants side-by-side (e.g. guided + independent) so the
     reviewer can see both in one page without switching files.
   - No trilingual/loc requirement — plain English labels are fine.`
    : `4. Write ${htmlPath} — ${targetDescription} (use your screen plan from step 3):
   - WRITE IN CHUNKS — THIS IS MANDATORY. First Write the file SKELETON only (doctype, <style>,
     body scaffolding, an empty loc dictionary, the renderBeat() ladder as a stub). Then grow the
     file with a SERIES of Edit calls, each adding ONE cohesive section (one beat or screen, the
     loc entries for a few beats, one engine function) of at most ~120 lines. NEVER emit the whole
     lesson in a single Write or Edit — one giant streamed response is exactly the request shape
     that times out on this API backend. Many small calls are always better than one big one.
   - One <style> block, all markup in <body>, one inline <script> at the end. No external files, no
     CDN links, no build step, no runtime fetch(), no remote fonts.
   - renderBeat() ladder (if/else-if on a beat counter) driving two fixed panels, exactly like the
     reference.
   - Trilingual loc/t() dictionary, keys identical across pa/hi/en, dropdown option order pa -> hi -> en,
     default language pa.
   - Fractions ALWAYS rendered via inline SVG (fractionSVG()/equationLine(), reused verbatim from the
     reference) — NEVER literal LaTeX text like "\\frac{".
   - The manipulative component(s) this run's artifacts specify, reusing the reference engine's
     implementation verbatim as the starting point (adapt state/content, not the underlying mechanic).
   - An End screen with a recap and a replay button.
   - Add <!-- screen: <job> --> comment at the start of each screen's beats.
   - Add data-tag attribute on every interactive beat (job / difficulty / misconception).`;

  const policyInjection = mode === 'lesson' ? buildPolicyInjection(opts) : buildEnginePolicy();
  const manipLibInjection = buildManipulativeLibraryInjection(opts.runDir);
  const globalRulesInjection = buildGlobalRulesInjection();

  return `
You are hand-authoring ${targetDescription} — NOT by filling in a JSON schema for a generic template
engine.

REFERENCE LESSONS — read these first. The file IS the template: reuse the same CSS reset, the same
renderBeat() ladder pattern, the same loc/t() trilingual mechanism, the same fractionSVG()/
equationLine() engine functions VERBATIM. Only the content/beats/manipulative choice differs per lesson:
${fewShotList}

THIS RUN'S ARTIFACTS — read these to ground THIS ${mode === 'fixture' ? 'fixture\'s' : 'lesson\'s'}
content, misconceptions, sequencing, and chosen manipulative. If a file named USER-DECISIONS-*.md
exists in the run folder (glob for it), it OVERRIDES manipulative_design_brief.json's auto-pick and any
conflicting plan — follow it exactly, including manipulative sequencing and verbatim wording constraints:
  ${artifactList}
  (also glob ${opts.runDir}/USER-DECISIONS-*.md — read it if it exists)
  (also read ${opts.runDir}/glossary.json if it exists — controlled glossary, see policy below)

Run folder: ${opts.runDir}
This experience: type="${opts.exp.type}", L2 goal: "${opts.exp.L2_goal}"

YOUR JOB:
${mode === 'lesson'
    ? `1. Read the FIRST reference pair above in full (HTML + walkthrough test). Read any ADDITIONAL
   reference HTML only if you need a pattern the first pair doesn't show (e.g. practice-ramp
   fading), and skip the additional pairs' walkthrough tests entirely — one test is enough of a
   few-shot, and every extra file read bloats this session's context.`
    : `1. Read the reference HTML + walkthrough test pair(s) above in full.`}
2. Read this run's own artifacts (and USER-DECISIONS-*.md if present).
${mode === 'lesson' ? `3. SCREEN PLAN — before writing any HTML, produce a screen plan table in your
   thinking. This is mandatory and checked before you write a single line of code.
   For each screen in the lesson, fill this form (use Bash to echo it or write it in your head):

   screen_id | job (one of the 9) | mandatory elements present? | language levels allowed | banned patterns to avoid | misconception_link

   Rules for the screen plan:
   a. Every experience type has a required story shape (see RULE 3 below). Map your
      screens to that shape before planning individual beats.
   b. For each screen, verify its job's mandatory elements are ALL present (RULE 5).
      If any are missing, add a beat or merge screens before writing HTML.
   c. For each screen, list the language levels allowed (RULE 6). Write down which
      loc keys will be L0/L1/L2/L3/L4 — flag any that would exceed the allowed level.
   d. Identify which of the 15 banned patterns (RULE 22) could trip this screen.
      Write the pattern numbers and how you will avoid each one.
   e2. Confirm the beat history stack (RULE 17 Back button) and narration gate
      (RULE 16) are in your implementation plan — not an afterthought.
   e. Write the controlled glossary terms you will use on each screen (from RULE 1).
   f. If it is a completion_practice or exit: verify the practice ramp has ≥3 distinct
      numbers with decreasing support markers (guided → faded → independent).

   Do NOT proceed to writing HTML until this screen plan is complete and every screen
   satisfies its job's mandatory elements.` : `3. ENGINE CONTRACT — before writing any code, write a comment block at the top of
   your script that defines:
   (a) What mathematical action the learner performs.
   (b) What changes visibly on every action (state visibility).
   (c) What constitutes a correct state and an incorrect state.
   (d) What the recovery action is (how learner undoes a placement).
   (e) Which scaffold variants you will support (read manipulative_design_brief.json)
       and what configuration parameter controls the scaffold level.
   (f) Which banned patterns from ENGINE RULE 2–8 you are guarding against and how.
   Do NOT write any JS logic until this contract is written as a comment block.`}
${writeStep}
5. Write ${testPath} — a sibling jsdom walkthrough test, few-shotting off the reference test's
   structure (build it in 2-3 chunked Write/Edit passes, same rule as step 4 — never one giant call):
   canvas/requestAnimationFrame stubbing, a beat-by-beat walk exercising every real interaction (not
   bypassing drag/drop hit-testing), and the same "static constraints" describe block (offline, no
   LaTeX${mode === 'lesson' ? ', pa->hi->en dropdown order, identical loc key sets, a lang-switch test' : ''}).
6. Actually run your test: \`npx vitest run ${testPath}\` (via Bash, cwd ${opts.repoRoot}) and fix any
   failures yourself before submitting. A confident claim without actually running it is not acceptable.
7. Call submit_authoring_done only once both files are written and your own test run is green.

${continuationNote ? `PRIOR ATTEMPT FEEDBACK — fix these specific issues, don't start over unless they mean the whole approach was wrong:\n${continuationNote}\n` : ''}

Standing constraints (never violate):
- Fully offline: no http(s):// URLs (except the SVG namespace URL), no fetch(, no cdn., no remote
  @font-face.
- No literal "\\frac{" anywhere — every fraction is an SVG.
- Verbatim wording from this run's do_not_change_facts must be preserved exactly.
${manipLibInjection}${globalRulesInjection}${policyInjection}
`;
}
