/**
 * The standalone design engine.
 *
 *   extraction.json  ──▶  [forcing questions] ──▶ learning-event graph
 *                          [adversarial critic] ──▶ revised graph + challenge log
 *                          [per-concept packing] ──▶ events → HTMLs (2–5 envelope)
 *                          [author notebook]     ──▶ designer-facing notebook
 *                    ◀──  LearningDesignNotebook (structured JSON + .md render)
 *
 * Runnable in isolation (see cli.ts). Designed to fold into S2.5 later without a
 * rewrite: it consumes the extraction and produces the notebook, the two contracts
 * the pipeline needs.
 */

import { type GeminiClient, getGeminiClient } from '../../shared/gemini.ts';
import type { Extraction } from './extraction-types.ts';
import type { LearningDesignNotebook, LearningEventGraph } from './design-types.ts';
import { deriveEventGraph } from './forcing-questions.ts';
import { critiqueGraph } from './critic.ts';
import { packEvents } from './packing.ts';
import { authorNotebook } from './notebook.ts';

export interface RunOptions {
  client?: GeminiClient;
  /** Designer free-text feedback from a previous review, folded in as a new fact. */
  feedback?: string;
  /** Log each stage to stderr. */
  verbose?: boolean;
}

export async function runDesignEngine(
  extraction: Extraction,
  opts: RunOptions = {}
): Promise<LearningDesignNotebook> {
  const client = opts.client ?? getGeminiClient();
  const log = (m: string) => { if (opts.verbose) console.error(`  [design-engine] ${m}`); };

  // Designer feedback enters as a new design fact by appending it to the extraction's
  // interpreted target so every downstream stage re-derives with it in hand. This keeps
  // feedback as EVIDENCE (re-run the forcing questions) rather than a surface edit.
  const ex: Extraction = opts.feedback
    ? {
        ...extraction,
        interpreted_learning_target: {
          ...(extraction.interpreted_learning_target ?? { target: extraction.input_topic_line }),
          target: `${extraction.interpreted_learning_target?.target ?? extraction.input_topic_line}\n\nDESIGNER FEEDBACK (treat as a binding new fact): ${opts.feedback}`,
        },
      }
    : extraction;

  log('step 1 — forcing questions → event graph');
  const derived = await deriveEventGraph(client, ex);
  log(`         ${derived.events.length} events derived`);

  log('step 2 — adversarial critic');
  const critiqued = await critiqueGraph(client, ex, derived.events);
  log(`         ${critiqued.events.length} events after critique, ${critiqued.challenge_log.length} challenges`);

  log('step 3 — per-concept packing');
  const packing = await packEvents(client, ex.input_topic_line, critiqued.events, critiqued.challenge_log);
  log(`         ${packing.length} HTMLs`);

  const graph: LearningEventGraph = {
    concept: ex.input_topic_line,
    events: critiqued.events,
    challenge_log: critiqued.challenge_log,
    packing,
  };

  log('step 4 — author notebook');
  const notebook = await authorNotebook(client, ex, graph);
  log(`         notebook: ${notebook.htmls.length} HTMLs, ${notebook.misconceptions.length} misconceptions`);

  return notebook;
}
