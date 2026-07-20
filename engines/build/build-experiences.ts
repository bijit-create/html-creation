import * as fs from 'node:fs';
import * as path from 'node:path';
import { CorrectionCapture } from '../../shared/correction.ts';
import { authorLessonHtml, clearSessionSidecar, type FewShotPair } from './author-lesson-html.ts';
import { runLessonReviewGate, reauthorClosure, markerPathForRun } from './lesson-review-loop.ts';
import type { StageSpec, ExperiencePlan } from '../../shared/types.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

const RECIPROCALS_RUN_DIR = path.join(
  REPO_ROOT, 'references', 'reciprocals'
);
const RECIPROCALS_FEWSHOT: FewShotPair[] = [
  {
    label: 'Reciprocals / context_model_work',
    htmlPath: path.join(RECIPROCALS_RUN_DIR, 'context_model_work.html'),
    testPath: path.join(RECIPROCALS_RUN_DIR, 'context_model_work.walkthrough.test.ts'),
  },
  {
    label: 'Reciprocals / completion_practice',
    htmlPath: path.join(RECIPROCALS_RUN_DIR, 'completion_practice.html'),
    testPath: path.join(RECIPROCALS_RUN_DIR, 'completion_practice.walkthrough.test.ts'),
  },
];

export interface BuildExperiencesResult {
  built: string[];
  /** Excluded by the `only` filter — the operator didn't select them this run. */
  skipped: string[];
  /** Already approved on disk (marker + HTML present) and skipped so a re-run
   *  RESUMES from where it stopped instead of re-authoring finished work. Kept
   *  separate from `skipped` so callers can report "resumed past" distinctly and
   *  so an all-already-approved re-run still counts as a successful build. */
  skippedApproved: string[];
  failed: { exp: string; error: string }[];
}

export interface ExperienceSummary {
  type: string;
  l2_goal: string;
  file_name: string;
  html_exists: boolean;
}

export function resolveRunDir(givenDir: string): string {
  if (fs.existsSync(path.join(givenDir, 'plan.json'))) return givenDir;
  if (!fs.existsSync(givenDir) || !fs.statSync(givenDir).isDirectory()) return givenDir;
  const subdirs = fs.readdirSync(givenDir, { withFileTypes: true }).filter(d => d.isDirectory());
  if (subdirs.length === 1) {
    const candidate = path.join(givenDir, subdirs[0]!.name);
    if (fs.existsSync(path.join(candidate, 'plan.json'))) return candidate;
  }
  return givenDir;
}

export function inspectRunDir(runDirGiven: string): { stage_id: string; run_dir: string; experiences: ExperienceSummary[] } {
  const runDir = resolveRunDir(runDirGiven);
  const runMetaPath = path.join(runDir, 'run_meta.json');
  if (!fs.existsSync(runMetaPath)) {
    throw new Error(
      `Missing run_meta.json in ${runDir} — either this run predates run_meta.json (re-run the ` +
      `full pipeline once to backfill it) or the path doesn't point at a stage folder.`
    );
  }
  const { stage } = JSON.parse(fs.readFileSync(runMetaPath, 'utf8')) as { stage: StageSpec };

  const planPath = path.join(runDir, 'plan.json');
  if (!fs.existsSync(planPath)) {
    throw new Error(`Missing plan.json in ${runDir} — the experience plan has not been generated for this run.`);
  }
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8')) as ExperiencePlan;

  const experiences: ExperienceSummary[] = plan.experiences.map(exp => ({
    type: exp.type,
    l2_goal: exp.L2_goal,
    file_name: exp.file_name,
    html_exists: fs.existsSync(path.join(runDir, exp.file_name)),
  }));

  return { stage_id: stage.stage_id, run_dir: runDir, experiences };
}

