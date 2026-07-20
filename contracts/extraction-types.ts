import { z } from 'zod';

export const EXTRACTION_SCHEMA_VERSION = '2026-07-20.1' as const;

export const EvidenceSourceSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  page: z.string().optional(),
  quote_or_summary: z.string().min(1),
});

export const QuestionFormSchema = z.object({
  id: z.string().min(1),
  form: z.string().min(4),
  examples: z.array(z.string().min(1)).min(1),
  success_variant_rule: z.string().min(8).optional(),
});

export const BookVocabularySchema = z.object({
  term: z.string().min(1),
  language: z.string().min(2).default('en'),
  role: z.enum(['concept', 'procedure', 'representation', 'instruction']).default('concept'),
  evidence_ids: z.array(z.string().min(1)).min(1),
});

export const BookRepresentationSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(2),
  reveals: z.string().min(6),
  limitation: z.string().min(6),
  evidence_ids: z.array(z.string().min(1)).min(1),
});

export const ExtractionArtifactSchema = z.object({
  schema_version: z.literal(EXTRACTION_SCHEMA_VERSION),
  medium_constants_version: z.string().min(1),
  topic: z.string().min(3),
  grade: z.number().int().min(1).max(12),
  learning_outcome: z.string().min(8),
  book_reference: z.object({
    title: z.string().min(1).optional(),
    chapter: z.string().min(1).optional(),
    page_range: z.string().min(1).optional(),
    content_hash: z.string().min(8).optional(),
  }).default({}),
  concept_statement: z.string().min(8),
  examples: z.array(z.string().min(1)).default([]),
  exercises: z.array(z.string().min(1)).default([]),
  question_forms: z.array(QuestionFormSchema).min(1),
  book_vocabulary: z.array(BookVocabularySchema).min(1),
  book_representations: z.array(BookRepresentationSchema).min(1),
  book_sequence: z.array(z.string().min(3)).min(1),
  evidence: z.array(EvidenceSourceSchema).min(1),
  extraction_notes: z.string().default(''),
});

export type ExtractionArtifact = z.infer<typeof ExtractionArtifactSchema>;
export type QuestionForm = z.infer<typeof QuestionFormSchema>;
export type BookVocabulary = z.infer<typeof BookVocabularySchema>;
export type BookRepresentation = z.infer<typeof BookRepresentationSchema>;

export function parseExtractionArtifact(value: unknown): ExtractionArtifact {
  const artifact = ExtractionArtifactSchema.parse(value);
  assertUnique('question form', artifact.question_forms.map(item => item.id));
  assertUnique('representation', artifact.book_representations.map(item => item.id));
  assertUnique('evidence', artifact.evidence.map(item => item.id));
  const evidenceIds = new Set(artifact.evidence.map(item => item.id));
  const cited = [
    ...artifact.book_vocabulary.flatMap(item => item.evidence_ids),
    ...artifact.book_representations.flatMap(item => item.evidence_ids),
  ];
  const missing = cited.filter(id => !evidenceIds.has(id));
  if (missing.length) throw new Error(`Extraction artifact cites unknown evidence id(s): ${[...new Set(missing)].join(', ')}`);
  return artifact;
}

function assertUnique(label: string, ids: string[]): void {
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  if (duplicates.length) throw new Error(`Duplicate ${label} id(s): ${[...new Set(duplicates)].join(', ')}`);
}
