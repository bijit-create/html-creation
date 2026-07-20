import { z } from 'zod';

export const DESIGN_SCHEMA_VERSION = '2026-07-20.1' as const;

export const LessonFileDesignSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
  experience_type: z.enum(['context_model_work', 'misconception_repair', 'completion_practice']),
  title: z.string().min(4),
  role: z.string().min(8),
  does: z.string().min(8),
  builds: z.string().min(8),
  checks: z.string().min(8),
  implements_ers: z.array(z.string().min(1)).min(1),
  manipulative_intent: z.object({
    summary: z.string().min(8),
    implements_mrs: z.array(z.string().min(1)).min(1),
  }).optional(),
  boundary_rationale: z.string().min(8),
});

export const DesignNotebookSchema = z.object({
  schema_version: z.literal(DESIGN_SCHEMA_VERSION),
  medium_constants_version: z.string().min(1),
  approach_decision_ref: z.string().min(1),
  topic: z.string().min(3),
  grade: z.number().int().min(1).max(12),
  concept: z.string().min(8),
  misconceptions: z.array(z.object({
    id: z.string().min(1),
    claim: z.string().min(6),
    repair_goal: z.string().min(6),
  })).default([]),
  file_count_decision: z.object({
    file_count: z.number().int().min(2).max(4),
    rationale: z.string().min(12),
  }),
  lesson_files: z.array(LessonFileDesignSchema).min(2).max(4),
  practice_ramp: z.array(z.object({
    phase: z.enum(['guided', 'faded', 'independent', 'transfer']),
    item_count: z.number().int().min(1),
    variation_rule: z.string().min(8),
  })).min(1),
  language_policy_notes: z.array(z.string().min(4)).default([]),
  ready_for_build: z.boolean(),
});

export type DesignNotebook = z.infer<typeof DesignNotebookSchema>;
export type LessonFileDesign = z.infer<typeof LessonFileDesignSchema>;

export function parseDesignNotebook(value: unknown): DesignNotebook {
  const notebook = DesignNotebookSchema.parse(value);
  if (notebook.file_count_decision.file_count !== notebook.lesson_files.length) {
    throw new Error('Design notebook file_count must match lesson_files.length.');
  }
  if (notebook.lesson_files[0]?.experience_type !== 'context_model_work') {
    throw new Error('First lesson must be context_model_work.');
  }
  if (notebook.lesson_files.at(-1)?.experience_type !== 'completion_practice') {
    throw new Error('Final lesson must be completion_practice.');
  }
  const practiceCount = notebook.lesson_files.filter(file => file.experience_type === 'completion_practice').length;
  if (practiceCount !== 1) throw new Error('Design notebook must contain exactly one completion_practice lesson.');
  return notebook;
}
