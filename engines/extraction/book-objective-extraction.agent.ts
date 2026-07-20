/**
 * Book-Objective Extraction agent — wires
 * generator/harness/tools/book-objective-extraction-instructions.ts's 14-step
 * instruction set to a real Claude call against the attached textbook PDF.
 *
 * This is the new S0 for any run that supplies a textbook PDF: it runs BEFORE
 * normaliseInput() decides stage.topic/learning_outcome, and its
 * interpreted_learning_target IS the topic/learning_outcome from here on —
 * normaliseInput() no longer guesses them from the free-text description or
 * the hardcoded SLICE table once a book is supplied (see orchestrator.ts).
 *
 * Same grounding discipline as curriculum-extraction.agent.ts: every included
 * item must trace to a page/section/example on the attached pages, and a
 * page-ceiling/size failure from loadAndSlicePdf propagates uncaught — a
 * human explicitly asked for book grounding, so a failure to get it must stop
 * the run, not silently fall back to a guessed topic.
 */
import { z } from 'zod';
import { generateStructuredWithDocument } from '../../shared/claude-client.ts';
import { loadAndSlicePdf } from './pdf-source.ts';
import {
  BOOK_OBJECTIVE_EXTRACTION_PROMPT_VERSION,
  buildBookObjectiveExtractionPrompt,
  type BookObjectiveExtraction,
  type BookObjectiveExtractionInput,
} from './book-objective-extraction-instructions.ts';

export { BOOK_OBJECTIVE_EXTRACTION_PROMPT_VERSION };

const citedItem = <T extends z.ZodRawShape>(shape: T) => z.object(shape);

const ResultShape = {
  interpreted_learning_target: citedItem({
    target: z.string(),
    confidence: z.enum(['high', 'medium', 'low']),
    reason_for_interpretation: z.string(),
    alternative_interpretations_rejected: z.array(citedItem({
      interpretation: z.string(),
      reason_rejected: z.string(),
    })),
  }),
  source_scope: citedItem({
    included_sections: z.array(citedItem({ section_or_page: z.string(), why_included: z.string() })),
    excluded_sections: z.array(citedItem({ section_or_page: z.string(), why_excluded: z.string() })),
  }),
  core_knowledge_to_survive: citedItem({
    teacher_designer_version: z.string(),
    child_facing_version: z.string(),
    what_the_child_should_be_able_to_say_or_do: z.array(z.string()),
  }),
  essential_prerequisite_knowledge: z.array(citedItem({
    knowledge: z.string(),
    why_required: z.string(),
    source_evidence: z.string(),
  })),
  essential_concepts: z.array(citedItem({
    concept_name: z.string(),
    role_in_learning_target: z.string(),
    is_absolutely_required: z.boolean(),
    why_required: z.string(),
    what_breaks_if_removed: z.string(),
    source_evidence: z.string(),
    child_facing_translation: z.string(),
  })),
  textbook_examples_to_use: z.array(citedItem({
    example: z.string(),
    why_relevant: z.string(),
    what_it_teaches: z.string(),
    source_evidence: z.string(),
    keep_modify_or_reject: z.enum(['keep', 'modify', 'reject']),
    reason: z.string(),
  })),
  representation_mapping: z.array(citedItem({
    source_representation: z.string(),
    mathematical_or_conceptual_meaning: z.string(),
    should_learning_material_use_it: z.enum(['use', 'simplify', 'replace', 'avoid']),
    reason: z.string(),
    source_evidence: z.string(),
  })),
  learner_actions_required: z.array(citedItem({
    learner_action: z.string(),
    why_it_matters: z.string(),
    source_evidence: z.string(),
  })),
  misconception_risks: z.array(citedItem({
    possible_misconception: z.string(),
    why_this_risk_exists: z.string(),
    how_learning_material_should_address_it: z.string(),
    source_evidence: z.string(),
  })),
  practice_or_assessment_expectations: z.array(citedItem({
    expected_task_type: z.string(),
    what_it_checks: z.string(),
    source_evidence: z.string(),
  })),
  scope_limits: z.array(citedItem({
    limit: z.string(),
    why_it_matters: z.string(),
    source_evidence: z.string(),
  })),
  design_implications: z.array(citedItem({
    design_instruction: z.string(),
    based_on_which_extracted_information: z.string(),
  })),
  do_not_include_in_learning_material: z.array(citedItem({
    content_to_exclude: z.string(),
    reason_for_exclusion: z.string(),
  })),
  quality_check: citedItem({
    was_the_objective_found_in_the_book_rather_than_assumed: z.enum(['yes', 'no']),
    does_output_stay_within_the_derived_target: z.enum(['yes', 'no']),
    does_output_avoid_chapter_summary: z.enum(['yes', 'no']),
    does_each_included_item_affect_design: z.enum(['yes', 'no']),
    missing_information_or_uncertainty: z.array(z.string()),
  }),
  source_citation: z.string(),
};

/**
 * Runs the extraction against a textbook PDF already on disk. Callers pass
 * the same (path, page-range) pair normaliseInput() will use, so the caller
 * is responsible for holding onto the returned pdfContentHash to cross-check
 * against a later curriculum-extraction.agent.ts slice of the same source
 * (see research-brief.agent.ts's own hash cross-check for the pattern).
 */
// In-process memo: normaliseInput() is called twice on the coordinator path
// (once in coordinator/run.ts, again inside runPipeline), and this extraction is
// a multi-minute Claude call over the whole textbook. Both calls share one
// process, so memoizing by (path, range, input) makes the second call instant —
// no double book read, no doubled Bedrock load. Keyed on inputs only; the PDF on
// disk is assumed stable for the life of a single run.
const _extractionMemo = new Map<string, { result: BookObjectiveExtraction; pdfContentHash: string }>();

export async function runBookObjectiveExtraction(
  pdfPath: string,
  pageRange: string | undefined,
  input: BookObjectiveExtractionInput
): Promise<{ result: BookObjectiveExtraction; pdfContentHash: string }> {
  const memoKey = JSON.stringify([pdfPath, pageRange ?? null, input]);
  const memoed = _extractionMemo.get(memoKey);
  if (memoed) return memoed;
  const slice = await loadAndSlicePdf(pdfPath, pageRange);
  const prompt = buildBookObjectiveExtractionPrompt(input);

  const raw = await generateStructuredWithDocument(
    prompt,
    { base64Data: slice.base64Data, title: input.topic_hint, label: 'TEXTBOOK PAGES:' },
    ResultShape,
    {
      toolName: 'submit_book_objective_extraction',
      toolDescription: 'Submit the book-derived learning-target extraction, following the 14-step order.',
      maxTurns: 8,
      label: 'S0-book-objective-extraction',
    }
  );

  const out = {
    result: { ...raw, prompt_version: BOOK_OBJECTIVE_EXTRACTION_PROMPT_VERSION },
    pdfContentHash: slice.contentHash,
  };
  _extractionMemo.set(memoKey, out);
  return out;
}
