/**
 * Claude Agent SDK client — the judgment/citation-grounded side of the two-
 * process migration (see generator/agents-gemini/ for the Gemini/ADK side).
 *
 * Structured output is captured via a forced tool call ("submit_result"),
 * not by parsing JSON out of prose — the same pattern this very harness's
 * host environment uses for its own ReportFindings tool, and far more
 * robust than hoping the model's final text is valid JSON.
 */
import { z } from 'zod';
import { query, tool, createSdkMcpServer, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { recordClaudeUsage } from './cost-tracker.ts';

/**
 * Model-ID resolution across the two auth modes this client supports:
 *   - Direct Anthropic API: plain aliases like "claude-sonnet-5" (resolved
 *     server-side by Anthropic).
 *   - AWS Bedrock (CLAUDE_CODE_USE_BEDROCK truthy): Bedrock requires the
 *     region-scoped inference-profile ID, not the bare model name — verified
 *     live this session (a bare "anthropic.claude-sonnet-5" 400s with "retry
 *     with an inference profile"). The "global." prefix profile works from
 *     any AWS region (also verified live — "us."-prefixed profiles 400 when
 *     called from a non-US region endpoint), so that's what's used here
 *     rather than a region-pinned "us." one.
 * ve()-style truthiness mirrors the exact check the Claude Agent SDK itself
 * uses for this same env var (confirmed by reading node_modules/@anthropic-ai/
 * claude-agent-sdk/sdk.mjs) — must stay in sync with the SDK's own opinion of
 * whether Bedrock is active, or model IDs and auth mode could silently diverge.
 */
function isBedrockMode(): boolean {
  const v = process.env.CLAUDE_CODE_USE_BEDROCK;
  if (!v) return false;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase().trim());
}

function resolveModelId(directAlias: string, bedrockInferenceProfileId: string): string {
  return isBedrockMode() ? bedrockInferenceProfileId : directAlias;
}

/** Default model for every call in this codebase that doesn't ask for a specific one. */
export const CLAUDE_MODEL = resolveModelId('claude-sonnet-5', 'global.anthropic.claude-sonnet-5');
/** Opt-in higher-tier model — pass as opts.model where a stage specifically needs it (cost is much higher than Sonnet).
 *  Direct-API alias must be a plain (non-region-pinned) Anthropic model id — 'us.anthropic.*' ids are Bedrock
 *  inference-profile ids and 400 on the direct API. Bedrock mode is unaffected (it takes the second arg). */
export const CLAUDE_MODEL_OPUS = resolveModelId('claude-opus-4-8', 'global.anthropic.claude-opus-4-8');

let warnedSubscriptionAuth = false;

export function requireAnthropicKey(): void {
  if (isBedrockMode()) {
    if (!process.env.AWS_BEARER_TOKEN_BEDROCK) {
      throw new Error('CLAUDE_CODE_USE_BEDROCK is set but AWS_BEARER_TOKEN_BEDROCK is not.');
    }
    return;
  }
  // Direct-API mode: a per-token key was supplied — use it as before.
  if (process.env.ANTHROPIC_API_KEY) return;
  // Subscription mode: no Bedrock, no API key. The Claude Agent SDK spawns the
  // Claude Code CLI, which authenticates against the logged-in Claude Pro/Max
  // subscription — either a CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`,
  // best for unattended/parallel batch runs) or the interactive `claude` login
  // credentials in ~/.claude. ANTHROPIC_API_KEY MUST stay unset here: if present
  // the CLI prefers it and bills the API account instead of the subscription.
  // We can't inspect ~/.claude from here, so this is permissive — a genuinely
  // unauthenticated run fails loudly at query time. Warn once with the fix hint
  // rather than spamming every structured call in a multi-hour batch.
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !warnedSubscriptionAuth) {
    warnedSubscriptionAuth = true;
    console.warn(
      '  [auth] Using the logged-in Claude subscription (no ANTHROPIC_API_KEY / Bedrock). ' +
      'If calls fail with an auth error, run `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN in .env.local, ' +
      'or make sure `claude` is logged in on this machine.'
    );
  }
}

import type { StageGoal } from './types.ts';

export interface StructuredOptions {
  model?: string;
  maxTurns?: number;
  toolName?: string;
  toolDescription?: string;
  /** Attributes this call in the cost ledger (generator/harness/tools/cost-tracker.ts). Defaults to toolName. */
  label?: string;
  /** Built-in SDK tools (e.g. 'WebSearch', 'WebFetch') the model may call before submitting its result. */
  extraTools?: string[];
}

