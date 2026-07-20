/**
 * Click-to-comment review gate for author-lesson-html.ts's output. Three
 * gates run in order per rebuild run (see build-experiences.ts):
 *   1. engine/first-interaction fixture (shared across all experiences in one
 *      run — the manipulative is chosen once per run, not per file)
 *   2. the first full lesson file
 *   3. each sibling lesson file
 *
 * Reuses the exact same checkpoint plumbing every other human gate in this
 * repo goes through — runRichCheckpoint (checkpoint-ui/server.ts) and
 * applyRichCheckpoint's corrections.jsonl capture (pipeline.ts) — rather than
 * inventing a parallel review mechanism. The only new piece is
 * renderLessonReview()'s click-anywhere element picker (render.ts), which
 * feeds the SAME CheckpointDecision.annotations shape as every other
 * annoTarget()-based checkpoint.
 *
 * Zero annotations = the gate passes as-is. Any annotation triggers a
 * re-authoring pass (author-lesson-html.ts, fed the annotations as
 * fixInstructions) and the SAME gate is re-served — never silently accepted
 * after a single round of feedback.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { applyRichCheckpoint } from '../../shared/checkpoint-ui/rich-checkpoint.ts';
import { renderLessonReview } from '../../shared/checkpoint-ui/render.ts';
import { verifyLessonFile } from '../../shared/lesson-verify.ts';
import { authorLessonHtml, type AuthorLessonHtmlOptions } from './author-lesson-html.ts';
import { CorrectionCapture } from '../../shared/correction.ts';

/** Same order of magnitude as this repo's other human-feedback retry caps
 *  (MAX_S5_RETRIES, MAX_GATE_RETRIES_PER_CAPABILITY) — a lesson that never
 *  converges after this many rounds needs a human to intervene directly on
 *  disk, not another automatic retry. */
const MAX_REVIEW_ROUNDS = 5;

export interface LessonReviewGateOptions {
  /** Human-readable label for the checkpoint log/UI, e.g. "Engine fixture — Reciprocals". */
  label: string;
  /** Tag recorded against corrections.jsonl (matches CorrectionRecord['experience_type'] usage elsewhere). */
  artifactTag: string;
  /** Absolute path to the HTML file under review (already authored, already verified). */
  htmlPath: string;
  /** Where to write the rendered checkpoint page, e.g. runDir/checkpoints/<name>.html. */
  checkpointOutputPath: string;
  autoApprove: boolean;
  corrections: CorrectionCapture;
  /** Re-invokes authorLessonHtml with fixInstructions when the reviewer leaves feedback. */
  reauthor: (fixInstructions: string) => Promise<{ htmlPath: string; testPath: string }>;
  /** Independently re-verifies the re-authored file before re-serving the gate. */
  testPath: string;
  repoRoot: string;
  /** False for the engine-fixture gate (gate 1) — fixtures are throwaway,
   *  English-only mechanic demos with no loc/t()/dropdown-order requirement. */
  requireTrilingual?: boolean;
  /** Passed to verifyLessonFile so policy checks (enough-practice, etc.) apply
   *  on every re-authoring pass, not just the initial one. */
  expType?: string;
  /** Run folder for glossary.json lookup during policy checks. */
  runDir?: string;
}

/**
 * Serves one review gate, looping on human feedback until either zero
 * annotations come back or MAX_REVIEW_ROUNDS is exhausted (thrown as an
 * error — a human must look at it directly, this is not silently swallowed).
 */
export async function runLessonReviewGate(opts: LessonReviewGateOptions): Promise<void> {
  let currentHtmlPath = opts.htmlPath;
  let currentTestPath = opts.testPath;

  for (let round = 1; round <= MAX_REVIEW_ROUNDS; round++) {
    const lessonUrl = '/lesson-under-review.html';
    const html = renderLessonReview({
      title: opts.label,
      subtitle: round === 1
        ? 'Click "Pick element", then click anything below to leave feedback tied to it.'
        : `Round ${round} — feedback from the previous round has been applied. Review again.`,
      lessonUrl,
    });

    const decision = await applyRichCheckpoint(
      opts.label,
      opts.artifactTag,
      html,
      opts.checkpointOutputPath,
      opts.autoApprove,
      opts.corrections,
      { [lessonUrl]: fs.readFileSync(currentHtmlPath, 'utf8') }
    );

    // A general note (the free-text box every checkpoint page has) is real,
    // actionable feedback even with zero per-element annotations — dropping
    // it here would silently discard it for re-authoring purposes even
    // though applyRichCheckpoint already recorded it to corrections.jsonl,
    // making it look approved when the reviewer actually asked for a change.
    if (!decision.annotations?.length && !decision.notes) {
      console.log(`  [lesson-review] ${opts.label}: approved with no feedback (round ${round}).`);
      return;
    }

    const feedbackCount = decision.annotations?.length ?? 0;
    console.log(`  [lesson-review] ${opts.label}: ${feedbackCount} annotation(s)${decision.notes ? ' + a general note' : ''} — re-authoring (round ${round}).`);
    const fixInstructions = [
      ...(decision.annotations ?? []).map(a => `On "${a.target_label}": ${a.comment}`),
      ...(decision.notes ? [`General note: ${decision.notes}`] : []),
    ].join('\n');

    const reauthored = await opts.reauthor(fixInstructions);
    currentHtmlPath = reauthored.htmlPath;
    currentTestPath = reauthored.testPath;

    const verify = await verifyLessonFile(currentHtmlPath, currentTestPath, opts.repoRoot, {
      requireTrilingual: opts.requireTrilingual ?? true,
      expType: opts.expType,
      runDir: opts.runDir,
    });
    if (!verify.ok) {
      throw new Error(
        `lesson-review-loop: re-authored "${opts.label}" failed independent verification after applying ` +
        `review feedback:\n${verify.errors.join('\n')}`
      );
    }
  }

  throw new Error(
    `lesson-review-loop: "${opts.label}" still had unresolved feedback after ${MAX_REVIEW_ROUNDS} review rounds. ` +
    `A human should edit ${currentHtmlPath} directly rather than retrying further automatically.`
  );
}

/** Convenience wrapper: builds the `reauthor` closure from the same
 *  AuthorLessonHtmlOptions the initial authoring call used, so callers don't
 *  have to re-thread runDir/exp/fewShotPairs/repoRoot by hand. */
export function reauthorClosure(baseOpts: AuthorLessonHtmlOptions) {
  return async (fixInstructions: string) => {
    const result = await authorLessonHtml({ ...baseOpts, fixInstructions });
    return { htmlPath: result.htmlPath, testPath: result.testPath };
  };
}

export function markerPathForRun(runDir: string, name: string): string {
  return path.join(runDir, 'checkpoints', `.${name}-approved`);
}
