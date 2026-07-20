/**
 * Engine step 3 — Per-concept packing (events → HTMLs) within the 2–5 envelope.
 *
 * Chunking economics (a HARD constraint): one concept = one lesson ≈ 30–40 min =
 * 2–3 HTMLs, at most 4–5. The HTMLs are movements of ONE lesson that OPENS,
 * BUILDS & CHECKS, and LANDS. The count is whatever the grouping produces WITHIN
 * this envelope — it varies by internal flow fit, not wildly.
 *
 * No fixed "one meaning per HTML" rule. The packing argues, per boundary, whether
 * bundling two events overloads a first-timer — resolving the load-judgments the
 * critic escalated. The one enduring structural rule: concept opens, procedure
 * builds, application lands.
 */

import { type GeminiClient, generateJson } from '../../shared/gemini.ts';
import type { LearningEvent, PackBundle, CriticChallenge } from './design-types.ts';

export const PACKING_VERSION = '1.0';

export const MIN_HTMLS = 2;
export const MAX_HTMLS = 5;

interface PackingResult {
  packing: PackBundle[];
}

export async function packEvents(
  client: GeminiClient,
  concept: string,
  events: LearningEvent[],
  escalated: CriticChallenge[]
): Promise<PackBundle[]> {
  const eventsBlock = events
    .map(e => `  ${e.id} [${e.kind}] "${e.learner_target}" (prereqs: ${JSON.stringify(e.prereqs)})`)
    .join('\n');

  const loadNotes = escalated
    .filter(c => c.verdict === 'escalated_load_judgment')
    .map(c => `  - ${c.attack}: ${c.reason}`)
    .join('\n') || '  (none escalated)';

  const prompt = `You group LEARNING EVENTS into the HTMLs of ONE lesson. This is packaging, bounded
by hard economics.

CHUNKING ECONOMICS (hard):
- One concept = one lesson ≈ 30–40 minutes = ${MIN_HTMLS}–3 HTMLs, at MOST ${MAX_HTMLS}.
- The HTMLs are MOVEMENTS of one lesson, not separate lessons.
- The lesson OPENS (concept/meaning leads), BUILDS & CHECKS (procedure + its mistakes), and LANDS
  (interleaved application + assessment). Assign roles accordingly.
- Concept events open; procedure events build; fade/transfer events land.
- Count is an OUTPUT of the grouping, within ${MIN_HTMLS}–${MAX_HTMLS}. Do not target 3.

PACKING RULES:
- Respect prereq order: an event cannot land in an earlier HTML than its prerequisite.
- Bundle two events into one HTML only if a first-time learner can hold both in one sitting
  (low marginal load, or one is a tight branch of the other). Give a one-line load_argument each.
- Resolve the escalated load-judgments below by deciding bundle-or-split, with a load argument.
- A pure-meaning event and a pure-procedure event should generally NOT share one HTML (meaning
  opens, procedure builds) — unless the concept is so light it collapses to 2 HTMLs.

CONCEPT: ${concept}

EVENTS:
${eventsBlock}

ESCALATED LOAD-JUDGMENTS to resolve:
${loadNotes}

OUTPUT JSON only:
{
  "packing": [
    { "html_id": "1", "role": "opens | builds | lands | other",
      "event_ids": ["E1","E2"],
      "load_argument": "<why these share one sitting, one line>" }
  ]
}`;

  const raw = await generateJson<PackingResult>(client, prompt, {
    temperature: 0.2,
    label: 'design-engine:packing',
  });

  validatePacking(raw.packing, events);
  return raw.packing;
}

/** Structural gate: envelope respected, every event packed exactly once, prereq order kept. */
export function validatePacking(packing: PackBundle[], events: LearningEvent[]): void {
  const errors: string[] = [];
  // Bail before any deref below if the model omitted `packing` — otherwise the
  // checks that follow would throw a raw TypeError instead of this clear message.
  if (!Array.isArray(packing) || packing.length === 0) {
    throw new Error('Packing is invalid:\n  • model returned no packing');
  }
  if (packing.length < MIN_HTMLS || packing.length > MAX_HTMLS) {
    errors.push(`packing produced ${packing.length} HTMLs — outside the ${MIN_HTMLS}–${MAX_HTMLS} envelope`);
  }

  // Every event packed exactly once.
  const packed = packing.flatMap(p => p.event_ids);
  const packedSet = new Set(packed);
  if (packed.length !== packedSet.size) {
    const dupes = packed.filter((id, i) => packed.indexOf(id) !== i);
    errors.push(`event(s) packed more than once: ${[...new Set(dupes)].join(', ')}`);
  }
  for (const e of events) {
    if (!packedSet.has(e.id)) errors.push(`event ${e.id} is not in any HTML`);
  }
  for (const id of packedSet) {
    if (!events.some(e => e.id === id)) errors.push(`packing references unknown event ${id}`);
  }

  // Prereq order: an event's HTML index must be >= each prereq's HTML index.
  const htmlIndexOf = new Map<string, number>();
  packing.forEach((p, i) => p.event_ids.forEach(id => htmlIndexOf.set(id, i)));
  for (const e of events) {
    for (const pre of e.prereqs ?? []) {
      const ei = htmlIndexOf.get(e.id);
      const pi = htmlIndexOf.get(pre);
      if (ei != null && pi != null && ei < pi) {
        errors.push(`event ${e.id} is placed before its prerequisite ${pre}`);
      }
    }
  }

  if (errors.length) {
    throw new Error(`Packing is invalid:\n${errors.map(e => `  • ${e}`).join('\n')}`);
  }
}