/**
 * Runs a single-shot Claude query that must report its result by calling a
 * forced tool exactly once. Drains the query to completion and returns
 * whatever the tool handler captured. Throws if the model never calls it
 * (e.g. it got stuck reasoning or refused) — callers should treat that as a
 * hard failure, not silently proceed with an empty verdict.
 */
export async function generateStructured<Shape extends z.ZodRawShape>(
  prompt: string,
  resultSchema: Shape,
  opts: StructuredOptions = {}
): Promise<z.infer<z.ZodObject<Shape>>> {
  return runStructuredQuery(() => prompt, prompt.slice(0, 200), resultSchema, opts);
}

export interface ImageInput {
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  base64Data: string;
  /** Optional label rendered as its own text block right before this image (e.g. "Beat b3, screenshot 1 of 4"). */
  label?: string;
}

/**
 * Same forced-tool-call contract as generateStructured(), but for prompts
 * that must include images (e.g. c5-visual's per-beat screenshots) — the
 * plain-string prompt param on query() can't carry image blocks, so this
 * builds the one-shot async-iterable form instead (confirmed via
 * node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts: prompt accepts
 * string | AsyncIterable<SDKUserMessage>).
 */
export async function generateStructuredWithImages<Shape extends z.ZodRawShape>(
  promptText: string,
  images: ImageInput[],
  resultSchema: Shape,
  opts: StructuredOptions = {}
): Promise<z.infer<z.ZodObject<Shape>>> {
  // A FACTORY, not the iterable itself — an async generator can only be
  // consumed once, and a crashed-process retry (see runStructuredQuery) needs
  // a fresh iterable per attempt.
  function makeUserMessageStream(): AsyncIterable<SDKUserMessage> {
    async function* gen(): AsyncGenerator<SDKUserMessage> {
      const content: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; source: { type: 'base64'; media_type: ImageInput['mediaType']; data: string } }
      > = [{ type: 'text', text: promptText }];
      for (const img of images) {
        if (img.label) content.push({ type: 'text', text: img.label });
        content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.base64Data } });
      }
      yield {
        type: 'user',
        message: { role: 'user', content },
        parent_tool_use_id: null,
      };
    }
    return gen();
  }

  return runStructuredQuery(makeUserMessageStream, `${promptText.slice(0, 200)} [+${images.length} image(s)]`, resultSchema, opts);
}

export interface DocumentInput {
  /** Base64-encoded PDF bytes (see agents-claude/tools/pdf-source.ts's loadAndSlicePdf). */
  base64Data: string;
  /** Rendered as the document block's `title` — shown to the model as a citable reference. */
  title?: string;
  /** Optional label rendered as its own text block right before the document. */
  label?: string;
}

/**
 * Sibling to generateStructuredWithImages(), for prompts that must include a
 * PDF (e.g. curriculum-extraction.agent.ts grounding a lesson in the actual
 * textbook). Confirmed against node_modules/@anthropic-ai/sdk/resources/
 * messages/messages.d.ts: ContentBlockParam includes DocumentBlockParam with
 * source: Base64PDFSource — { type: 'document', source: { type: 'base64',
 * media_type: 'application/pdf', data } }. Claude converts each page to text
 * AND image internally, so it can see diagrams (e.g. a number-line drawn in
 * the book), not just extracted text.
 */
export async function generateStructuredWithDocument<Shape extends z.ZodRawShape>(
  promptText: string,
  document: DocumentInput,
  resultSchema: Shape,
  opts: StructuredOptions = {}
): Promise<z.infer<z.ZodObject<Shape>>> {
  function makeUserMessageStream(): AsyncIterable<SDKUserMessage> {
    async function* gen(): AsyncGenerator<SDKUserMessage> {
      const content: Array<
        | { type: 'text'; text: string }
        | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string }; title?: string }
      > = [{ type: 'text', text: promptText }];
      if (document.label) content.push({ type: 'text', text: document.label });
      content.push({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: document.base64Data },
        title: document.title,
      });
      yield {
        type: 'user',
        message: { role: 'user', content },
        parent_tool_use_id: null,
      };
    }
    return gen();
  }

  return runStructuredQuery(makeUserMessageStream, `${promptText.slice(0, 200)} [+1 PDF document]`, resultSchema, opts);
}

