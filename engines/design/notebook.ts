/**
 * Engine step 4 — Author the designer-facing notebook from the graph + packing.
 *
 * This is where the hidden graph becomes the plain design notebook (§2B format).
 * The language rules are enforced here (definitions/rules not story; no arc/drama;
 * math carries its condition). The engine-internal graph is carried on `_graph`
 * but never rendered.
 *
 * Also exports renderNotebookMarkdown() — the readable view generated FROM the
 * structured notebook (single source of truth).
 */

import { type GeminiClient, generateJson } from '../../shared/gemini.ts';
import type { Extraction } from './extraction-types.ts';
import type {
  LearningEventGraph, LearningDesignNotebook, NotebookHtml,
} from './design-types.ts';

export const NOTEBOOK_VERSION = '1.0';

const LANGUAGE_RULES = `
LANGUAGE RULES (hard — a designer will reject violations):
- State the CONCEPT as DEFINITIONS and CONDITIONAL RULES, never as story.
  GOOD: "a ÷ b = the number of times b is contained in a"; "divisor < 1 → quotient > dividend".
  BAD (banned): "many small pieces fit inside it so it gets bigger" (story, ambiguous, and wrong).
- NO arc / drama / metaphor language: no "born", "becomes a tool", "closes where it opened",
  "journey", "unlocks". Plain instructional prose only.
- MATH claims MUST carry their condition. A bare "division makes it bigger" is wrong — say
  "dividing by a number less than 1 gives a larger quotient".
- PREREQUISITE is DEMONSTRATED, not re-taught — phrase it as a "you already know this" reminder.
- OBJECTIVE is a checkable statement of what the learner can do, not a narration.
- Collapse textbook "cases" that share one action into ONE method with a variation table.
`;

export async function authorNotebook(
  client: GeminiClient,
  ex: Extraction,
  graph: LearningEventGraph
): Promise<LearningDesignNotebook> {
  const packingBlock = graph.packing
    .map(p => `  HTML ${p.html_id} (${p.role}): events ${p.event_ids.join('+')} — ${p.load_argument}`)
    .join('\n');
  const eventsBlock = graph.events
    .map(e => `  ${e.id} [${e.kind}] "${e.learner_target}"`)
    .join('\n');

  const prereqSrc = (ex.essential_prerequisite_knowledge ?? []).map(p => p.knowledge).join('; ');
  const misconSrc = (ex.misconception_risks ?? [])
    .map(m => `${m.possible_misconception} (from: ${m.why_this_risk_exists ?? '?'})`).join('\n    ');

  const prompt = `You are a mathematics learning designer writing a design notebook for ONE lesson.
The hidden reasoning engine has already decided the learning events and how they group into HTMLs.
Your job is to WRITE the notebook in plain, checkable instructional-design prose.

${LANGUAGE_RULES}

TOPIC: ${ex.input_topic_line}
TARGET: ${ex.interpreted_learning_target?.target ?? ''}

PREREQUISITES (to demonstrate, not teach): ${prereqSrc}

MISCONCEPTIONS from the extraction (each must appear, with its source and which HTML confronts vs assesses it):
    ${misconSrc}

THE EVENTS (already derived — do not add or remove):
${eventsBlock}

THE HTMLs (already grouped — one lesson; keep this exact count and roles):
${packingBlock}

Write the notebook. The concept strand carries the MEANING (definitions + conditional rules) and
its discovery; the procedure strand carries the METHOD (ordered steps) with cases collapsed into a
variation table, and its discovery. Concept opens, procedure builds, application lands.

OUTPUT JSON only:
{
  "concept": "${ex.input_topic_line}",
  "objective": "<checkable statement of what the learner can do>",
  "prerequisite_demonstrated": ["<reminder item>", "..."],
  "content": {
    "concept_strand": {
      "statements": ["<definition or conditional rule>", "..."],
      "discovery": "<what the learner works out vs is told>"
    },
    "procedure_strand": {
      "method": ["<step 1>", "<step 2>", "..."],
      "cases_collapsed": [
        { "case": "<e.g. whole ÷ fraction>", "example": "<e.g. 2 ÷ 2/3 = 2 × 3/2>", "divisor_or_variation": "<what varies>" }
      ],
      "discovery": "<what the learner works out vs is told>"
    }
  },
  "misconceptions": [
    { "misconception": "<...>", "source": "<where it comes from>", "confronted_in": "<html_id>", "assessed_in": "<html_id>" }
  ],
  "htmls": [
    { "html_id": "1", "role": "opens|builds|lands", "title": "<plain title>",
      "does": "<what the learner does/sees>", "builds": "<what is built>",
      "check": "<how you check they got it>", "assessment": "<only on the landing HTML, else omit>" }
  ],
  "why_this_split": "<one plain line tying the movement count to the concept>"
}`;

  const raw = await generateJson<Omit<LearningDesignNotebook, '_graph' | 'engine_version' | 'source_topic_line'>>(
    client, prompt, { temperature: 0.3, label: 'design-engine:notebook' }
  );

  const notebook: LearningDesignNotebook = {
    ...raw,
    source_topic_line: ex.input_topic_line,
    _graph: graph,
    engine_version: NOTEBOOK_VERSION,
  };
  validateNotebook(notebook, graph);
  return notebook;
}

