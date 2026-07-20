/**
 * feedback-distiller.ts
 *
 * Reads every corrections.jsonl across all run folders, sends the aggregated
 * human annotations to Claude, and asks it to distil repeating patterns into
 * numbered standing rules written to manipulatives/global-authoring-rules.md.
 *
 * Run manually between sessions (or after every ~3 runs) — not on every build.
 *
 * Usage:
 *   npx tsx manipulatives/feedback-distiller.ts [--dry-run]
 *
 * --dry-run  prints the distilled rules to stdout instead of writing the file.
 *
 * Output: manipulatives/global-authoring-rules.md
 * This file is picked up by author-lesson-html.ts and injected under a
 * "Standing rules from past feedback" section at the end of every authoring prompt.
 */

import '../engines/build/load-env.ts';
import * as fs from 'node:fs';
import * as path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

const RUNS_BASE = path.resolve(import.meta.dirname, '..', 'runs');
const OUTPUT_PATH = path.resolve(import.meta.dirname, 'global-authoring-rules.md');
const MAX_ANNOTATIONS_PER_FILE = 200; // guard against runaway context

interface CorrectionRecord {
  ts: string;
  stage_id: string;
  experience_type: string;
  beat_id?: string;
  category: string;
  note: string;
}

/** Walk all run folders and collect every human-category correction. */
function collectHumanAnnotations(): CorrectionRecord[] {
  const all: CorrectionRecord[] = [];
  if (!fs.existsSync(RUNS_BASE)) return all;

  for (const runEntry of fs.readdirSync(RUNS_BASE, { withFileTypes: true })) {
    if (!runEntry.isDirectory()) continue;
    const runDir = path.join(RUNS_BASE, runEntry.name);

    // corrections.jsonl can sit directly in the run folder (build-from-design path)
    // or in a stage subfolder (full pipeline path).
    const candidates = [
      path.join(runDir, 'corrections.jsonl'),
      ...fs.readdirSync(runDir, { withFileTypes: true })
        .filter(e => e.isDirectory())
        .map(e => path.join(runDir, e.name, 'corrections.jsonl')),
    ];

    for (const corrPath of candidates) {
      if (!fs.existsSync(corrPath)) continue;
      const lines = fs.readFileSync(corrPath, 'utf8').split('\n').filter(Boolean);
      for (const line of lines.slice(0, MAX_ANNOTATIONS_PER_FILE)) {
        try {
          const rec = JSON.parse(line) as CorrectionRecord;
          // Only human annotations — not schema/auto-critic entries.
          if (rec.category === 'human') all.push(rec);
        } catch { /* skip malformed */ }
      }
    }
  }
  return all;
}

function formatAnnotationsForPrompt(annotations: CorrectionRecord[]): string {
  return annotations.map((a, i) =>
    `[${i + 1}] stage="${a.stage_id}" exp="${a.experience_type}"` +
    (a.beat_id ? ` element="${a.beat_id}"` : '') +
    `\n    "${a.note}"`
  ).join('\n\n');
}

const DISTILLER_PROMPT = (annotationsText: string) => `
You are a curriculum-design quality engineer. Below are every human annotation left during
lesson review sessions across multiple lesson-authoring runs. Your job is to find repeating
patterns and write them as numbered standing rules for the lesson-authoring agent.

ANNOTATIONS (${annotationsText.split('\n\n').length} total):
${annotationsText}

---

Write a markdown file with exactly this structure:

# Standing Rules from Human Feedback
*(auto-generated — edit via feedback-distiller.ts, not by hand)*

## Visual / Layout
1. Rule…
2. Rule…

## Language
1. Rule…
2. Rule…

## Mathematical Accuracy
1. Rule…
2. Rule…

## Interaction Design
1. Rule…
2. Rule…

## Feedback & Correction
1. Rule…
2. Rule…

Rules:
- Every rule must be a concrete, actionable imperative ("Never do X", "Always do Y").
- Derive a rule ONLY if ≥2 separate annotations express the same complaint. Single one-off
  annotations do NOT become rules.
- Quote the evidence: end each rule with a parenthetical citing the annotation numbers that
  support it, e.g. (annotations #3, #7, #12).
- Do NOT include section headings with zero rules — omit the section entirely.
- Do NOT include vague rules like "make it look better". Every rule must be specific enough
  that the authoring agent can check compliance mechanically.

Return ONLY the markdown content, nothing else.
`.trim();

async function distill(dryRun: boolean): Promise<void> {
  const annotations = collectHumanAnnotations();
  if (annotations.length === 0) {
    console.log('No human annotations found across any run folder. Nothing to distil.');
    return;
  }

  console.log(`Found ${annotations.length} human annotations across all runs. Sending to Claude...`);

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set.');

  const client = new Anthropic({ apiKey });
  const annotationsText = formatAnnotationsForPrompt(annotations);

  const response = await client.messages.create({
    model: 'claude-opus-4-8',
    max_tokens: 4096,
    messages: [{ role: 'user', content: DISTILLER_PROMPT(annotationsText) }],
  });

  const content = response.content[0];
  if (!content || content.type !== 'text') throw new Error('Unexpected response shape from Claude.');

  const rules = content.text.trim();

  if (dryRun) {
    console.log('\n── Distilled rules (dry run — not written) ──\n');
    console.log(rules);
    return;
  }

  fs.writeFileSync(OUTPUT_PATH, rules, 'utf8');
  console.log(`\nRules written to: ${OUTPUT_PATH}`);
  console.log(`(${annotations.length} annotations → ${rules.split('\n').filter(l => /^\d+\./.test(l.trim())).length} rules)`);
}

// ── CLI entry ──────────────────────────────────────────────────────────────────
const _isCli = process.argv[1] && (
  import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` ||
  process.argv[1].endsWith('feedback-distiller.ts') ||
  process.argv[1].endsWith('feedback-distiller.js')
);
if (_isCli) {
  const dryRun = process.argv.includes('--dry-run');
  distill(dryRun).catch(err => { console.error(err.message); process.exit(1); });
}