export async function runAgentLoop<Shape extends z.ZodRawShape>(
  promptText: string,
  resultSchema: Shape,
  goal: StageGoal,
  opts: StructuredOptions = {}
): Promise<z.infer<z.ZodObject<Shape>>> {
  requireAnthropicKey();
  const toolName = opts.toolName ?? 'submit_result';

  // Every rejected attempt costs Claude several turns (draft the full structured
  // payload, call the tool, read the rejection, redraft) — a flat maxTurns that
  // doesn't scale with goal.maxIterations lets the SDK's own conversation ceiling
  // cut the loop off mid-attempt, well before it ever exhausts its allowed
  // iteration budget. Confirmed live: an S5-build call with maxIterations:5 but
  // maxTurns:12 died silently inside the SDK conversation on its very first
  // rejection cycle — "did not successfully complete goal" with ZERO Claude
  // calls ever recorded in the cost ledger, because the failure path never
  // recorded usage at all (fixed below) and the turn budget was too tight to
  // even reach a second attempt. ~6 turns/iteration is a generous, safe margin
  // for a real structured-authoring task (draft + tool-call + reread + redraft).
  const maxTurns = opts.maxTurns ?? Math.max(12, goal.maxIterations * 6);

  for (let crashAttempt = 1; crashAttempt <= PROCESS_CRASH_MAX_ATTEMPTS; crashAttempt++) {
    let captured: z.infer<z.ZodObject<Shape>> | null = null;
    let iterations = 0;
    let lastGaps: string[] = [];
    let stderrChunks: string[] = [];

    const submitTool = tool(
      toolName,
      opts.toolDescription ?? 'Submit your final structured result. Call this exactly once, as your last step.',
      resultSchema,
      async (args) => {
        captured = args as z.infer<z.ZodObject<Shape>>;
        iterations++;
        const checkResult = await goal.check(captured);
        if (checkResult.met || iterations >= goal.maxIterations) {
          return { content: [{ type: 'text' as const, text: 'received' }] };
        } else {
          captured = null; // Reset so we don't return an invalid result if the loop ends
          lastGaps = checkResult.gaps;
          return {
            content: [{
              type: 'text' as const,
              text: `Goal not met. Still missing: ${checkResult.gaps.join('; ')}. Please revise and call ${toolName} again.`
            }]
          };
        }
      }
    );

    const serverName = 'structured-output';
    const server = createSdkMcpServer({ name: serverName, version: '0.0.1', tools: [submitTool] });
    const namespacedTool = `mcp__${serverName}__${toolName}`;

    const abortController = new AbortController();
    let timedOut = false;
    // Wall-clock watchdog. The `for await` drain below blocks forever if the SDK
    // stream stalls (the transient-Bedrock trickle-stall documented in
    // HANDOVER-authoring-stall-2026-07-10.md). The S5 author path has watchdogs;
    // this shared structured-query path (PMEW rung builder, research, design,
    // asset planner) had none — so a single hung call froze the whole run with no
    // log/output. Abort after the cap and let the existing retry loop take over;
    // once retries are exhausted the caller's degrade path (pipeline P0) ships a
    // buildable fallback instead of hanging.
    const watchdog = setTimeout(
      () => { timedOut = true; abortController.abort(); },
      Number(process.env.STRUCTURED_QUERY_TIMEOUT_MS) || 10 * 60_000,
    );
    try {
      const q = query({
        prompt: promptText,
        options: {
          model: opts.model ?? CLAUDE_MODEL,
          mcpServers: { [serverName]: server },
          allowedTools: [namespacedTool, ...(opts.extraTools ?? [])],
          permissionMode: 'bypassPermissions',
          maxTurns,
          abortController,
          stderr: (data: string) => { stderrChunks.push(data); },
        },
      });

      type ResultUsage = { usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null }; total_cost_usd: number };
      let resultMessage: ResultUsage | null = null;
      for await (const msg of q) {
        if ((msg as { type?: string }).type === 'result') {
          resultMessage = msg as unknown as ResultUsage;
        }
      }

      // Record cost REGARDLESS of success/failure — a run that burned real tokens
      // and still failed must show up in the cost ledger, or every failure looks
      // like it cost nothing (making the actual bottleneck invisible, as it was here).
      if (resultMessage && typeof resultMessage.total_cost_usd === 'number' && resultMessage.usage) {
        recordClaudeUsage(opts.label ?? toolName, opts.model ?? CLAUDE_MODEL, resultMessage.usage, resultMessage.total_cost_usd);
      }

      if (!captured) {
        const gapsNote = lastGaps.length ? ` Last rejection: ${lastGaps.join('; ')}.` : ' The model never called the tool at all.';
        throw new Error(
          `Claude agent loop for "${opts.label ?? toolName}" did not successfully complete goal after ${iterations}/${goal.maxIterations} attempt(s) ` +
          `within maxTurns=${maxTurns}.${gapsNote} Prompt head: ${promptText.slice(0, 100)}`
        );
      }

      return captured;
    } catch (err) {
      const rateLimited = isRateLimitError(err, stderrChunks.join(''));
      const stalled = timedOut;
      // "never called the tool" / "goal not met within maxTurns" is usually a
      // transient model derailment (the model starts narrating instead of
      // calling submit) — it varies run to run, so it's worth a retry rather
      // than immediately crashing the run (and, via per-experience isolation,
      // losing that whole experience). Retry within the shared attempt budget.
      const goalIncomplete = /did not successfully complete goal/.test(err instanceof Error ? err.message : String(err));
      if ((!isProcessExitError(err) && !rateLimited && !stalled && !goalIncomplete) || crashAttempt >= PROCESS_CRASH_MAX_ATTEMPTS) {
        if (stalled) {
          throw new Error(
            `Structured query "${opts.label ?? toolName}" exceeded its wall-clock cap on all ${PROCESS_CRASH_MAX_ATTEMPTS} attempt(s) — treating as a hard failure so the caller can degrade rather than hang. Prompt head: ${promptText.slice(0, 100)}`
          );
        }
        if (isProcessExitError(err) && stderrChunks.length) {
          console.error(`  [${opts.label ?? toolName}] spawned Claude Code process crashed. stderr:\n${stderrChunks.join('')}`);
        }
        throw err;
      }
      if (stalled) {
        console.warn(`  [${opts.label ?? toolName}] no completion within wall-clock cap (attempt ${crashAttempt}/${PROCESS_CRASH_MAX_ATTEMPTS}) — aborted the stalled stream and retrying.`);
      } else if (goalIncomplete) {
        console.warn(`  [${opts.label ?? toolName}] model did not call the tool / goal unmet (attempt ${crashAttempt}/${PROCESS_CRASH_MAX_ATTEMPTS}) — retrying.`);
      } else if (rateLimited) {
        const waitMs = rateLimitBackoffMs(crashAttempt);
        console.warn(`  [${opts.label ?? toolName}] API overloaded/rate-limited (attempt ${crashAttempt}/${PROCESS_CRASH_MAX_ATTEMPTS}) — backing off ${Math.round(waitMs / 1000)}s before retry.`);
        await sleep(waitMs);
      } else {
        console.warn(
          `  [${opts.label ?? toolName}] spawned Claude Code process crashed (attempt ${crashAttempt}/${PROCESS_CRASH_MAX_ATTEMPTS}): ` +
          `${(err as Error).message}. Retrying...` +
          (stderrChunks.length ? ` stderr: ${stderrChunks.join('').slice(0, 500)}` : ' (no stderr captured)')
        );
      }
    } finally {
      clearTimeout(watchdog);
    }
  }
  throw new Error(`runAgentLoop: unreachable — exhausted ${PROCESS_CRASH_MAX_ATTEMPTS} attempts without returning or throwing.`);
}