/** Structural + light language gate. */
export function validateNotebook(nb: LearningDesignNotebook, graph: LearningEventGraph): void {
  const errors: string[] = [];
  if (!nb.objective?.trim()) errors.push('objective is empty');

  const statements = nb.content?.concept_strand?.statements;
  if (!statements?.length) errors.push('concept_strand has no statements');
  if (!nb.content?.procedure_strand?.method?.length) errors.push('procedure_strand has no method steps');

  const htmls = nb.htmls;
  if (!htmls?.length) {
    errors.push('no HTMLs');
  } else {
    if (htmls.length !== graph.packing.length) {
      errors.push(`notebook has ${htmls.length} HTMLs but packing has ${graph.packing.length}`);
    }
    // The lesson must open and land (a 30–40 min lesson has a beginning and an end).
    const roles = new Set(htmls.map(h => h.role));
    if (!roles.has('opens')) errors.push('no HTML has role "opens" — the lesson must open on the concept');
    if (!roles.has('lands')) errors.push('no HTML has role "lands" — the lesson must land on application');
  }

  // Light language guard: catch the banned story-phrasings and drama words.
  const conceptText = (statements ?? []).join(' ').toLowerCase();
  const bannedStory = ['pieces fit', 'small pieces', 'makes it bigger', 'makes things bigger', 'makes it smaller'];
  for (const b of bannedStory) {
    if (conceptText.includes(b)) errors.push(`concept_strand uses banned story-phrasing "${b}" — state it as a definition or conditional rule`);
  }
  // Scan only the DESIGNER-FACING prose, NOT the engine-internal _graph trace —
  // a critic/packing note that happens to contain one of these phrases must not
  // fail a notebook whose authored prose is clean.
  const { _graph, engine_version, ...designerFacing } = nb;
  void _graph; void engine_version;
  const allProse = JSON.stringify(designerFacing).toLowerCase();
  const bannedDrama = ['the idea is born', 'becomes a tool', 'closes where it opened', 'the journey'];
  for (const b of bannedDrama) {
    if (allProse.includes(b)) errors.push(`notebook uses banned drama-phrasing "${b}"`);
  }

  if (errors.length) {
    throw new Error(`Design notebook is invalid:\n${errors.map(e => `  • ${e}`).join('\n')}`);
  }
}

// ─── Readable render (generated FROM the structured notebook) ─────────────────

export function renderNotebookMarkdown(nb: LearningDesignNotebook): string {
  const L: string[] = [];
  L.push(`# Learning Design — ${nb.concept}`);
  L.push('');
  L.push(`**Source topic:** ${nb.source_topic_line}`);
  L.push(`**Lesson shape:** one lesson (≈30–40 min) = **${nb.htmls.length} HTMLs** — ${nb.htmls.map(h => h.role).join(', ')}.`);
  L.push('');
  L.push('---');
  L.push('');
  L.push('## Prerequisite (demonstrated, not taught)');
  L.push('');
  for (const p of nb.prerequisite_demonstrated) L.push(`- ${p}`);
  L.push('');
  L.push('## Objective');
  L.push('');
  L.push(nb.objective);
  L.push('');
  L.push('## Content');
  L.push('');
  L.push('### Concept strand — what it means');
  L.push('');
  L.push('Stated as definitions / conditional rules, not story:');
  L.push('');
  for (const s of nb.content.concept_strand.statements) L.push(`- ${s}`);
  L.push('');
  L.push(`**Discovery:** ${nb.content.concept_strand.discovery}`);
  L.push('');
  L.push('### Procedure strand — how you do it');
  L.push('');
  nb.content.procedure_strand.method.forEach((m, i) => L.push(`${i + 1}. ${m}`));
  L.push('');
  if (nb.content.procedure_strand.cases_collapsed.length) {
    L.push('The textbook "cases" are one method with different-looking inputs:');
    L.push('');
    L.push('| Case | Example | What varies |');
    L.push('|---|---|---|');
    for (const c of nb.content.procedure_strand.cases_collapsed) {
      L.push(`| ${c.case} | ${c.example} | ${c.divisor_or_variation} |`);
    }
    L.push('');
  }
  L.push(`**Discovery:** ${nb.content.procedure_strand.discovery}`);
  L.push('');
  L.push('## Misconceptions');
  L.push('');
  L.push('| Misconception | Where it comes from | Confronted in | Assessed in |');
  L.push('|---|---|---|---|');
  for (const m of nb.misconceptions) {
    L.push(`| ${m.misconception} | ${m.source} | HTML-${m.confronted_in} | HTML-${m.assessed_in} |`);
  }
  L.push('');
  L.push('## The HTMLs');
  L.push('');
  for (const h of nb.htmls) {
    L.push(`### HTML-${h.html_id} — ${h.title} (${h.role})`);
    L.push('');
    L.push(`- **Does:** ${h.does}`);
    L.push(`- **Builds:** ${h.builds}`);
    L.push(`- **Check:** ${h.check}`);
    if (h.assessment) L.push(`- **Assessment:** ${h.assessment}`);
    L.push('');
  }
  L.push('## Why this split');
  L.push('');
  L.push(nb.why_this_split);
  L.push('');
  return L.join('\n');
}

export type { NotebookHtml };
