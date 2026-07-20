/**
 * Shared verifier for hand-authored lesson HTML (author-lesson-html.ts) and
 * its sibling walkthrough test. Encodes the same static assertions the golden
 * Reciprocals *.walkthrough.test.ts files already make by hand (see
 * references/reciprocals/
 * Reciprocals/context_model_work.walkthrough.test.ts) so authoring and review
 * retries check the SAME things a human reviewer already trusts, instead of a
 * fresh, possibly-looser set of rules.
 *
 * The runtime/beat-walkthrough behavior itself is NOT re-implemented here —
 * that lives in the sibling *.walkthrough.test.ts file the authoring agent
 * writes per lesson (every lesson's beats/interactions differ). This module
 * only re-runs that test file via vitest and reports pass/fail, plus the
 * lesson-independent static checks below.
 *
 * Policy checks (checkPolicyConstraints) enforce a deterministic subset of the
 * Screen Design Policy and Language Policy (the governing PDFs live in
 * "documents policy/Screen Design Policy.pdf" and ".../Language Policy.pdf");
 * the same rules are injected as prompt text by author-lesson-html.ts's
 * buildPolicyInjection(). NOTE: this is a SUBSET — many PDF rules are only
 * LLM-enforced via the prompt, and a few checks below are topic-specific
 * (place value / multiplication). See the review notes in that file.
 */
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import * as vm from 'node:vm';
import { criticOffline } from './critics/c2-offline.ts';

export interface LessonVerifyResult {
  ok: boolean;
  errors: string[];
}

/**
 * Safely evaluate the `const loc = { ... }` object literal the authoring agent
 * wrote, WITHOUT `eval()` in this process.
 *
 * Why not eval: the HTML is model-generated and then executed in the verifier
 * (a trusted Node process holding ANTHROPIC_API_KEY etc.). A plain
 * `(0, eval)(...)` runs whatever the agent put inside that object literal in
 * OUR realm — a getter or IIFE could read process.env or call fetch during
 * "deterministic" verification. Instead we run it in a fresh vm context whose
 * global has only JS intrinsics: no `process`, `require`, `fetch`, `Buffer`,
 * or timers exist there, so a hostile getter throws ReferenceError instead of
 * exfiltrating anything, and the 1s timeout bounds any accidental loop.
 */
function parseLocLiteral(objectLiteral: string): Record<string, Record<string, string>> {
  const sandbox = Object.create(null) as object;
  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });
  const script = new vm.Script('(' + objectLiteral + ')');
  return script.runInContext(context, { timeout: 1000 }) as Record<string, Record<string, string>>;
}

/** Static checks against the raw HTML text — no jsdom needed. Mirrors the
 *  "static constraints" describe() block every golden walkthrough test has.
 *  `requireTrilingual` is false for engine fixtures (gate 1) — those are
 *  throwaway, English-only mechanic demos, not shipped lesson content, so the
 *  loc/t()/dropdown-order rules (which only make sense for a real lesson)
 *  don't apply to them. */