/** True for the SDK's own "Claude Code process exited with code N" / "terminated by signal" errors
 *  (see node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs's getProcessExitError) — a transient
 *  crash of the spawned CLI child process itself, not a model/schema/logic failure. These are worth
 *  retrying; a schema-validation or "never called the tool" failure is not. */
function isProcessExitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Claude Code process exited with code|Claude Code process terminated by signal/.test(msg);
}

/** Retries this many times, TOTAL, on a spawned-process crash — confirmed live on a Bedrock-backed
 *  run: the same "process exited with code 1" killed two independent, unrelated calls (a PMEW
 *  capability session, then the very next asset-planner call) in one run, with zero stderr captured
 *  to explain why. Without a retry, one transient crash anywhere in a multi-hour pipeline takes the
 *  whole run down. */
const PROCESS_CRASH_MAX_ATTEMPTS = 3;

/** True when the error (or captured stderr) looks like an Anthropic rate-limit /
 *  overload (HTTP 429/529 or an 'overloaded_error'). Transient — worth backing
 *  off and retrying, distinct from a process crash. Needed so running >1 heavy
 *  authoring pipeline in parallel (AGENTIC_MAX_HEAVY_RUNS) degrades gracefully
 *  instead of hard-failing a stage on a momentary overload. Best-effort match
 *  against the CLI subprocess's surfaced text. NOTE: shares the crash retry's
 *  attempt budget, so a SUSTAINED overload still eventually fails — keep
 *  MAX_HEAVY modest unless on a high API tier. */
