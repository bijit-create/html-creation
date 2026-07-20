/**
 * extract-manipulative.ts
 *
 * Extracts the approved engine from a run's checkpoints/engine-fixture.html and
 * registers it in the manipulative library (manipulatives/).
 *
 * Usage:
 *   npx tsx manipulatives/extract-manipulative.ts --run <path-to-run-folder>
 *
 * What it does:
 *   1. Reads checkpoints/engine-fixture.html and checkpoints/.engine-fixture-approved
 *      (aborts if the fixture was never approved).
 *   2. Extracts the <script> block(s) — the inline JS engine.
 *   3. Reads manipulative_design_brief.json for description + experience_types.
 *   4. Reads run_meta.json for stage_id + source_run.
 *   5. Writes manipulatives/<topic-slug>/engine.js, meta.json, preview.html.
 *   6. Regenerates manipulatives/index.json.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

const LIBRARY_DIR = path.resolve(import.meta.dirname);

export interface ManipulativeMeta {
  id: string;
  topic: string;
  stage_id: string;
  source_run: string;
  approved_at: string;
  description: string;
  interaction_types: string[];
  experience_types: string[];
  scaffold_variants: Record<string, string>;
  keywords: string[];
  class_name: string | null;
  entry_function: string | null;
  engine_path: string;    // relative to LIBRARY_DIR
  preview_path: string;   // relative to LIBRARY_DIR
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Extract the inline <script> block(s) from HTML — everything between the first
 *  <script> tag that is not a module-import stub and the matching </script>. */
function extractScriptBlock(html: string): string {
  const scripts: string[] = [];
  const re = /<script(?:[^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const content = m[1]!.trim();
    if (content.length > 200) scripts.push(content); // skip tiny stubs
  }
  return scripts.join('\n\n/* --- next script block --- */\n\n');
}

/** Best-effort: find a class name or init function exported/defined in the JS. */
function detectEntryPoints(js: string): { class_name: string | null; entry_function: string | null } {
  const classMatch = js.match(/class\s+([A-Z][A-Za-z0-9_]+)/);
  const fnMatch = js.match(/function\s+(init[A-Za-z0-9_]+|create[A-Za-z0-9_]+|mount[A-Za-z0-9_]+)/);
  return {
    class_name: classMatch ? classMatch[1]! : null,
    entry_function: fnMatch ? fnMatch[1]! : null,
  };
}

/** Keywords: deduplicated union of the stage_id words + known math terms found in the JS. */
function buildKeywords(stageId: string, js: string): string[] {
  const mathTerms = [
    'place value', 'face value', 'expanded form', 'standard form',
    'fraction', 'reciprocal', 'decimal', 'integer', 'number line',
    'addition', 'subtraction', 'multiplication', 'division',
    'factor', 'multiple', 'prime', 'composite',
  ];
  const kws = new Set<string>();
  stageId.split(/[-_\s]+/).filter(w => w.length > 3).forEach(w => kws.add(w.toLowerCase()));
  for (const term of mathTerms) {
    if (js.toLowerCase().includes(term) || stageId.toLowerCase().includes(term.split(' ')[0]!)) {
      kws.add(term);
    }
  }
  return Array.from(kws);
}

export async function extractManipulative(runDir: string, force = false): Promise<string> {
  const resolvedRun = path.resolve(runDir);

  // 1. Check the fixture was approved.
  const fixtureHtmlPath = path.join(resolvedRun, 'checkpoints', 'engine-fixture.html');
  const approvedMarker = path.join(resolvedRun, 'checkpoints', '.engine-fixture-approved');
  if (!fs.existsSync(fixtureHtmlPath)) {
    throw new Error(`No engine-fixture.html in ${fixtureHtmlPath} — run the build first.`);
  }
  if (!fs.existsSync(approvedMarker)) {
    throw new Error(`engine-fixture has not been approved yet (no .engine-fixture-approved marker).`);
  }
  const approvedAt = fs.readFileSync(approvedMarker, 'utf8').trim();

  // 2. Read run_meta.json for stage_id / source_run.
  let stageId = path.basename(resolvedRun);
  let sourceRun = path.basename(resolvedRun);
  const runMetaPath = path.join(resolvedRun, 'run_meta.json');
  if (fs.existsSync(runMetaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(runMetaPath, 'utf8'));
      stageId = meta?.stage?.stage_id ?? stageId;
      sourceRun = meta?.stage?.run_id ?? path.basename(path.dirname(resolvedRun));
    } catch { /* fall through */ }
  }

  // 3. Read manipulative_design_brief.json for description + experience types + scaffold variants.
  let description = `Manipulative for ${stageId}`;
  let experienceTypes: string[] = [];
  let scaffoldVariants: Record<string, string> = {};
  const briefPath = path.join(resolvedRun, 'manipulative_design_brief.json');
  if (fs.existsSync(briefPath)) {
    try {
      const brief = JSON.parse(fs.readFileSync(briefPath, 'utf8'));
      description = brief?.description ?? description;
      if (Array.isArray(brief?.per_experience_interaction_mode)) {
        experienceTypes = brief.per_experience_interaction_mode.map((e: any) => String(e.experience_type));
        scaffoldVariants = Object.fromEntries(
          brief.per_experience_interaction_mode.map((e: any) => [e.experience_type, String(e.mode).slice(0, 120)])
        );
      }
    } catch { /* fall through */ }
  }

  // 4. Extract the JS engine from the fixture HTML.
  const fixtureHtml = fs.readFileSync(fixtureHtmlPath, 'utf8');
  const engineJs = extractScriptBlock(fixtureHtml);
  if (!engineJs.trim()) {
    throw new Error(`Could not extract any <script> block from ${fixtureHtmlPath}.`);
  }

  // 5. Detect interaction types from the JS.
  const interactionTypes: string[] = [];
  if (/drag|dragstart|ondrag/.test(engineJs)) interactionTypes.push('drag');
  if (/pointerdown|onclick|click/.test(engineJs)) interactionTypes.push('tap');
  if (/input|keydown|keypress/.test(engineJs)) interactionTypes.push('type');
  if (interactionTypes.length === 0) interactionTypes.push('tap');

  // 6. Detect class/entry function.
  const { class_name, entry_function } = detectEntryPoints(engineJs);

  // 7. Build keywords.
  const keywords = buildKeywords(stageId, engineJs);

  // 8. Determine output folder.
  const slug = slugify(stageId);
  const outDir = path.join(LIBRARY_DIR, slug);
  if (fs.existsSync(outDir) && !force) {
    throw new Error(
      `Manipulative "${slug}" already exists at ${outDir}. Use --force to overwrite.`
    );
  }
  fs.mkdirSync(outDir, { recursive: true });

  // 9. Write files.
  const engineRelPath = path.join(slug, 'engine.js');
  const previewRelPath = path.join(slug, 'preview.html');

  fs.writeFileSync(path.join(LIBRARY_DIR, engineRelPath), engineJs, 'utf8');
  fs.copyFileSync(fixtureHtmlPath, path.join(LIBRARY_DIR, previewRelPath));

  const meta: ManipulativeMeta = {
    id: slug,
    topic: stageId.replace(/-/g, ' '),
    stage_id: stageId,
    source_run: sourceRun,
    approved_at: approvedAt,
    description,
    interaction_types: interactionTypes,
    experience_types: experienceTypes,
    scaffold_variants: scaffoldVariants,
    keywords,
    class_name,
    entry_function,
    engine_path: engineRelPath,
    preview_path: previewRelPath,
  };
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');

  // 10. Regenerate the library index.
  rebuildIndex();

  return outDir;
}