export function checkStaticConstraints(html: string, requireTrilingual: boolean = true): string[] {
  const errors: string[] = [];

  // Reuse the pipeline's own offline critic rather than a narrower, hand-rolled
  // subset — it also catches protocol-relative URLs, Google Fonts, unpkg/
  // jsdelivr/cdnjs, XMLHttpRequest/WebSocket/EventSource/sendBeacon, and SRI
  // integrity= attributes, none of which a plain http(s)/fetch/"cdn."/
  // @font-face check would catch (e.g. `<link href="//fonts.googleapis.com/...">`).
  const offlineVerdict = criticOffline(html);
  if (!offlineVerdict.pass) {
    errors.push(...offlineVerdict.findings.map(f => `offline violation: ${f.message}`));
  }

  if (html.includes('\\frac{')) {
    errors.push('LaTeX violation: found literal "\\frac{" — fractions must render as inline SVG, never LaTeX source text.');
  }

  // Bootstrap timing (RULE 16): the window.Tts runtime is injected in a SEPARATE
  // <script> that loads after the lesson script, so a parse-time initial render —
  // a bare top-level (zero-indent) renderBeat()/startLesson() call — runs while
  // window.Tts is still undefined and silently skips beat 1's on_enter narration
  // (beats 2+ narrate, beat 1 does not). The first render must be deferred to
  // DOMContentLoaded. In-function calls are indented, so a zero-indent init call
  // is always the parse-time bootstrap; the correct deferred pattern has none.
  // Gate on the ABSENCE of DOMContentLoaded: the mandated correct pattern always
  // uses it, so a bare top-level init only indicates the bug when no deferral is
  // present anywhere — this also avoids false-flagging a correctly-deferred lesson
  // whose `else` body happens to be written at column 0.
  if (html.includes('data-tts-gate') && !html.includes('DOMContentLoaded')) {
    const parseTimeInit = /^(renderBeat|startLesson)\s*\([^)]*\)\s*;?\s*$/m;
    const m = html.match(parseTimeInit);
    if (m) {
      errors.push(
        `bootstrap timing: found a parse-time initial render "${m[0].trim()}" not deferred to ` +
        `DOMContentLoaded. beat 1's on_enter narration will be skipped because window.Tts is not ` +
        `yet defined. Wrap it: if (document.readyState === 'loading') ` +
        `document.addEventListener('DOMContentLoaded', startLesson); else startLesson();`
      );
    }
  }

  if (!requireTrilingual) return errors;

  const optionOrder = Array.from(html.matchAll(/<option value="(\w+)">/g)).map(m => m[1]);
  const langOptions = optionOrder.filter(v => v === 'pa' || v === 'hi' || v === 'en');
  if (langOptions.join(',') !== 'pa,hi,en') {
    errors.push(`lang dropdown order must be pa -> hi -> en, found: [${langOptions.join(', ')}]`);
  }

  const locMatch = html.match(/const loc = (\{[\s\S]*?\n\s*\};)/);
  if (!locMatch) {
    errors.push('could not find a "const loc = { ... };" trilingual dictionary in the script.');
  } else {
    try {
      const loc = parseLocLiteral(locMatch[1].slice(0, -1));
      const enKeys = Object.keys(loc.en ?? {}).sort();
      const hiKeys = Object.keys(loc.hi ?? {}).sort();
      const paKeys = Object.keys(loc.pa ?? {}).sort();
      if (enKeys.length === 0) errors.push('loc.en has no keys.');
      if (JSON.stringify(hiKeys) !== JSON.stringify(enKeys)) {
        errors.push(`loc.hi key set differs from loc.en (missing/extra: ${diffKeys(enKeys, hiKeys)}).`);
      }
      if (JSON.stringify(paKeys) !== JSON.stringify(enKeys)) {
        errors.push(`loc.pa key set differs from loc.en (missing/extra: ${diffKeys(enKeys, paKeys)}).`);
      }
    } catch (err) {
      errors.push(`could not evaluate the loc dictionary: ${(err as Error).message}`);
    }
  }

  return errors;
}

function diffKeys(base: string[], other: string[]): string {
  const baseSet = new Set(base);
  const otherSet = new Set(other);
  const missing = base.filter(k => !otherSet.has(k));
  const extra = other.filter(k => !baseSet.has(k));
  return `missing=[${missing.join(', ')}] extra=[${extra.join(', ')}]`;
}

/** Runs the sibling walkthrough test file via vitest as a subprocess and
 *  reports pass/fail. Errors (not just failures) are caught and reported the
 *  same way — a crashed test run must never look like a passing one.
 *
 *  Invokes vitest's own JS bin via `node` directly (not `npx`/`npx.cmd`) —
 *  execFileSync-ing a .cmd shim on Windows without shell:true fails with
 *  EINVAL (a known Node behavior), and shell:true would need its own argument
 *  escaping. Resolving the real .mjs entrypoint from node_modules sidesteps
 *  both, and works identically cross-platform. */
/** Vitest verify timeout. Env-tunable so a saturated machine (e.g. several heavy
 *  runs sharing vitest under AGENTIC_MAX_HEAVY_RUNS>1) can be given more headroom. */
