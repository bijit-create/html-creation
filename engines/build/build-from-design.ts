/**
 * build-from-design.ts — entry-point CLI for the policy-governed HTML
 * authoring pipeline.
 *
 * Takes a design-engine run folder (containing design.learning_design.json
 * and input.extraction.json) and runs the full automated pipeline:
 *
 *   Step 1  generateRunArtifacts()  — synthesise the 6 required run-folder
 *                                     artifacts + glossary.json from the two
 *                                     design-engine files.
 *   Step 2  (included in step 1)   — build controlled glossary.
 *   Step 3  authorLessonHtml()     — Claude Opus agent hand-authors each HTML
 *                                     with the policy injection injected into
 *                                     its prompt (author-lesson-html.ts).
 *   Step 4  verifyLessonFile()     — deterministic policy checks run after
 *                                     each authoring attempt (lesson-verify.ts).
 *   Step 5  runLessonReviewGate()  — human element-picker review, up to 5
 *                                     rounds (lesson-review-loop.ts).
 *
 * Usage:
 *   npm run build:from-design -- \
 *       --run <design-engine-run-folder>  \
 *       [--only context_model_work,completion_practice]  \
 *       [--yes]   (auto-approve all human checkpoints)   \
 *       [--force] (regenerate artifacts even if present)
 *
 * Full rationale: techniques/20-policy-governed-authoring.md
 */

import './load-env.ts';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { generateRunArtifacts } from './generate-run-artifacts.ts';
import { buildExperiencesFromDisk } from './build-experiences.ts';

// ─── Parse CLI arguments ──────────────────────────────────────────────────────

const args = process.argv.slice(2);

