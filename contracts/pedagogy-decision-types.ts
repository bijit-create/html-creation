import { z } from 'zod';

export const PEDAGOGY_DECISION_SCHEMA_VERSION = '2026-07-20.1' as const;

export const ConceptArgumentSchema = z.object({
  concept_statement: z.string().min(8),
  ontology_path: z.array(z.object({
    id: z.string().min(1),
    idea: z.string().min(3),
    why_it_precedes: z.string().min(8),
    evidence_ids: z.array(z.string().min(1)).min(1),
  })).min(2),
  decisive_structure: z.string().min(8),
  learner_starting_point: z.string().min(8),
  target_misconception_ids: z.array(z.string().min(1)).default([]),
});

export const DesignResearchBriefSchema = z.object({
  candidate_representations: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(2),
    source: z.enum(['book', 'research', 'approved_local_library', 'operator']),
    embodies: z.string().min(8),
    breaks_down_when: z.string().min(8),
    evidence_ids: z.array(z.string().min(1)).min(1),
  })).min(1),
  context_candidates: z.array(z.object({
    id: z.string().min(1),
    context: z.string().min(4),
    why_math_is_necessary: z.string().min(8),
    authenticity_risk: z.string().min(4),
  })).default([]),
});

export const ApproachDecisionSchema = z.object({
  schema_version: z.literal(PEDAGOGY_DECISION_SCHEMA_VERSION),
  medium_constants_version: z.string().min(1),
  topic: z.string().min(3),
  concept_argument: ConceptArgumentSchema,
  design_research_brief: DesignResearchBriefSchema,
  approaches_considered: z.array(z.object({
    name: z.string().min(3),
    verdict: z.enum(['adopt', 'adapt', 'reject']),
    role: z.string().min(8),
    concept_structure_fit: z.string().min(8),
    medium_fit: z.string().min(8),
    novice_fit: z.string().min(8),
    visibility_yield: z.string().min(8),
    evidence_ids: z.array(z.string().min(1)).min(1),
  })).min(3),
  adopted_mix: z.array(z.object({
    approach_name: z.string().min(3),
    role_in_lesson: z.string().min(8),
  })).min(1),
  must_become_visible: z.array(z.object({
    id: z.string().min(1),
    structure: z.string().min(8),
    why_notation_hides_it: z.string().min(8),
  })).min(1),
  manipulative_requirements: z.array(z.object({
    id: z.string().min(1),
    requirement: z.string().min(8),
    treatment_plan: z.array(z.string().min(4)).min(2),
    evidence_ids: z.array(z.string().min(1)).min(1),
  })).min(1),
  experience_requirements: z.array(z.object({
    id: z.string().min(1),
    requirement: z.string().min(8),
    load_budget: z.object({
      max_new_elements: z.number().int().min(0).max(4),
      max_simultaneous_demands: z.number().int().min(1).max(4),
    }),
    evidence_ids: z.array(z.string().min(1)).min(1),
  })).min(1),
  success_items_plan: z.array(z.object({
    question_form_id: z.string().min(1),
    near_variant_rule: z.string().min(8),
    proves: z.string().min(8),
  })).min(1),
  approved_contexts: z.array(z.object({
    id: z.string().min(1),
    context: z.string().min(4),
    why_math_is_necessary: z.string().min(8),
  })).default([]),
  human_approval: z.object({
    status: z.enum(['pending', 'approved', 'rejected']),
    reviewer: z.string().optional(),
    reviewed_at: z.string().optional(),
    notes: z.string().default(''),
  }).default({ status: 'pending', notes: '' }),
});

export type ApproachDecision = z.infer<typeof ApproachDecisionSchema>;
export type ConceptArgument = z.infer<typeof ConceptArgumentSchema>;
export type DesignResearchBrief = z.infer<typeof DesignResearchBriefSchema>;