export function rebuildIndex(): void {
  const entries: ManipulativeMeta[] = [];
  for (const entry of fs.readdirSync(LIBRARY_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(LIBRARY_DIR, entry.name, 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      entries.push(JSON.parse(fs.readFileSync(metaPath, 'utf8')));
    } catch { /* skip malformed */ }
  }
  fs.writeFileSync(
    path.join(LIBRARY_DIR, 'index.json'),
    JSON.stringify(entries, null, 2),
    'utf8'
  );
}

/** Look up manipulatives that match a given topic/stage by keyword overlap. */
export function findManipulatives(topicHint: string): ManipulativeMeta[] {
  const indexPath = path.join(LIBRARY_DIR, 'index.json');
  if (!fs.existsSync(indexPath)) return [];
  let all: ManipulativeMeta[] = [];
  try { all = JSON.parse(fs.readFileSync(indexPath, 'utf8')); } catch { return []; }

  const hint = topicHint.toLowerCase();
  return all.filter(m =>
    m.keywords.some(kw => hint.includes(kw) || kw.includes(hint.split(/\s+/)[0]!)) ||
    hint.includes(m.stage_id.toLowerCase().split('-')[0]!)
  );
}

// ── CLI entry ──────────────────────────────────────────────────────────────────
const _isCli = process.argv[1] && (
  import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` ||
  process.argv[1].endsWith('extract-manipulative.ts') ||
  process.argv[1].endsWith('extract-manipulative.js')
);
if (_isCli) {
  const args = process.argv.slice(2);
  const runIdx = args.indexOf('--run');
  const force = args.includes('--force');
  if (runIdx === -1 || !args[runIdx + 1]) {
    console.error('Usage: npx tsx manipulatives/extract-manipulative.ts --run <path> [--force]');
    process.exit(1);
  }
  const runDir = args[runIdx + 1]!;
  extractManipulative(runDir, force)
    .then(outDir => console.log(`Extracted to: ${outDir}`))
    .catch(err => { console.error(err.message); process.exit(1); });
}
