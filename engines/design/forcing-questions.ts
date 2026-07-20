/**
 * Engine step 1 — Forcing questions → learning-event graph.
 *
 * The plan doc §2A: each question has a decision rule tied to a NAMED extraction
 * field, not to interpretation. A different concept has different field contents,
 * so it cannot land on the same shape — anti-uniformity is structural.
 *
 * We do NOT ask the model "how many HTMLs" or "split this concept." We ask it to
 * answer the forcing questions by reading fields, and return the events + their
 * traces + prereq edges. The model's job is field-reading, not packaging.
 */

import { type GeminiClient, generateJson } from '../../shared/gemini.ts';
import type { Extraction } from './extraction-types.ts';
import type { LearningEvent } from './design-types.ts';

export const FORCING_VERSION = '1.0';

/** A compact, field-labelled view of the extraction so the model can cite fields. */
function fieldDigest(ex: Extraction): string {
  const line = (label: string, v?: string) => (v ? `    ${label}: ${v}` : '');
  const concepts = (ex.essential_concepts ?? [])
    .map((c, i) => [
      `  essential_concepts[${i}].concept_name: ${c.concept_name}`,
      line('role_in_learning_target', c.role_in_learning_target),
      line('what_breaks_if_removed', c.what_breaks_if_removed),
    ].filter(Boolean).join('\n'))
    .join('\n');

  const prereqs = (ex.essential_prerequisite_knowledge ?? [])
    .map((p, i) => `  essential_prerequisite_knowledge[${i}]: ${p.knowledge}${p.why_required ? ` — ${p.why_required}` : ''}`)
    .join('\n');

  const misc = (ex.misconception_risks ?? [])
    .map((m, i) => [
      `  misconception_risks[${i}].possible_misconception: ${m.possible_misconception}`,
      line('why_this_risk_exists', m.why_this_risk_exists),
    ].filter(Boolean).join('\n'))
    .join('\n');

  const reps = (ex.representation_mapping ?? [])
    .map((r, i) => [
      `  representation_mapping[${i}].source_representation: ${r.source_representation}`,
      line('should_learning_material_use_it', r.should_learning_material_use_it),
      line('what_breaks_if_removed', r.what_breaks_if_removed),
      line('meaning', r.mathematical_or_conceptual_meaning),
    ].filter(Boolean).join('\n'))
    .join('\n');

  const actions = (ex.learner_actions_required ?? [])
    .map((a, i) => `  learner_actions_required[${i}]: ${a.learner_action}`)
    .join('\n');

  const practice = (ex.practice_or_assessment_expectations ?? [])
    .map((p, i) => `  practice_or_assessment_expectations[${i}]: ${p.expected_task_type}`)
    .join('\n');

  const impls = (ex.design_implications ?? [])
    .map((d, i) => `  design_implications[${i}]: ${d.design_instruction}`)
    .join('\n');

  return [
    `TOPIC: ${ex.input_topic_line}`,
    ex.interpreted_learning_target?.target ? `TARGET: ${ex.interpreted_learning_target.target}` : '',
    '\nESSENTIAL_CONCEPTS:', concepts,
    '\nESSENTIAL_PREREQUISITE_KNOWLEDGE:', prereqs,
    '\nMISCONCEPTION_RISKS:', misc,
    '\nREPRESENTATION_MAPPING:', reps,
    '\nLEARNER_ACTIONS_REQUIRED:', actions,
    '\nPRACTICE_OR_ASSESSMENT_EXPECTATIONS:', practice,
    '\nDESIGN_IMPLICATIONS:', impls,
  ].filter(Boolean).join('\n');
}

