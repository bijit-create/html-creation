import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CorrectionRecord } from './types.ts';

/**
 * Flywheel seed: captures before/after pairs whenever a human or critic
 * changes the pipeline output. Used to grow the exemplar and critic banks.
 */
export class CorrectionCapture {
  constructor(
    private readonly outDir: string,
    private readonly stageId: string
  ) {}

  capture(
    experienceType: string,
    category: CorrectionRecord['category'],
    before: unknown,
    after: unknown,
    beatId?: string,
    note?: string
  ): void {
    const record: CorrectionRecord = {
      ts: new Date().toISOString(),
      stage_id: this.stageId,
      experience_type: experienceType,
      beat_id: beatId,
      category,
      before,
      after,
      note,
    };
    const p = path.join(this.outDir, 'corrections.jsonl');
    fs.appendFileSync(p, JSON.stringify(record) + '\n', 'utf8');
  }
}