function isRateLimitError(err: unknown, stderr: string): boolean {
  const hay = ((err instanceof Error ? err.message : String(err)) + ' ' + stderr).toLowerCase();
  return /overloaded|rate.?limit|\b429\b|\b529\b|too many requests/.test(hay);
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Exponential backoff with jitter for a rate-limit retry (attempt is 1-based). */
function rateLimitBackoffMs(attempt: number): number {
  const base = 2000 * Math.pow(2, attempt - 1); // 2s, 4s, 8s, …
  return Math.min(60_000, base) + Math.floor(Math.random() * 500);
}

async function runStructuredQuery<Shape extends z.ZodRawShape>(
  makePrompt: () => string | AsyncIterable<SDKUserMessage>,
  promptDescriptionForErrors: string,
  resultSchema: Shape,
  opts: StructuredOptions
): Promise<z.infer<z.ZodObject<Shape>>> {
  requireAnthropicKey();
  const toolName = opts.toolName ?? 'submit_result';

  for (let attempt = 1; attempt <= PROCESS_CRASH_MAX_ATTEMPTS; attempt++) {
    let captured: z.infer<z.ZodObject<Shape>> | null = null;
    let stderrChunks: string[] = [];

    const submitTool = tool(
      toolName,
      opts.toolDescription ?? 'Submit your final structured result. Call this exactly once, as your last step.',
      resultSchema,
      async (args) => {
        captured = args as z.infer<z.ZodObject<Shape>>;
        return { content: [{ type: 'text' as const, text: 'received' }] };
      }
    );

    const serverName = 'structured-output';
    const server = createSdkMcpServer({ name: serverName, version: '0.0.1', tools: [submitTool] });
    const namespacedTool = `mcp__${serverName}__${toolName}`;

    try {
      const q = query({
        prompt: makePrompt(),
        options: {
          model: opts.model ?? CLAUDE_MODEL,
          mcpServers: { [serverName]: server },
          allowedTools: [namespacedTool, ...(opts.extraTools ?? [])],
          permissionMode: 'bypassPermissions',
          maxTurns: opts.maxTurns ?? 4,
          stderr: (data: string) => { stderrChunks.push(data); },
        },
      });

      // Drain to completion — the result payload is captured inside the tool
      // handler above, not parsed from the message stream. We do watch the
      // stream for the final 'result' message, though: it's the SDK's own
      // accounting of usage/total_cost_usd for this query, computed by Anthropic
      // from the live rate card — more accurate than a hand-maintained price
      // table (see harness/tools/cost-tracker.ts's doc comment).
      type ResultUsage = { usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null }; total_cost_usd: number };
      let resultMessage: ResultUsage | null = null;
      for await (const msg of q) {
        if ((msg as { type?: string }).type === 'result') {
          resultMessage = msg as unknown as ResultUsage;
        }
      }

      if (!captured) {
        throw new Error(`Claude query did not call ${toolName} — no structured result captured. Prompt head: ${promptDescriptionForErrors}`);
      }
      // Defensive: only trust the cast result message if it actually has the
      // numeric shape we expect. An SDK result message from an unusual
      // termination (e.g. error-during-execution) could omit total_cost_usd —
      // better to skip recording than push NaN/undefined into the cost ledger.
      if (resultMessage && typeof resultMessage.total_cost_usd === 'number' && resultMessage.usage) {
        recordClaudeUsage(opts.label ?? toolName, opts.model ?? CLAUDE_MODEL, resultMessage.usage, resultMessage.total_cost_usd);
      }
      return captured;
    } catch (err) {
      const rateLimited = isRateLimitError(err, stderrChunks.join(''));
      if ((!isProcessExitError(err) && !rateLimited) || attempt >= PROCESS_CRASH_MAX_ATTEMPTS) {
        if (isProcessExitError(err) && stderrChunks.length) {
          console.error(`  [${opts.label ?? toolName}] spawned Claude Code process crashed. stderr:\n${stderrChunks.join('')}`);
        }
        throw err;
      }
      if (rateLimited) {
        const waitMs = rateLimitBackoffMs(attempt);
        console.warn(`  [${opts.label ?? toolName}] API overloaded/rate-limited (attempt ${attempt}/${PROCESS_CRASH_MAX_ATTEMPTS}) — backing off ${Math.round(waitMs / 1000)}s before retry.`);
        await sleep(waitMs);
      } else {
        console.warn(
          `  [${opts.label ?? toolName}] spawned Claude Code process crashed (attempt ${attempt}/${PROCESS_CRASH_MAX_ATTEMPTS}): ` +
          `${(err as Error).message}. Retrying...` +
          (stderrChunks.length ? ` stderr: ${stderrChunks.join('').slice(0, 500)}` : ' (no stderr captured)')
        );
      }
    }
  }
  throw new Error(`runStructuredQuery: unreachable — exhausted ${PROCESS_CRASH_MAX_ATTEMPTS} attempts without returning or throwing.`);
}
