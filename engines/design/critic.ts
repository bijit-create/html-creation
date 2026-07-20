/**
 * Engine step 2 — Adversarial critic.
 *
 * The critic attacks the graph's TRACES, not vibes. It tries to prove an event
 * should be dropped, merged, or split — but every attack must cite the extraction
 * field that supports it, and every resolution rests on a field. Attacks that
 * cannot cite a field are invalid. This is what keeps the split from being generic.
 *
 * The critic returns a possibly-revised event list PLUS a challenge log. A
 * challenge it CANNOT resolve from a field becomes an escalated load-judgment
 * (recorded, resolved by the packing step's load argument — never silently dropped).
 */

import { type GeminiClient, generateJson } from '../../shared/gemini.ts';
import type { Extraction } from './extraction-types.ts';
import type { LearningEvent, CriticChallenge } from './design-types.ts';
import { validateGraph } from './forcing-questions.ts';

export const CRITIC_VERSION = '1.0';

interface CriticResult {
  events: LearningEvent[];       // possibly revised (merged/dropped/split)
  challenge_log: CriticChallenge[];
}

export async function critiqueGraph(
  client: GeminiClient,
  ex: Extraction,
  events: LearningEvent[]
): Promise<CriticResult> {
  const eventsBlock = events
    .map(e => `  ${e.id} [${e.kind}] "${e.learner_target}"  (forced_by ${e.trace.forced_by_field}: "${e.trace.forced_by_value}"; prereqs: ${JSON.stringify(e.prereqs)})`)
    .join('\n');

  const prompt = `You are an ADVERSARIAL critic of a learning-event graph. Your job is to try to
prove the graph is generic or wrong — but ONLY with attacks that cite an extraction field.
"Looks generic" is NOT a valid attack. "E4 cites why_this_risk_exists but that field says X,
so it should merge into E3" IS valid.

RULES:
- Attack each event: should it be DROPPED (no distinct breakage), MERGED (same breakage as
  another), or SPLIT (two distinct breakages hidden in one)?
- A DROP/MERGE attack succeeds only if you can cite the field showing the breakage is identical
  or absent. Then remove/merge the event.
- A misconception event survives if its why_this_risk_exists cites prior/other-math expectation.
  It should be dropped/merged if the reason is mere unfamiliarity.
- If multiple events collapse to one identical learner_action, MERGE them (the four-cases trap).
- If you genuinely CANNOT resolve an attack from a field (it's a load question — "is this a
  separate moment or a low-load branch of the previous one?"), do NOT decide it. Record it with
  verdict "escalated_load_judgment" and LEAVE the events as they are; the packing step resolves it.
- Never invent events. You may only drop, merge, or split existing ones.

TOPIC: ${ex.input_topic_line}

CURRENT EVENTS:
${eventsBlock}

RELEVANT FIELDS you may cite (abbreviated):
${(ex.essential_concepts ?? []).map((c, i) => `  essential_concepts[${i}].what_breaks_if_removed: ${c.what_breaks_if_removed ?? '—'}`).join('\n')}
${(ex.misconception_risks ?? []).map((m, i) => `  misconception_risks[${i}].why_this_risk_exists: ${m.why_this_risk_exists ?? '—'}`).join('\n')}
${(ex.learner_actions_required ?? []).map((a, i) => `  learner_actions_required[${i}]: ${a.learner_action}`).join('\n')}

OUTPUT the FULL event objects, not just ids. Each event MUST keep all four fields exactly as in
the input (id, kind, learner_target, trace{forced_by_field,forced_by_value}, prereqs). If you MERGE
two events, keep one id and combine their learner_target; cite the merged event's field in trace. If
you DROP an event, remove it and fix any prereqs that referenced it. Do NOT emit an event without a
learner_target or trace — that will be rejected.

OUTPUT JSON only:
{
  "events": [
    { "id": "E1", "kind": "construct_meaning",
      "learner_target": "<full text, preserved or merged>",
      "trace": { "forced_by_field": "<field path>", "forced_by_value": "<value>" },
      "prereqs": [] }
  ],
  "challenge_log": [
    { "attack": "<what you tried, e.g. 'drop E4 into E3 practice'>",
      "verdict": "rejected | upheld | escalated_load_judgment",
      "cited_field": "<field path or 'none — load judgment'>",
      "reason": "<why, in one sentence>" }
  ]
}`;

  const raw = await generateJson<CriticResult>(client, prompt, {
    temperature: 0.2,
    label: 'design-engine:critic',
  });

  // Back-fill fields the critic dropped on events it did NOT intend to change.
  // The critic legitimately merges/drops events, but it sometimes echoes an
  // unchanged event with `trace`/`learner_target` missing — those are recoverable
  // from the input by id, so restore them rather than failing the gate on a field
  // the critic never meant to touch. (Merged/new events keep whatever the critic gave.)
  const byId = new Map(events.map(e => [e.id, e]));
  raw.events = (raw.events ?? []).map(e => {
    const src = byId.get(e.id);
    if (!src) return e;
    return {
      ...e,
      learner_target: e.learner_target?.trim() ? e.learner_target : src.learner_target,
      trace: e.trace?.forced_by_field ? e.trace : src.trace,
      kind: e.kind ?? src.kind,
      prereqs: e.prereqs ?? src.prereqs,
    };
  });

  // The revised events must still be a valid graph.
  validateGraph({ concept: ex.input_topic_line, events: raw.events });
  if (!raw.challenge_log?.length) {
    // A critic that raised nothing is suspicious but not fatal — record a note.
    raw.challenge_log = [{
      attack: 'no attack survived / none raised',
      verdict: 'rejected',
      cited_field: 'none',
      reason: 'critic produced no challenges',
    }];
  }
  return raw;
}