const FORCING_RULES = `
FORCING QUESTIONS — answer each ONLY from the named fields. Each has a decision rule
that is NOT a judgment call. Cite the exact field for every event you emit.

1. HOW MANY DISTINCT MEANINGS?  Read essential_concepts[].what_breaks_if_removed.
   RULE: each DISTINCT breakage = one construct_meaning event. IDENTICAL/near-identical
   breakages MERGE into one event. Do NOT emit one event per concept_name — several
   concept entries whose removal breaks the SAME thing are ONE event.
   (Example of the trap: three procedure sub-rules — "keep first", "change ÷ to ×",
   "invert only the divisor" — all break the same "which number do I flip?" failure.
   They are ONE procedural event, not three.)

2. WHAT IS THE FORCED ORDER?  Read role_in_learning_target + essential_prerequisite_knowledge.
   RULE: an event whose prerequisite is ANOTHER event in this set comes after it.
   Meaning generally precedes procedure (a procedure without its meaning is a rote trick).

3. WHICH MISCONCEPTIONS FIGHT PRIOR KNOWLEDGE?  Read misconception_risks[].why_this_risk_exists.
   RULE: if the reason mentions expectation from PRIOR or OTHER math (e.g. "from whole-number
   multiplication", "every division they've done made things smaller") → it needs its OWN
   confront_misconception event. If it is mere UNFAMILIARITY or procedural slip → it rides
   INSIDE a build event, not its own event. A confrontation event may BE a meaning event
   (the meaning IS the thing that corrects the belief).

4. WHICH REPRESENTATIONS MUST BE MAPPED?  Read representation_mapping[].what_breaks_if_removed
   / should_learning_material_use_it.  RULE: if a breakage says the rule "becomes procedural
   only" (or the mapping is the bridge from meaning to method) → the visual↔symbolic mapping
   is the HINGE inside the relevant build event, not usually its own separate event.

5. WHERE DOES FLUENCY/TRANSFER LIVE?  Read practice_or_assessment_expectations + learner_actions_required.
   RULE: if multiple "cases" run the IDENTICAL learner action (check learner_actions_required),
   they are ONE fade_practice event with a VARIATION SET — never one event per case. Ignore any
   design_implication that says "separate lanes/files per case": that is packaging language,
   overruled by the identical-action test.

CRITICAL: The number of events is an OUTPUT of these rules. Do not target a count.

MANDATORY COLLAPSE PASS — before you output, you MUST reduce the events. Most extractions list
6–10 concept entries but yield only 3–6 learning events. Apply these collapses explicitly:

  A. PROCEDURE SUB-RULES ARE ONE EVENT. Concept entries like "keep the first number",
     "change ÷ to ×", "invert only the divisor", "which number to flip" all break the SAME
     failure ("applying the reciprocal to the wrong number"). Emit ONE procedure event, not one
     per sub-rule.
  B. CONVENTIONS AND CAUTIONS ARE NOT EVENTS. "Simplify to lowest form" and "divisor cannot be
     zero" are conventions/guards that RIDE INSIDE the procedure or practice event — never their
     own construct_meaning event.
  C. A CONVERSION STEP IS NOT ITS OWN MEANING. "Convert mixed → improper before dividing" is a
     BRANCH of the procedure event (a conditional step), not a separate meaning — fold it into
     the procedure event unless its breakage is genuinely distinct from the procedure's.
  D. "CHANGE ÷ TO ×" IS PART OF THE PROCEDURE, not a standalone meaning.

After collapsing, you should typically have: 1 conceptual-meaning event (often doubling as the
misconception confrontation), 1 procedure event (absorbing sub-rules/conversions/conventions),
and 1 faded-practice/transfer event. More only if the extraction genuinely forces distinct
meanings with distinct breakages.
`;

interface ForcingResult {
  concept: string;
  events: LearningEvent[];
}

export async function deriveEventGraph(
  client: GeminiClient,
  ex: Extraction
): Promise<ForcingResult> {
  const prompt = `You are the hidden reasoning engine of a learning-design planner. You read a
textbook EXTRACTION and derive the sequence of irreducible LEARNING EVENTS it demands. You do
NOT decide how many HTML files to make — that is a later step. You only answer the forcing
questions below by reading NAMED fields, and emit events with a cited trace for each.

${FORCING_RULES}

EXTRACTION (field-labelled):
${fieldDigest(ex)}

OUTPUT JSON only, no preamble:
{
  "concept": "${ex.input_topic_line}",
  "events": [
    {
      "id": "E1",
      "kind": "construct_meaning | map_representation | confront_misconception | fade_practice | transfer",
      "learner_target": "<what becomes true in the learner's head — plain, checkable>",
      "trace": {
        "forced_by_field": "<exact field path, e.g. essential_concepts[3].what_breaks_if_removed>",
        "forced_by_value": "<the actual field content that forced this event>"
      },
      "prereqs": ["<ids of events that must precede this>"]
    }
  ]
}`;

  const raw = await generateJson<ForcingResult>(client, prompt, {
    temperature: 0.2,
    label: 'design-engine:forcing',
  });

  validateGraph(raw);
  return raw;
}

/** Structural gate: every event cites a field, ids are unique, prereqs resolve, no cycles. */
export function validateGraph(r: ForcingResult): void {
  const errors: string[] = [];
  // Bail before any deref below if the model omitted `events` entirely — otherwise
  // the checks that follow would throw a raw TypeError instead of this clear message.
  if (!r.events?.length) {
    throw new Error('Learning-event graph is invalid:\n  • no events derived');
  }
  const ids = new Set<string>();
  for (const e of r.events ?? []) {
    if (ids.has(e.id)) errors.push(`duplicate event id ${e.id}`);
    ids.add(e.id);
    if (!e.trace?.forced_by_field) errors.push(`event ${e.id} has no cited field — every boundary must cite one`);
    if (!e.learner_target?.trim()) errors.push(`event ${e.id} has no learner_target`);
  }
  for (const e of r.events ?? []) {
    for (const p of e.prereqs ?? []) {
      if (!ids.has(p)) errors.push(`event ${e.id} depends on unknown event ${p}`);
    }
  }
  // cycle check (Kahn)
  const indeg = new Map<string, number>();
  for (const e of r.events ?? []) indeg.set(e.id, 0);
  for (const e of r.events ?? []) for (const p of e.prereqs ?? []) indeg.set(e.id, (indeg.get(e.id) ?? 0) + 1);
  const queue = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  let seen = 0;
  const byId = new Map(r.events.map(e => [e.id, e]));
  while (queue.length) {
    const id = queue.shift()!;
    seen++;
    for (const e of r.events) {
      if (e.prereqs?.includes(id)) {
        indeg.set(e.id, (indeg.get(e.id) ?? 1) - 1);
        if (indeg.get(e.id) === 0) queue.push(e.id);
      }
    }
    void byId;
  }
  if (seen !== r.events.length) errors.push('prerequisite graph has a cycle');

  if (errors.length) {
    throw new Error(`Learning-event graph is invalid:\n${errors.map(e => `  • ${e}`).join('\n')}`);
  }
}
