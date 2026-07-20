/**
 * Book-Objective Extraction — the instruction set for a maker that finds the
 * teaching objective INSIDE the book, instead of accepting a topic line from
 * the human and going hunting for supporting pages.
 *
 * Why this exists / how it differs from curriculum-extraction.agent.ts:
 *   curriculum-extraction.agent.ts assumes StageSpec.topic is already correct
 *   and asks the book to corroborate it (number range, sequence, exercises).
 *   This module runs BEFORE that assumption is allowed to exist. It treats
 *   the book as the source of the objective itself — the human only points
 *   at a book (+ optionally a rough topic line as a steer, never as a given)
 *   and this extraction decides, from what the book actually teaches, what
 *   the smallest teachable target is, what must be pulled in to plan a
 *   learning material for it, and what must be deliberately left out.
 *
 * Direction of travel (this is the part that must not be reordered):
 *   book pages → interpreted objective → scoped source pages → core knowledge
 *   → prerequisites → essential concepts → examples/representations →
 *   misconceptions → practice expectations → scope limits → design
 *   implications → exclusions → self-check.
 *   The objective is DERIVED at step 1, not supplied at step 0. Every later
 *   step is only allowed to touch pages that step 2 already scoped in.
 *
 * Grounding discipline matches curriculum-extraction.agent.ts and
 * curriculum-prompt.ts: every included item carries a page/section/example/
 * exercise/diagram reference, nothing is invented, and what's excluded is
 * stated with a reason — not just silently dropped.
 */

export const BOOK_OBJECTIVE_EXTRACTION_PROMPT_VERSION = '1.0';

// ─── Types ──────────────────────────────────────────────────────────────────

/** What the caller supplies. topic_hint is a STEER for step 1, never a given. */
export interface BookObjectiveExtractionInput {
  /** Rough area of interest, e.g. "fraction operations" or a chapter title.
   *  Optional. The book decides the actual objective — this only narrows
   *  which pages to look at first when the source is a whole book/chapter. */
  topic_hint?: string;
  /** Grade/board context if known — helps pick the smallest teachable slice
   *  when the same book section teaches material spanning grades. */
  grade?: number;
  board?: string;
}

export interface BookObjectiveExtraction {
  /* Step 1 — the objective, DERIVED from the book, not assumed. */
  interpreted_learning_target: {
    target: string;
    confidence: 'high' | 'medium' | 'low';
    reason_for_interpretation: string;   // must cite the heading/section that forced this reading
    alternative_interpretations_rejected: { interpretation: string; reason_rejected: string }[];
  };

  /* Step 2 — which pages/sections are in vs out, now that the target exists. */
  source_scope: {
    included_sections: { section_or_page: string; why_included: string }[];
    excluded_sections: { section_or_page: string; why_excluded: string }[];
  };

  /* Step 3 — what should survive in the learner's head, two registers. */
  core_knowledge_to_survive: {
    teacher_designer_version: string;
    child_facing_version: string;
    what_the_child_should_be_able_to_say_or_do: string[];
  };

  /* Step 4 — only prerequisites the target actually depends on. */
  essential_prerequisite_knowledge: {
    knowledge: string;
    why_required: string;
    source_evidence: string;
  }[];

  /* Step 5 — only concepts without which the target breaks. */
  essential_concepts: {
    concept_name: string;
    role_in_learning_target: string;
    is_absolutely_required: boolean;
    why_required: string;
    what_breaks_if_removed: string;
    source_evidence: string;
    child_facing_translation: string;
  }[];

  /* Step 6 — the book's own examples, judged for reuse. */
  textbook_examples_to_use: {
    example: string;
    why_relevant: string;
    what_it_teaches: string;
    source_evidence: string;
    keep_modify_or_reject: 'keep' | 'modify' | 'reject';
    reason: string;
  }[];

  /* Step 7 — visuals/diagrams/notation and whether to reuse them. */
  representation_mapping: {
    source_representation: string;
    mathematical_or_conceptual_meaning: string;
    should_learning_material_use_it: 'use' | 'simplify' | 'replace' | 'avoid';
    reason: string;
    source_evidence: string;
  }[];

  /* Step 8 — what the learner must physically/mentally DO, not just know. */
  learner_actions_required: {
    learner_action: string;
    why_it_matters: string;
    source_evidence: string;
  }[];

