/**
 * The OUTPUT contract — the design notebook.
 *
 * Two coupled shapes:
 *   - LearningEventGraph  : the ENGINE-INTERNAL trace (§2A of the plan doc).
 *                           Fields, critic log, packing — the honest bookkeeping.
 *                           NOT rendered to the designer.
 *   - LearningDesignNotebook : the DESIGNER-FACING notebook (§2B). Plain,
 *                           checkable instructional-design prose. This is the
 *                           source of truth that the .md render is generated from.
 *
 * Language rules (enforced by the prompts, guarded structurally where possible):
 *   - concept stated as definitions / conditional rules, NEVER as story
 *   - no arc / drama / metaphor language
 *   - math claims carry their condition (÷ by <1 vs >1)
 *   - one concept = one lesson = 2–3 HTMLs, at most 4–5
 */

// ─── Engine-internal: the learning-event graph (hidden from the designer) ─────

export type EventKind =
  | 'construct_meaning'      // build a distinct meaning the learner must hold
  | 'map_representation'     // connect visual ↔ symbolic (own event only if breakage says so)
  | 'confront_misconception' // a belief that fights prior knowledge → dedicated confrontation
  | 'fade_practice'          // interleaved faded practice across a variation set
  | 'transfer';              // application / word problem / assessment

export interface LearningEvent {
  id: string;                       // E1, E2, …
  kind: EventKind;
  learner_target: string;           // what becomes true in the learner's head
  trace: {
    forced_by_field: string;        // e.g. "essential_concepts[3].what_breaks_if_removed"
    forced_by_value: string;        // the actual field content that forced it
  };
  prereqs: string[];                // ids of events that must precede this
}

export interface CriticChallenge {
  attack: string;                   // what the critic tried (drop/merge/split an event)
  verdict: 'rejected' | 'upheld' | 'escalated_load_judgment';
  cited_field: string;              // the field the resolution rests on
  reason: string;
}

export interface PackBundle {
  html_id: string;                  // "1", "2", "3"
  role: 'opens' | 'builds' | 'lands' | 'other';
  event_ids: string[];
  load_argument: string;            // why these events share one sitting
}

export interface LearningEventGraph {
  concept: string;
  events: LearningEvent[];
  challenge_log: CriticChallenge[];
  packing: PackBundle[];
}

// ─── Designer-facing: the design notebook (rendered to .md) ───────────────────

export interface ConceptStrand {
  /** The meaning, stated as definitions / conditional rules — never story. */
  statements: string[];
  /** What the learner works out vs is told. */
  discovery: string;
}

export interface ProcedureStrand {
  /** The method as an explicit ordered step sequence. */
  method: string[];
  /** Textbook "cases" collapsed to one method with a variation set. */
  cases_collapsed: Array<{ case: string; example: string; divisor_or_variation: string }>;
  discovery: string;
}

export interface NotebookMisconception {
  misconception: string;
  source: string;                   // where it comes from
  confronted_in: string;            // html_id
  assessed_in: string;              // html_id
}

export interface NotebookHtml {
  html_id: string;
  role: 'opens' | 'builds' | 'lands' | 'other';
  title: string;
  does: string;                     // what the learner does / sees
  builds: string;                   // what is built (concept or procedure)
  check: string;                    // how you check they got it
  assessment?: string;              // only on the landing HTML
}

export interface LearningDesignNotebook {
  concept: string;
  source_topic_line: string;
  /** Listed and demonstrated, NOT re-taught. */
  prerequisite_demonstrated: string[];
  /** A checkable statement, not a narration. */
  objective: string;
  content: {
    concept_strand: ConceptStrand;
    procedure_strand: ProcedureStrand;
  };
  misconceptions: NotebookMisconception[];
  htmls: NotebookHtml[];            // 2–5, movements of ONE lesson
  why_this_split: string;           // one plain line
  /** Engine-internal trace, carried but not rendered. Lets feedback re-derive. */
  _graph: LearningEventGraph;
  engine_version: string;
}
