/**
 * Cost tracker — records real token usage from every Claude and Gemini call
 * so a run's actual spend is visible, not guessed after the fact.
 *
 * Claude costs are NOT computed from a hand-maintained price table here: the
 * Claude Agent SDK's `result` message already reports `total_cost_usd`,
 * computed by Anthropic from the live rate card (including any prompt-cache
 * discount) — that's more accurate than duplicating pricing in this repo and
 * having it silently go stale. See generator/agents-claude/client.ts.
 *
 * Gemini's API returns only raw token counts (usageMetadata), no cost field,
 * so GEMINI_PRICE_PER_MILLION below is this repo's own best-effort price
 * table for the models it actually calls (generator/harness/tools/gemini.ts)
 * — check ai.google.dev/gemini-api/docs/pricing before trusting it for
 * anything billing-critical. A model with no table entry still gets its
 * token counts recorded; cost_usd is left null rather than guessed.
 *
 * State is a module-level array, scoped to one process (one `coordinator/
 * run.ts` invocation = one pipeline run = one ledger). Tests call
 * resetCostTracker() to isolate cases.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface CostEntry {
  provider: 'claude' | 'gemini';
  model: string;
  label: string;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens?: number;
  /** null when this model has no price-table entry — tokens are still counted. */
  cost_usd: number | null;
}

const GEMINI_PRICE_PER_MILLION: Record<string, { input: number; output: number }> = {
  'gemini-3-flash-preview': { input: 0.50, output: 3.00 },
  // gemini-2.5-flash-preview-tts has no confirmed public $/M token rate at
  // time of writing (TTS is often priced per-character or per-second
  // instead) — left out deliberately so its cost isn't a guess; its token
  // counts are still recorded via recordGeminiUsage.
};

const entries: CostEntry[] = [];

export function recordClaudeUsage(
  label: string,
  model: string,
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null },
  totalCostUsd: number
): void {
  entries.push({
    provider: 'claude',
    model,
    label,
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    cached_input_tokens: usage.cache_read_input_tokens ?? undefined,
    cost_usd: totalCostUsd,
  });
}

export function recordGeminiUsage(
  label: string,
  model: string,
  usage: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number }
): void {
  const input_tokens = usage.promptTokenCount ?? 0;
  const output_tokens = usage.candidatesTokenCount ?? 0;
  const price = GEMINI_PRICE_PER_MILLION[model];
  const cost_usd = price
    ? (input_tokens / 1_000_000) * price.input + (output_tokens / 1_000_000) * price.output
    : null;
  entries.push({
    provider: 'gemini',
    model,
    label,
    input_tokens,
    output_tokens,
    cached_input_tokens: usage.cachedContentTokenCount ?? undefined,
    cost_usd,
  });
}

export function getCostEntries(): readonly CostEntry[] {
  return entries;
}

/** For tests only — isolates cases from each other and from a real run's state. */
export function resetCostTracker(): void {
  entries.length = 0;
}

export interface CostBucket {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  unpriced_calls: number;
}

export interface CostSummary {
  total_cost_usd: number;
  total_calls: number;
  unpriced_calls: number;
  by_provider: Record<string, CostBucket>;
  by_label: Record<string, CostBucket>;
}

function emptyBucket(): CostBucket {
  return { calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, unpriced_calls: 0 };
}

function addToBucket(bucket: CostBucket, entry: CostEntry): void {
  bucket.calls += 1;
  bucket.input_tokens += entry.input_tokens;
  bucket.output_tokens += entry.output_tokens;
  if (entry.cost_usd === null) bucket.unpriced_calls += 1;
  else bucket.cost_usd += entry.cost_usd;
}

export function summarizeCosts(): CostSummary {
  const summary: CostSummary = {
    total_cost_usd: 0,
    total_calls: entries.length,
    unpriced_calls: 0,
    by_provider: {},
    by_label: {},
  };
  for (const entry of entries) {
    summary.by_provider[entry.provider] ??= emptyBucket();
    summary.by_label[entry.label] ??= emptyBucket();
    addToBucket(summary.by_provider[entry.provider], entry);
    addToBucket(summary.by_label[entry.label], entry);
    if (entry.cost_usd === null) summary.unpriced_calls += 1;
    else summary.total_cost_usd += entry.cost_usd;
  }
  return summary;
}

/** Writes cost_ledger.json into the run directory and returns the summary for console logging. */
export function writeCostLedger(runDir: string): CostSummary {
  const summary = summarizeCosts();
  fs.writeFileSync(
    path.join(runDir, 'cost_ledger.json'),
    JSON.stringify({ generated_at: new Date().toISOString(), summary, entries }, null, 2),
    'utf8'
  );
  return summary;
}