  /* Step 9 — misconceptions tied to THIS book's representation, not generic. */
  misconception_risks: {
    possible_misconception: string;
    why_this_risk_exists: string;
    how_learning_material_should_address_it: string;
    source_evidence: string;
  }[];

  /* Step 10 — what the book itself expects the learner to be tested on. */
  practice_or_assessment_expectations: {
    expected_task_type: string;
    what_it_checks: string;
    source_evidence: string;
  }[];

  /* Step 11 — the honest edges of the book's treatment. */
  scope_limits: {
    limit: string;
    why_it_matters: string;
    source_evidence: string;
  }[];

  /* Step 12 — turn all of the above into instructions a designer can act on. */
  design_implications: {
    design_instruction: string;
    based_on_which_extracted_information: string;
  }[];

  /* Step 13 — explicit no-list, each with a reason, not a silent omission. */
  do_not_include_in_learning_material: {
    content_to_exclude: string;
    reason_for_exclusion: string;
  }[];

  /* Step 14 — self-check before returning. */
  quality_check: {
    was_the_objective_found_in_the_book_rather_than_assumed: 'yes' | 'no';
    does_output_stay_within_the_derived_target: 'yes' | 'no';
    does_output_avoid_chapter_summary: 'yes' | 'no';
    does_each_included_item_affect_design: 'yes' | 'no';
    missing_information_or_uncertainty: string[];
  };

  source_citation: string;   // e.g. "NCERT/State Mathematics VII, chapter 'Fractions and Decimals'"
  prompt_version: string;
}

// ─── Prompt builder ─────────────────────────────────────────────────────────

/**
 * Builds the instruction block for the maker call. Pass the book pages as an
 * attached document (see curriculum-extraction.agent.ts's
 * generateStructuredWithDocument pattern) — this function returns only the
 * text instructions, not the document payload.
 */