function flagValue(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function hasFlag(flag: string): boolean {
  return args.includes(flag);
}

const rawRunDir = flagValue('--run') ?? flagValue('-r');
const onlyRaw   = flagValue('--only');
const autoYes   = hasFlag('--yes') || hasFlag('-y');
const force     = hasFlag('--force') || hasFlag('-f');

if (!rawRunDir) {
  console.error('\n✗ Missing required parameter --run <path-to-design-engine-run-folder>');
  console.error(
    '  Usage: npm run build:from-design -- ' +
    '--run <path> [--only <type,...>] [--yes] [--force]\n'
  );
  process.exit(1);
}

const runDir = path.resolve(rawRunDir.trim().replace(/^["']|["']$/g, ''));

if (!fs.existsSync(runDir) || !fs.statSync(runDir).isDirectory()) {
  console.error(`\n✗ Run directory does not exist or is not a directory: ${runDir}\n`);
  process.exit(1);
}

// The design engine names the notebook after the topic (<stem>.learning_design.json),
// so accept any such file — not only the legacy fixed name. `learning_design.json`
// (no stem) is the harness artifact this pipeline itself writes, so it's excluded.
const notebookFiles = fs
  .readdirSync(runDir)
  .filter(f => f.endsWith('.learning_design.json') && f !== 'learning_design.json');
if (notebookFiles.length === 0) {
  console.error(
    `\n✗ No *.learning_design.json found in ${runDir}.\n` +
    `  This command takes a design-engine output folder, not a harness run folder.\n` +
    `  Run "npm run design" first to produce the design notebook.\n`
  );
  process.exit(1);
}
if (!fs.existsSync(path.join(runDir, 'input.extraction.json'))) {
  console.error(
    `\n✗ Missing input.extraction.json in ${runDir}.\n` +
    `  This command takes a design-engine output folder, not a harness run folder.\n`
  );
  process.exit(1);
}

// Claude auth is any of: Bedrock, a direct ANTHROPIC_API_KEY, or the operator's
// Claude subscription (CLAUDE_CODE_OAUTH_TOKEN / interactive `claude` login,
// which we can't detect here). Only warn when nothing is configured; let the
// SDK surface a real auth error rather than hard-blocking a subscription run.
if (!process.env.ANTHROPIC_API_KEY && !process.env.CLAUDE_CODE_USE_BEDROCK && !process.env.CLAUDE_CODE_OAUTH_TOKEN) {
  console.warn('  [auth] No ANTHROPIC_API_KEY / Bedrock / CLAUDE_CODE_OAUTH_TOKEN — assuming a logged-in Claude subscription.');
}

const only = onlyRaw
  ? onlyRaw.split(',').map(s => s.trim()).filter(Boolean)
  : undefined;

// ─── Run the pipeline ─────────────────────────────────────────────────────────

console.log(`\n╔════════════════════════════════════════════════════════════╗`);
console.log(`║       Policy-Governed HTML Authoring Pipeline              ║`);
console.log(`╚════════════════════════════════════════════════════════════╝`);
console.log(`\n  Run folder: ${runDir}`);
if (only) console.log(`  Experiences: ${only.join(', ')}`);
if (autoYes) console.log(`  Auto-approve: yes`);
if (force)   console.log(`  Force-regenerate artifacts: yes`);
console.log('');

async function run(): Promise<void> {
  // ── Step 1+2: Generate run-folder artifacts + glossary ──────────────────
  console.log('► Step 1: Generating run-folder artifacts from design + extraction...');
  const genResult = await generateRunArtifacts(runDir, force);
  console.log(genResult.summary);
  if (genResult.written.length > 0) {
    console.log(`  Wrote: ${genResult.written.map(p => path.basename(p)).join(', ')}`);
  } else {
    console.log('  (All artifacts already present — use --force to regenerate.)');
  }
  console.log('');

  // ── Step 3–5: Author, verify, and review each experience ────────────────
  console.log('► Step 2: Authoring HTML experiences (policy-governed)...\n');
  const buildResult = await buildExperiencesFromDisk(runDir, only, autoYes);

  // ── Summary ──────────────────────────────────────────────────────────────
  console.log('\n╔════════════════════════════════════════════════════════════╗');
  console.log('║                 Pipeline Execution Summary                 ║');
  console.log('╚════════════════════════════════════════════════════════════╝\n');

  for (const exp of buildResult.built) {
    console.log(`  ${exp.padEnd(30)} ✓ built`);
  }
  for (const exp of buildResult.skippedApproved) {
    console.log(`  ${exp.padEnd(30)} ↩ already approved (resumed past)`);
  }
  for (const exp of buildResult.skipped) {
    console.log(`  ${exp.padEnd(30)} – skipped`);
  }
  for (const entry of buildResult.failed) {
    console.error(`  ${entry.exp.padEnd(30)} ✗ failed: ${entry.error}`);
  }

  // A resume that finds every experience already approved produces zero *new*
  // builds but is still a success — the lesson is complete on disk. So count
  // built + skippedApproved as "progress made", not built alone.
  const progressed = buildResult.built.length + buildResult.skippedApproved.length;
  const allOk = buildResult.failed.length === 0 && progressed > 0;

  // Nothing was built, resumed, OR failed — every experience was merely filtered
  // out. That means --only matched no experience type (usually a typo), NOT a
  // build failure, so don't mislead the operator with "All builds failed".
  const nothingSelected =
    buildResult.built.length === 0 && buildResult.skippedApproved.length === 0 &&
    buildResult.failed.length === 0 && buildResult.skipped.length > 0;

  if (allOk) {
    console.log('\n✓ Pipeline complete.\n');
    process.exit(0);
  } else if (nothingSelected) {
    console.error(
      `\n✗ --only "${only?.join(', ')}" matched no experience in this run.\n` +
      `  Valid experience types here: ${buildResult.skipped.join(', ')}\n`
    );
    process.exit(1);
  } else if (buildResult.built.length > 0) {
    console.warn('\n⚠ Pipeline complete with failures (some experiences built, some failed).\n');
    process.exit(1);
  } else {
    console.error('\n✗ All experience builds failed.\n');
    process.exit(1);
  }
}

run().catch(err => {
  console.error('\n✗ Pipeline crashed:', (err as Error).message);
  if (process.env.DEBUG) console.error(err);
  process.exit(1);
});