const VERIFY_TIMEOUT_MS = Math.max(30_000, Number(process.env.AGENTIC_VERIFY_TIMEOUT_MS ?? 120_000));

function runWalkthroughTest(testPath: string, repoRoot: string): string[] {
  const requireFromRepoRoot = createRequire(path.join(repoRoot, 'package.json'));
  const vitestBin = requireFromRepoRoot.resolve('vitest/vitest.mjs');
  // Returns null on success, or a failure descriptor.
  const runOnce = (): { timedOut: boolean; output: string } | null => {
    try {
      execFileSync(
        process.execPath,
        [vitestBin, 'run', testPath, '--reporter=basic'],
        { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe', timeout: VERIFY_TIMEOUT_MS }
      );
      return null;
    } catch (err: any) {
      // execFileSync sets killed/signal when it kills the process on timeout.
      const timedOut = err?.killed === true || err?.signal === 'SIGTERM' || err?.code === 'ETIMEDOUT';
      const output = [err?.stdout, err?.stderr].filter(Boolean).join('\n');
      return { timedOut, output };
    }
  };
  let res = runOnce();
  // A timeout usually means the machine is saturated (parallel heavy runs sharing
  // vitest), not a genuine test failure. Retry once before reporting failure so
  // contention doesn't manufacture false failures that trigger costly re-author rounds.
  if (res && res.timedOut) {
    console.warn(`  [verify] walkthrough test timed out after ${Math.round(VERIFY_TIMEOUT_MS / 1000)}s (machine may be saturated) — retrying once.`);
    res = runOnce();
  }
  if (!res) return [];
  const label = res.timedOut
    ? 'walkthrough test timed out twice (machine may be saturated; may not be a real failure)'
    : 'walkthrough test failed';
  return [`${label} (${path.basename(testPath)}):\n${res.output.slice(0, 4000)}`];
}

/**
 * Policy checks derived from the two governing policy PDFs under
 * "documents policy/" (Screen Design Policy, Language Policy).
 *
 * These run after the existing static checks and the walkthrough test.
 * They are deterministic string/structure checks — no LLM call.
 *
 * @param html     Raw HTML source.
 * @param runDir   Run folder path (used to read glossary.json and
 *                 interaction_checks.json when present).
 * @param expType  Experience type string, used to gate the enough-practice
 *                 check to `completion_practice` and `exit` files.
 */
export function checkPolicyConstraints(
  html: string,
  runDir: string,
  expType?: string
): string[] {
  const errors: string[] = [];

  // ── Screen Design Policy checks ──────────────────────────────────────────

  // [1] Every screen group must have a <!-- screen: <job> --> comment.
  const screenComments = Array.from(html.matchAll(/<!--\s*screen\s*:\s*([^-]+?)\s*-->/gi));
  if (screenComments.length === 0) {
    errors.push(
      'Screen Design Policy [1]: no <!-- screen: <job> --> comments found. ' +
      'Every screen must declare its job (one of the 9 primary functions).'
    );
  }

  // [4] / [5] Every event listener element that has drag/pointer behaviour
  // must also have a direct click/tap handler on the same element.
  // Heuristic: if "draggable" attribute appears, a click/pointerdown handler
  // must also appear on the same line or within 10 lines.
  if (html.includes('draggable=') || html.includes('dragstart')) {
    const hasTapFallback =
      html.includes('pointerdown') ||
      html.includes('onclick') ||
      (html.includes('click') && html.includes('addEventListener'));
    if (!hasTapFallback) {
      errors.push(
        'Screen Design Policy [4/5]: drag interaction found but no click/pointerdown ' +
        'fallback detected. Every drag must have a tap/click alternative on the same target.'
      );
    }
  }

  // [6] No auto-disappearing toast carrying a mathematical concept.
  // Heuristic: setTimeout removing an element that contains known concept words.
  if (/setTimeout\s*\([^)]*\bremove\b|setTimeout\s*\([^)]*\.style\.display\s*=\s*['"]none['"]/i.test(html)) {
    // Only flag if it's close to a math concept term. Terms are drawn from this
    // run's glossary.json (topic-specific), not a fixed concept family — when no
    // glossary is present this list is empty and the check does not fire.
    const conceptTerms = loadConceptTerms(runDir);
    const hasMathInToast = conceptTerms.some(term => {
      const termIdx = html.indexOf(term);
      if (termIdx < 0) return false;
      const nearby = html.slice(Math.max(0, termIdx - 300), termIdx + 300);
      return /setTimeout/.test(nearby);
    });
    if (hasMathInToast) {
      errors.push(
        'Screen Design Policy [6]: a mathematical concept term appears near a ' +
        'setTimeout-based auto-remove. Essential information must not disappear automatically.'
      );
    }
  }

  // [8] Rule card with no example: a rule statement followed by no illustrative instance.
  // Heuristic: if <!-- screen: Rule Consolidation --> present, at least two numeric
  // examples (a digit×multiplier= pattern) must also appear in the HTML.
  const hasRuleScreen = /<!--\s*screen\s*:\s*Rule Consolidation/i.test(html);
  if (hasRuleScreen) {
    // Any worked example counts, not just digit×multiplier: a number
    // (integer/decimal/fraction) joined to another value by an operator or
    // relation (× · * + − / < > = ≤ ≥). Keeps the "rule follows ≥2 examples"
    // intent while staying topic-agnostic.
    const examplePattern = /-?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?\s*[×x*·+\-−\/<>=≤≥]\s*-?\d/g;
    const exampleMatches = Array.from(html.matchAll(examplePattern));
    if (exampleMatches.length < 2) {
      errors.push(
        'Screen Design Policy [8]: Rule Consolidation screen present but fewer than ' +
        '2 worked examples found. A rule card must be preceded by ≥2 concrete examples.'
      );
    }
  }

  // [9] Comparison screen with no marked relation.
  const hasComparisonScreen = /<!--\s*screen\s*:\s*Comparison/i.test(html);
  if (hasComparisonScreen) {
    const hasRelation =
      /data-relation/.test(html) ||
      /class="[^"]*\b(same|different|changed|unchanged|correct|incorrect|before|after)\b/.test(html) ||
      /\b(same|different|changed|unchanged|correct|incorrect|before|after)\b/.test(html);
    if (!hasRelation) {
      errors.push(
        'Screen Design Policy [9]: Comparison screen found but no marked comparison ' +
        'relation (data-relation, or CSS class/text containing same/different/changed/ ' +
        'unchanged/correct/incorrect/before/after). A comparison screen must mark what is compared.'
      );
    }
  }

  // [13] Correction message that is only "Wrong", "Incorrect", or "Try again".
  // Check that none of the feedback strings in loc.* are ONLY these words.
  const bareRejectPattern = /:\s*['"](?:Wrong|Incorrect|Try again)['"](?:\s*[,}])/g;
  if (bareRejectPattern.test(html)) {
    errors.push(
      'Screen Design Policy [13]: a feedback/loc string is only "Wrong", "Incorrect", ' +
      'or "Try again" with no additional sentence. Correction messages must name the ' +
      'specific error and what relation to inspect next.'
    );
  }

  // Direct Manipulation mandatory elements: for every DM screen, check the 5 required parts.
  const hasDMScreen = /<!--\s*screen\s*:\s*Direct Manipulation/i.test(html);
  if (hasDMScreen) {
    const missing5: string[] = [];
    // action prompt: an instruction sentence (L1) — heuristic: a sentence ending with "."
    // that contains an imperative verb near the DM section
    if (!/\b(?:tap|drag|place|click|select|choose|press|touch)\b/i.test(html)) {
      missing5.push('action prompt (imperative verb: tap/drag/place/click/select)');
    }
    // visible state change: some JS update pushes new state to the DOM after the
    // action (topic-agnostic — any manipulative that changes on-screen state has one).
    if (!/textContent|innerHTML|innerText|\.value\s*=|classList\.(?:add|remove|toggle)|setAttribute|dataset\./.test(html)) {
      missing5.push('visible state change (a JS update to on-screen text/DOM after the learner acts)');
    }
    // state-based feedback: a feedback mechanism
    if (!/(feedback|correct|wrong|shake|highlight|green|red)/i.test(html)) {
      missing5.push('state-based feedback (correct/wrong/shake/highlight)');
    }
    if (missing5.length > 0) {
      errors.push(
        `Screen Design Policy §2.8: Direct Manipulation screen is missing required element(s): ` +
        missing5.join(', ') + '.'
      );
    }
  }

  // [Rule 16] Narration-gated advance: the Continue/Next button must be gated
  // on the audio 'ended' event (or a setTimeout fallback). Heuristic: if the
  // HTML has a continue/next button, there must be either an 'ended' event
  // listener or a setTimeout that enables it.
  const hasContinueBtn = /id=["'][^"']*(?:continue|next|btn-next|btn-continue)[^"']*["']|class=["'][^"']*(?:continue|next-btn)[^"']*["']/i.test(html);
  if (hasContinueBtn) {
    const hasNarrationGate =
      /\.addEventListener\s*\(\s*['"]ended['"]/i.test(html) ||
      /\.onended\s*=/i.test(html) ||
      /setTimeout[^}]+(?:enable|disabled\s*=\s*false|removeAttribute\s*\(\s*['"]disabled)/i.test(html);
    if (!hasNarrationGate) {
      errors.push(
        'Navigation [Rule 16]: Continue/Next button found but no narration gate detected. ' +
        "The button must be disabled until audio 'ended' fires (or a setTimeout fallback " +
        'based on narration duration). A Continue button active before narration ends is invalid.'
      );
    }
  }

  // [Rule 17] Back navigation: every lesson must have a Back button that
  // restores the previous beat's state via a history stack.
  // Heuristic: check for a back/prev button AND a history/stack variable.
  const hasBackBtn = /id=["'][^"']*(?:back|prev|btn-back|btn-prev)[^"']*["']|class=["'][^"']*(?:back-btn|prev-btn)[^"']*["']|\bBack\b|\bPrevious\b/i.test(html);
  if (!hasBackBtn) {
    errors.push(
      'Navigation [Rule 17]: no Back button found. Every beat (except Beat 1) must have ' +
      'a Back button that returns to the previous beat and restores its state.'
    );
  }
  const hasHistoryStack = /beatHistory|history\.push|prevBeat|previousBeat|beatStack/i.test(html);
  if (hasBackBtn && !hasHistoryStack) {
    errors.push(
      'Navigation [Rule 17]: Back button present but no beat history stack detected ' +
      '(beatHistory / beatStack / prevBeat). The Back button must restore previous beat ' +
      'state from a stack, not just decrement a counter.'
    );
  }

  // ── Language Policy checks ────────────────────────────────────────────────

  // [comprehension] No loc.en value should exceed 15 words.
  try {
    const locMatch = html.match(/const loc = (\{[\s\S]*?\n\s*\};)/);
    if (locMatch) {
      const loc = parseLocLiteral(locMatch[1].slice(0, -1));
      const enKeys = Object.keys(loc.en ?? {});
      for (const key of enKeys) {
        const val = loc.en[key] ?? '';
        const wordCount = val.trim().split(/\s+/).length;
        if (wordCount > 15) {
          errors.push(
            `Language Policy [comprehension]: loc.en["${key}"] has ${wordCount} words — ` +
            `exceeds the 15-word screen-text limit. Rewrite as ≤15 words.`
          );
        }
      }

      // [dignity] Language Policy §4.3: "Praise is allowed, but reasoning must
      // remain present." So we flag a value ONLY when it is praise-ONLY — the
      // whole feedback string is the praise phrase with nothing else. A string
      // like "Great job! The rows are equal." is VALID (praise + reasoning) and
      // must NOT be flagged; the previous `includes()` check wrongly rejected it.
      const praisePhrases = ['Yay', 'Great job', "You're so smart", 'Excellent', 'Wow', 'Awesome', 'Well done'];
      const praiseOnly = new RegExp(
        '^\\s*(?:' + praisePhrases.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')[\\s!.…]*$',
        'i'
      );
      for (const lang of ['en', 'hi', 'pa'] as const) {
        for (const [key, val] of Object.entries(loc[lang] ?? {})) {
          const bare = String(val).replace(/<[^>]*>/g, ' ').trim();
          if (praiseOnly.test(bare)) {
            errors.push(
              `Language Policy [dignity]: loc.${lang}["${key}"] is praise-only ("${bare}"). ` +
              `Praise is allowed only when reasoning is also present (Language Policy §4.3).`
            );
          }
        }
      }

      // [pure vernacular] loc.hi and loc.pa must not contain Latin-alphabet words
      // other than approved loanwords.
      // HTML tag names (em, br, strong, span, div, etc.) and single-letter words
      // are not treated as code-mixing — only multi-word runs that look like
      // English phrases embedded in a vernacular sentence.
      const HTML_TAG_NAMES = new Set([
        'em', 'br', 'strong', 'span', 'div', 'p', 'a', 'li', 'ul', 'ol',
        'b', 'i', 'u', 's', 'sup', 'sub', 'hr', 'td', 'tr', 'th',
      ]);
      const approvedLoanwords = loadApprovedLoanwords(runDir);
      // Build a flat set of individual tokens from every approved loanword phrase
      const approvedTokens = new Set(
        approvedLoanwords.flatMap(lw => lw.toLowerCase().split(/\s+/))
      );
      for (const lang of ['hi', 'pa'] as const) {
        for (const [key, val] of Object.entries(loc[lang] ?? {})) {
          // Strip HTML tags before scanning so tag names don't fire
          const stripped = String(val).replace(/<[^>]*>/g, ' ');
          const latinWords = Array.from(stripped.matchAll(/\b[a-zA-Z]{2,}\b/g))
            .map(m => m[0]!.toLowerCase())
            .filter(w => !HTML_TAG_NAMES.has(w));
          for (const word of latinWords) {
            if (!approvedTokens.has(word)) {
              errors.push(
                `Language Policy [pure vernacular]: loc.${lang}["${key}"] contains ` +
                `Latin-alphabet word "${word}" which is not an approved loanword. ` +
                `Rewrite the whole sentence in ${lang === 'hi' ? 'Hindi' : 'Punjabi'}.`
              );
              break; // one error per key is enough
            }
          }
        }
      }

      // [glossary consistency] Approved terms must be used; synonyms flagged.
      // The synonym map is topic-specific, so it is read from glossary.json's
      // optional `synonyms` field. When absent (most topics), this check is a
      // no-op rather than asserting any one concept family's synonyms.
      const glossarySynonyms = loadGlossarySynonyms(runDir);
      for (const [approved, synonyms] of Object.entries(glossarySynonyms)) {
        for (const [key, val] of Object.entries(loc.en ?? {})) {
          for (const syn of synonyms) {
            if (String(val).toLowerCase().includes(syn)) {
              errors.push(
                `Language Policy [glossary]: loc.en["${key}"] uses synonym "${syn}" ` +
                `instead of approved term "${approved}".`
              );
            }
          }
        }
      }
    }
  } catch {
    // loc parsing already checked in checkStaticConstraints; skip silently here
  }

  // [enough practice] lands / completion_practice files must have ≥3 distinct exercise numbers
  // with decreasing support (guided → faded → independent markers).
  if (expType === 'completion_practice' || expType === 'exit') {
    // Count distinct exercise values (integers, decimals, or simple fractions)
    // so topics whose items are not 3–5 digit integers — decimals, fractions,
    // small numbers — are not falsely failed. <style> is stripped first to keep
    // CSS pixel/colour numbers out of the count.
    const htmlNoStyle = html.replace(/<style[\s\S]*?<\/style>/gi, ' ');
    const distinctNumbers = new Set(
      Array.from(htmlNoStyle.matchAll(/-?\d+(?:\.\d+)?(?:\/\d+)?/g)).map(m => m[0])
    );
    if (distinctNumbers.size < 3) {
      errors.push(
        `Language Policy [enough practice]: ${expType} file has only ${distinctNumbers.size} distinct ` +
        `exercise values (found: ${Array.from(distinctNumbers).join(', ')}). ` +
        `A practice file must have ≥3 distinct items with decreasing support.`
      );
    }
    // Check that support markers decrease: look for data-tag difficulty attributes
    const difficulties = Array.from(
      html.matchAll(/"difficulty"\s*:\s*"(low|medium|high)"/g)
    ).map(m => m[1]);
    const hasGuided      = difficulties.includes('low');
    const hasFaded       = difficulties.includes('medium');
    const hasIndependent = difficulties.includes('high');
    if (expType === 'completion_practice' && !(hasGuided && hasFaded)) {
      errors.push(
        `Screen Design Policy [enough practice]: completion_practice must have beats tagged ` +
        `difficulty "low" (guided) and "medium" (faded). Found: [${[...new Set(difficulties)].join(', ')}].`
      );
    }
  }

  // [TTS manifest] verify tts_manifest.json exists alongside the HTML.
  if (runDir) {
    const ttsPath = path.join(runDir, 'tts_manifest.json');
    if (!fs.existsSync(ttsPath)) {
      errors.push(
        'Language Policy [TTS manifest]: tts_manifest.json not found in the run folder. ' +
        'The authoring agent must write this file alongside the HTML.'
      );
    }
  }

  return errors;
}

interface GlossaryFile {
  entries?: Array<{ en?: string; hi?: string; pa?: string }>;
  approved_loanwords?: string[];
  /** Optional, topic-specific: approved-term → [synonyms to flag]. */
  synonyms?: Record<string, string[]>;
}

/** Parse glossary.json from the run folder, or null when absent/unreadable. */
function loadGlossary(runDir: string): GlossaryFile | null {
  if (!runDir) return null;
  const glossaryPath = path.join(runDir, 'glossary.json');
  if (!fs.existsSync(glossaryPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(glossaryPath, 'utf8')) as GlossaryFile;
  } catch {
    return null;
  }
}

/** Approved loanwords for the pure-vernacular check, from this run's glossary.
 *  Empty when no glossary is present — the deterministic bridge always writes
 *  one before authoring, so this is topic-derived, never a fixed concept list. */
function loadApprovedLoanwords(runDir: string): string[] {
  return loadGlossary(runDir)?.approved_loanwords ?? [];
}

/** Concept terms (any language) from this run's glossary, for the auto-remove
 *  toast check. Empty when no glossary is present, so the check does not fire. */
function loadConceptTerms(runDir: string): string[] {
  const g = loadGlossary(runDir);
  if (!g) return [];
  const terms = new Set<string>();
  for (const e of g.entries ?? []) {
    for (const t of [e.en, e.hi, e.pa]) {
      if (t && t.trim()) terms.add(t.trim());
    }
  }
  for (const lw of g.approved_loanwords ?? []) {
    if (lw && lw.trim()) terms.add(lw.trim());
  }
  return Array.from(terms);
}

/** Topic-specific synonym map from glossary.json (optional). Empty when absent,
 *  making the synonym-drift check a no-op rather than concept-family-specific. */
function loadGlossarySynonyms(runDir: string): Record<string, string[]> {
  return loadGlossary(runDir)?.synonyms ?? {};
}

export async function verifyLessonFile(
  htmlPath: string,
  testPath: string,
  repoRoot: string,
  opts: { requireTrilingual?: boolean; expType?: string; runDir?: string } = {}
): Promise<LessonVerifyResult> {
  const errors: string[] = [];

  if (!fs.existsSync(htmlPath)) {
    return { ok: false, errors: [`HTML file not found: ${htmlPath}`] };
  }
  if (!fs.existsSync(testPath)) {
    return { ok: false, errors: [`walkthrough test file not found: ${testPath}`] };
  }

  const html = fs.readFileSync(htmlPath, 'utf8');
  errors.push(...checkStaticConstraints(html, opts.requireTrilingual ?? true));

  // Run policy checks for lesson files (not fixtures — fixtures have no
  // screen jobs, no trilingual loc, and no practice ramp).
  if (opts.requireTrilingual !== false) {
    const runDir = opts.runDir ?? path.dirname(htmlPath);
    errors.push(...checkPolicyConstraints(html, runDir, opts.expType));
  }

  errors.push(...runWalkthroughTest(testPath, repoRoot));

  return { ok: errors.length === 0, errors };
}
