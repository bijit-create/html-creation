/**
 * The INPUT contract — the extraction JSON.
 *
 * This is the faithful reading of a source textbook that arrives upstream (the
 * kind of object shared for Fraction Multiplication and Fraction Division). The
 * engine reasons over these fields to DERIVE a learning design; it never invents
 * a progression. Every learning-event boundary must cite one of these fields.
 *
 * Fields are typed loosely (optional, string-ish) on purpose: real extractions
 * carry OCR noise and vary field-by-field. The engine reads what it needs and
 * tolerates the rest.
 */

export interface EssentialConcept {
  concept_name: string;
  role_in_learning_target?: string;
  is_absolutely_required?: boolean;
  why_required?: string;
  /** THE key field: distinct breakage → distinct learning event; identical → merge. */
  what_breaks_if_removed?: string;
  source_evidence?: string;
  child_facing_translation?: string;
}

export interface PrerequisiteKnowledge {
  knowledge: string;
  why_required?: string;
  source_evidence?: string;
}

export interface MisconceptionRisk {
  possible_misconception: string;
  /** THE key field: "expectation from prior/other math" → dedicated confrontation;
   *  mere unfamiliarity → rides inside a build event. */
  why_this_risk_exists?: string;
  how_learning_material_should_address_it?: string;
  source_evidence?: string;
}

export interface RepresentationMapping {
  source_representation: string;
  mathematical_or_conceptual_meaning?: string;
  should_learning_material_use_it?: string; // 'use' | 'simplify' | 'avoid' | ...
  reason?: string;
  source_evidence?: string;
  /** Some extractions carry a breakage here too (e.g. "becomes procedural only"). */
  what_breaks_if_removed?: string;
}

export interface LearnerAction {
  learner_action: string;
  why_it_matters?: string;
  source_evidence?: string;
}

export interface PracticeExpectation {
  expected_task_type: string;
  what_it_checks?: string;
  source_evidence?: string;
}

export interface DesignImplication {
  design_instruction: string;
  based_on_which_extracted_information?: string;
}

export interface TextbookExample {
  example: string;
  why_relevant?: string;
  what_it_teaches?: string;
  source_evidence?: string;
  keep_modify_or_reject?: string;
  reason?: string;
}

export interface ScopeLimit {
  limit: string;
  why_it_matters?: string;
  source_evidence?: string;
}

export interface CoreKnowledge {
  teacher_designer_version?: string;
  child_facing_version?: string;
  what_the_child_should_be_able_to_say_or_do?: string[];
}

export interface InterpretedTarget {
  target: string;
  confidence?: string;
  reason_for_interpretation?: string;
}

/** The full extraction object. Everything is optional except the topic line and
 *  the fields the forcing-questions actually consume — but we keep it permissive. */
export interface Extraction {
  input_topic_line: string;
  interpreted_learning_target?: InterpretedTarget;
  core_knowledge_to_survive?: CoreKnowledge;
  essential_prerequisite_knowledge?: PrerequisiteKnowledge[];
  essential_concepts?: EssentialConcept[];
  textbook_examples_to_use?: TextbookExample[];
  representation_mapping?: RepresentationMapping[];
  learner_actions_required?: LearnerAction[];
  misconception_risks?: MisconceptionRisk[];
  practice_or_assessment_expectations?: PracticeExpectation[];
  design_implications?: DesignImplication[];
  scope_limits?: ScopeLimit[];
  // …other fields (source_scope, do_not_include, quality_check) are carried but unused.
  [key: string]: unknown;
}