export function buildBookObjectiveExtractionPrompt(input: BookObjectiveExtractionInput): string {
  const steer = input.topic_hint
    ? `A human gave this rough area of interest as a STEER ONLY: "${input.topic_hint}".
It tells you roughly where to look in the book. It is NOT the objective. You must still find and
state the actual teachable objective from what the book itself does on those pages — the book can
narrow, redirect, or split this hint into a smaller target than the hint suggests.`
    : `No topic hint was given. Read the attached pages and identify the smallest teachable objective
they are actually organised around — usually signalled by a section heading, a worked-example
cluster, and a matching exercise set.`;

  const gradeBoard = input.grade || input.board
    ? `\nCONTEXT (if relevant to picking the right slice — never overrides what the book itself teaches): ${input.board ?? ''} Grade ${input.grade ?? ''}`
    : '';

  return `You are reading real textbook pages, attached as a document, to plan a learning material.

${steer}${gradeBoard}

DIRECTION OF OPERATION — follow this exact order. Do not skip ahead to later steps before earlier
ones are grounded on the page. Do not decide the objective first and then go looking for support —
the objective must be the OUTPUT of reading the book, not an input you already had.

STEP 1 — FIND THE OBJECTIVE IN THE BOOK.
  Do not start from "what is the topic." Start from "what is this section of the book actually
  organised to teach." Look for the smallest coherent unit: a heading, a definition + worked
  example(s) + a matching exercise set that all point at one teachable target. If the surrounding
  pages could support more than one reading of the objective, list every reasonable interpretation
  and then commit to the smallest one the book actually supports with worked examples and exercises
  — the same discipline as choosing the minimal reading over the broad one. Reject the others with a
  specific reason tied to what's actually on the page (e.g. "division begins under a separate
  heading with its own worked examples — that is a different objective, not this one").

STEP 2 — SCOPE THE SOURCE NOW THAT THE OBJECTIVE EXISTS.
  Only after Step 1 is settled, decide which sections/pages are IN (they directly teach or are
  exercised for this exact objective) and which are OUT (nearby, prerequisite-only, or a different
  objective in the same chapter). Every inclusion and every exclusion needs a reason tied to a page,
  heading, or example — "not asked about" is not a valid reason to include something.

STEP 3 — STATE THE CORE KNOWLEDGE THAT MUST SURVIVE.
  Write it twice: once for a learning-material designer (precise, uses the book's own terms), once
  for the child (plain, one or two short sentences, no jargon). Then list the concrete things a
  learner should be able to say or do once this is taught — each one checkable, not "understands X."

STEP 4 — PULL IN ONLY THE PREREQUISITES THE OBJECTIVE ACTUALLY DEPENDS ON.
  For each: what it is, why the objective specifically needs it, and where in the book that
  dependency is visible (e.g. an example uses a mixed fraction, so mixed-fraction knowledge is
  required). Do not include a prerequisite just because it appears earlier in the same chapter.

STEP 5 — IDENTIFY ESSENTIAL CONCEPTS, ONE AT A TIME, WITH A BREAK TEST.
  For every concept ask: if I removed this, what breaks in the learner's ability to hit the
  objective? If nothing breaks, it is not essential — leave it for step 13 instead. Give a
  child-facing translation for each one you keep.

STEP 6 — JUDGE THE BOOK'S OWN EXAMPLES FOR REUSE.
  For each example the book uses to teach this objective: what it teaches, why it's relevant, and
  whether the learning material should keep it as-is, modify it (say exactly how), or reject it (say
  exactly why — e.g. it actually teaches a different sub-skill).

STEP 7 — MAP EVERY VISUAL/DIAGRAM/NOTATION TO ITS MEANING.
  Figures, shaded regions, arrows, callout boxes, symbol conventions — say what each one is doing
  mathematically, and whether the learning material should use it as-is, simplify it, replace it
  with something clearer, or avoid it. If the book only shows one representation for one sub-case,
  say so plainly instead of inventing coverage for cases the book doesn't visually support.

STEP 8 — NAME THE LEARNER ACTIONS, NOT JUST THE CONTENT.
  What must the learner physically or mentally DO (partition a diagram, find a reciprocal, count
  decimal places, order a list) — each action tied to why it matters and where the book shows it
  expected of the learner (a worked-example step, an exercise instruction).

STEP 9 — DIAGNOSE MISCONCEPTIONS SPECIFIC TO THIS BOOK'S TREATMENT.
  Not generic "students find math hard" — a misconception must be plausible given exactly how THIS
  book represents the idea (e.g. a double-shaded area model risks being read as addition instead of
  overlap). For each: why the risk exists here, and how the learning material should address it.

STEP 10 — EXTRACT WHAT THE BOOK ITSELF USES TO CHECK LEARNING.
  Pull the expected task types straight from the book's own exercise set for this exact objective —
  what each task type is actually checking, with its page/exercise reference.

STEP 11 — STATE THE SCOPE LIMITS HONESTLY.
  Where does the book's own treatment stop (number ranges, place-value depth, whether negatives or
  algebraic forms appear)? A scope limit is a fact about the book, not a stylistic preference.

STEP 12 — TURN THE ABOVE INTO DESIGN INSTRUCTIONS.
  Each instruction must trace back to a specific piece of what you just extracted — never a generic
  pedagogy platitude unconnected to this book's pages.

STEP 13 — LIST WHAT MUST NOT BE INCLUDED, WITH REASONS.
  Anything a reader might expect to see (a related operation, a later chapter section, background
  review) that this specific learning material must NOT teach — and why, in one sentence each.

STEP 14 — SELF-CHECK BEFORE RETURNING.
  Confirm: the objective in Step 1 was found by reading the book, not decided beforehand and then
  backfilled with citations. Confirm the whole output stays inside that derived objective. Confirm
  you did not write a chapter summary. Confirm every included item changes what the learning
  material must teach, show, ask, diagnose, or avoid. List anything you are genuinely unsure about
  instead of guessing past it.

STRICT RULES (apply throughout, not just at the end):
- Never invent a page reference, example, number range, or fact you cannot actually see on the
  attached pages.
- Every included item must connect to a page, section, heading, example, exercise, diagram, or
  table — a claim without that connection is indistinguishable from an invented one.
- Do not expand beyond the objective found in Step 1 just because the chapter covers more ground —
  a broader chapter is not permission for a broader learning material.
- Do not summarise the chapter. If an item does not change what must be taught, shown, asked,
  diagnosed, or avoided for the Step-1 objective, it belongs in Step 13's exclusion list, not
  anywhere else in the output.

Call the structured-result tool exactly once, following the step order above in the fields you
populate.`;
}
