/**
 * CLI for the standalone design engine.
 *
 *   tsx engines/design/cli.ts <extraction.json> [outDir] [--feedback "..."] [--verbose]
 *
 * Writes, into outDir (default: alongside the input):
 *   <name>.learning_design.json   — the structured notebook (source of truth)
 *   <name>.design.md              — the readable render
 *
 * The input is the extraction JSON of the kind shared for Fraction Multiplication
 * and Fraction Division. Requires GEMINI_API_KEY.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { Extraction } from './extraction-types.ts';
import { runDesignEngine } from './engine.ts';
import { renderNotebookMarkdown } from './notebook.ts';

// Load env files so a standalone `tsx` run picks up GEMINI_API_KEY the same way
// the pipeline does. .env.local wins over .env (already-set process env wins over both).
// process.loadEnvFile does not override variables that are already set.
for (const f of ['.env.local', '.env']) {
  try { if (existsSync(f)) process.loadEnvFile(f); } catch { /* ignore malformed/locked env file */ }
}

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  let feedback: string | undefined;
  let verbose = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--feedback') { feedback = argv[++i]; }
    else if (a === '--verbose' || a === '-v') { verbose = true; }
    else positional.push(a);
  }
  return { inputPath: positional[0], outDir: positional[1], feedback, verbose };
}

async function main() {
  const { inputPath, outDir, feedback, verbose } = parseArgs(process.argv.slice(2));
  if (!inputPath) {
    console.error('Usage: tsx engines/design/cli.ts <extraction.json> [outDir] [--feedback "..."] [--verbose]');
    process.exit(1);
  }

  const raw = readFileSync(inputPath, 'utf8');
  let extraction: Extraction;
  try {
    extraction = JSON.parse(raw) as Extraction;
  } catch (e) {
    console.error(`Could not parse ${inputPath} as JSON: ${(e as Error).message}`);
    process.exit(1);
  }
  if (!extraction.input_topic_line) {
    console.error('Extraction is missing input_topic_line — is this the right file?');
    process.exit(1);
  }

  const notebook = await runDesignEngine(extraction, { feedback, verbose });

  const dir = outDir ?? dirname(inputPath);
  const stem = basename(inputPath, extname(inputPath)).replace(/\.extraction$/i, '');
  const jsonPath = join(dir, `${stem}.learning_design.json`);
  const mdPath = join(dir, `${stem}.design.md`);

  writeFileSync(jsonPath, JSON.stringify(notebook, null, 2), 'utf8');
  writeFileSync(mdPath, renderNotebookMarkdown(notebook), 'utf8');

  console.error(`\n✓ ${notebook.htmls.length} HTMLs (${notebook.htmls.map(h => h.role).join(' → ')})`);
  console.error(`  ${jsonPath}`);
  console.error(`  ${mdPath}`);
}

main().catch(err => {
  console.error(`\n✗ design engine failed:\n${(err as Error).message}`);
  process.exit(1);
});