export async function buildExperiencesFromDisk(
  runDirGiven: string,
  only?: string[],
  autoApproveOverride?: boolean
): Promise<BuildExperiencesResult> {
  const runDir = resolveRunDir(runDirGiven);
  const result: BuildExperiencesResult = { built: [], skipped: [], skippedApproved: [], failed: [] };

  const runMetaPath = path.join(runDir, 'run_meta.json');
  if (!fs.existsSync(runMetaPath)) {
    throw new Error(`Missing run_meta.json: this run predates run_meta.json — re-run the full pipeline once to backfill it.`);
  }
  const { input, stage } = JSON.parse(fs.readFileSync(runMetaPath, 'utf8')) as { input: any; stage: StageSpec };

  for (const required of [
    'spec.json', 'learning_design.json', 'plan.json',
    'manipulative_design_brief.json', 'asset_production_plan.json', 'interaction_checks.json',
  ]) {
    if (!fs.existsSync(path.join(runDir, required))) {
      throw new Error(`Missing ${required}: the upstream design-time artifacts have not been generated for this run.`);
    }
  }
  const planPath = path.join(runDir, 'plan.json');
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8')) as ExperiencePlan;

  const corrections = new CorrectionCapture(runDir, stage.stage_id);
  const autoApprove = autoApproveOverride ?? input.yes ?? false;

  const onlySet = only && only.length > 0 ? new Set(only) : null;
  const expsToBuild = plan.experiences.filter(exp => !onlySet || onlySet.has(exp.type));
  for (const exp of plan.experiences) {
    if (onlySet && !onlySet.has(exp.type)) result.skipped.push(exp.type);
  }

  if (expsToBuild.length === 0) return result;

  const fixtureMarker = markerPathForRun(runDir, 'engine-fixture');
  if (!fs.existsSync(fixtureMarker)) {
    try {
      await runEngineFixtureGate(runDir, expsToBuild[0]!, stage, corrections, autoApprove);
      fs.mkdirSync(path.dirname(fixtureMarker), { recursive: true });
      fs.writeFileSync(fixtureMarker, new Date().toISOString(), 'utf8');
    } catch (err: any) {
      console.error(`✗ Engine fixture gate failed: ${err.message}`);
      for (const exp of expsToBuild) result.failed.push({ exp: exp.type, error: `engine fixture gate: ${err.message}` });
      return result;
    }
  }

  for (const exp of expsToBuild) {
    // RESUME: an experience that already has BOTH its approval marker and its
    // HTML file on disk is finished — skip it so a re-run picks up where a
    // stalled/failed run left off instead of re-authoring (~12 min) verified,
    // human-approved work. This is the "skip already-approved" optimization the
    // approval-marker write below was originally added to enable.
    //
    // Exception: when the operator EXPLICITLY named this experience in `only`
    // (the Rebuild panel's per-experience picker), that's a deliberate "redo
    // this one" — never skip it. Since expsToBuild is already filtered to
    // onlySet members, "explicitly selected" is exactly "onlySet has it".
    const explicitlySelected = !!(onlySet && onlySet.has(exp.type));
    const approvalMarker = markerPathForRun(runDir, exp.type);
    const expHtmlPath = path.join(runDir, exp.file_name);
    if (!explicitlySelected && fs.existsSync(approvalMarker) && fs.existsSync(expHtmlPath)) {
      console.log(`↩ ${exp.type}: already approved on disk — skipping (resume).`);
      result.skippedApproved.push(exp.type);
      continue;
    }

    try {
      console.log(`✦ Authoring experience: ${exp.type}...`);
      // A deliberate rebuild (operator picked this experience) must start fresh —
      // never resume the ORIGINAL build's frozen session. Clear any sidecar first.
      if (explicitlySelected) clearSessionSidecar(runDir, exp.type);
      const baseOpts = {
        runDir,
        exp,
        fewShotPairs: RECIPROCALS_FEWSHOT,
        repoRoot: REPO_ROOT,
      };
      const authored = await authorLessonHtml(baseOpts);

      await runLessonReviewGate({
        label: `${exp.type} — lesson review`,
        artifactTag: exp.type,
        htmlPath: authored.htmlPath,
        checkpointOutputPath: path.join(runDir, 'checkpoints', `${exp.type}-review.html`),
        autoApprove,
        corrections,
        reauthor: reauthorClosure(baseOpts),
        testPath: authored.testPath,
        repoRoot: REPO_ROOT,
        expType: exp.type,
        runDir,
      });

      // Only reached if the review gate RETURNED (approved / no outstanding
      // feedback) rather than throwing. Drop an approval marker so approved
      // output is distinguishable on disk from a file left behind by a run that
      // exhausted its review rounds or failed verification — both otherwise sit
      // at the same runDir/<file_name>.html path. Downstream consumers (and a
      // future "skip already-approved" optimization) can key off this marker.
      const approvalMarker = markerPathForRun(runDir, exp.type);
      fs.mkdirSync(path.dirname(approvalMarker), { recursive: true });
      fs.writeFileSync(approvalMarker, new Date().toISOString(), 'utf8');
      // Experience is approved and complete — drop its resume sidecar so a later
      // forced rebuild can never resume this now-finished session.
      clearSessionSidecar(runDir, exp.type);

      result.built.push(exp.type);
    } catch (err: any) {
      console.error(`✗ Failed build for experience: ${exp.type}: ${err.message}`);
      // Clear any stale approval marker from a prior successful build — this
      // rebuild left the file in an unapproved/failed state, and a lingering
      // marker would falsely advertise it as approved.
      try { fs.rmSync(markerPathForRun(runDir, exp.type), { force: true }); } catch { /* best-effort */ }
      result.failed.push({ exp: exp.type, error: err.message });
    }
  }

  return result;
}

async function runEngineFixtureGate(
  runDir: string,
  representativeExp: ExperiencePlan['experiences'][number],
  stage: StageSpec,
  corrections: CorrectionCapture,
  autoApprove: boolean
): Promise<void> {
  const baseOpts = {
    runDir,
    exp: representativeExp,
    fewShotPairs: RECIPROCALS_FEWSHOT,
    repoRoot: REPO_ROOT,
    mode: 'fixture' as const,
  };
  const authored = await authorLessonHtml(baseOpts);

  await runLessonReviewGate({
    label: `Engine fixture — ${stage.stage_id}`,
    artifactTag: 'engine_fixture',
    htmlPath: authored.htmlPath,
    checkpointOutputPath: path.join(runDir, 'checkpoints', 'engine-fixture-review.html'),
    autoApprove,
    corrections,
    reauthor: reauthorClosure(baseOpts),
    testPath: authored.testPath,
    repoRoot: REPO_ROOT,
    requireTrilingual: false,
  });
}
