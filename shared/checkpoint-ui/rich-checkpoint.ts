import { runRichCheckpoint, type CheckpointDecision } from './server.ts';
import { CorrectionCapture } from '../correction.ts';

export async function applyRichCheckpoint(
  label: string,
  artifactTag: string,
  html: string,
  outputPath: string,
  autoApprove: boolean,
  corrections: CorrectionCapture,
  extraFiles?: Record<string, string>
): Promise<CheckpointDecision> {
  const decision = await runRichCheckpoint({ label, html, outputPath, autoApprove, extraFiles });
  if (decision.annotations?.length) {
    for (const anno of decision.annotations) {
      corrections.capture(artifactTag, 'human', undefined, undefined, anno.target_id, `[${label} - ${anno.target_label}] ${anno.comment}`);
    }
    console.log(`[${label}] ${decision.annotations.length} targeted feedback item(s) recorded to corrections.jsonl.`);
  }
  if (decision.notes) {
    corrections.capture(artifactTag, 'human', undefined, undefined, undefined, `[${label} - general note] ${decision.notes}`);
  }
  return decision;
}
