/**
 * Shared contracts for the Claude Agent SDK harness.
 *
 * Pipeline contract: HarnessInput → StageSpec → PedagogySpec → ExperiencePlan
 *   → per-experience: Storyboard → AudioManifest → BuildResult + QaReport
 *
 * Goal hierarchy (tracked through every agent call):
 *   L0 = transfer goal (what students can DO after the stage)
 *   L1 = stage coherence (all 4 experiences serve L0)
 *   L2 = experience goal (one pedagogical job per file)
 *   L3 = beat goal (one idea per beat)
 *   L4 = loop goal (each interaction closes a learning loop)
 */

export type Language = 'en' | 'hi' | 'pa';

export type ExperienceType =
  | 'context_model_work'
  | 'completion_practice'
  | 'misconception_repair'
  | 'exit';

export interface StageGoal {
  statement: string;
  check: (output: unknown) => { met: boolean; gaps: string[] } | Promise<{ met: boolean; gaps: string[] }>;
  maxIterations: number;
}
export interface AgentTool {
  name: string;
  description: string;
  schema: any;
  run: (args: any) => Promise<any>;
}

// ─── Pipeline inputs / stage normalisation (S0) ────────────────────────────

export interface HarnessInput {
  description: string;     // "G7-2C-S2 Comparing Decimals" or just "G7-2C-S2"
  language_set: Language[];
  output_dir?: string;
  no_tts?: boolean;        // skip S4 TTS synthesis; embed SILENT_WAV for all clips
  yes?: boolean;           // auto-approve all human checkpoints (no blocking prompts)
  /** Path to a textbook PDF on disk — grounds S1-research in the actual book instead of
   *  letting spec/design invent number ranges and "book facts". Optional; everything
   *  downstream degrades gracefully to today's behavior when omitted. */
  textbook_pdf_path?: string;
  /** "42-47" (1-based, inclusive) — required if textbook_pdf_path points at a whole-book
   *  PDF exceeding the page ceiling (see agents-claude/tools/pdf-source.ts). */
  textbook_page_range?: string;
  /** Human-supplied hint (e.g. "Chapter 1B: Integer Operations" from a planning sheet) —
   *  used as ground truth by curriculum extraction when given, else inferred from the PDF. */
  chapter_title?: string;
  /** Turn budget for the S1-research fresh-web-research call. Open-ended WebSearch/WebFetch
   *  can exhaust a low ceiling before it submits (SDK aborts with "Reached maximum number of
   *  turns"). Adjustable from the dashboard so a failed run can be retried with more room.
   *  Omitted → RESEARCH_MAX_TURNS_DEFAULT. */
  research_max_turns?: number;
}

export interface StageSpec {
  stage_id: string;        // "G7-2C-S2"
  grade: number;           // 7
  topic: string;           // "Comparing Decimals"
  learning_outcome: string;
  prerequisites: string[];
  language_set: Language[];
  textbook_pdf_path?: string;
  textbook_page_range?: string;
  chapter_title?: string;
  /** Content hash of the actual (page-range-sliced) PDF bytes sent to Claude — NOT the raw
   *  path. Computed by normaliseInput() before ArtifactStore.key() runs, so the research
   *  cache correctly invalidates when the PDF's CONTENT changes (e.g. a human replaces the
   *  file at the same path), and correctly does NOT invalidate when only the path differs
   *  for identical content. */
  textbook_pdf_content_hash?: string;
  /** Set by normaliseInput() when textbook_pdf_path is supplied — the book-derived learning
   *  target (generator/agents-claude/agents/research/book-objective-extraction.agent.ts).
   *  topic/learning_outcome above are DERIVED FROM this, not the other way round: once a book
   *  is supplied, the free-text description is only a steer for which pages to look at, never
   *  the objective itself. Undefined when no PDF was supplied — topic/learning_outcome then
   *  fall back to the human-typed description (today's pre-book behavior). */
  book_objective_extraction?: import('../engines/extraction/book-objective-extraction-instructions.ts').BookObjectiveExtraction;
}

// ─── Pedagogy spec (S1 output, human-reviewed at Checkpoint #1) ────────────

export interface PedagogySpec {
  stage_id: string;
  /** L0 goal — what students can DO (transfer) after this stage. */
  L0_goal: string;
  concept_claim: string;      // the mathematical idea in one sentence
  evidence_claim: string;     // what the student does to prove understanding
  target_misconceptions: MisconceptionRef[];
  representation: string;     // primary visual (e.g. "decimal area model / 10×10 grid")
  interaction_vocabulary: string[];  // tap | choose_reason | drag | repair
  language_register: string;  // tone and vocabulary guidance
  answer_key: AnswerKeyEntry[];
  cognitive_load_notes: string;
  prompt_version: string;     // "1.0" — part of cache key; bump to invalidate
}

export interface MisconceptionRef {
  misconception_id: string;   // from bank, e.g. "longer-is-larger-whole-number"
  name: string;
  wrong_rule: string;
  refutation_summary: string; // 1-sentence summary of how the repair beats refute it
}

export interface AnswerKeyEntry {
  id: string;
  problem: string;
  answer: string;   // exact — fractions as "a/b", decimals with correct places
  working: string;  // step-by-step so answer-key critic can independently verify
}

// ─── Experience plan (S2 output — deterministic, no LLM) ──────────────────

export interface ExperiencePlan {
  stage_id: string;
  file_count: 2 | 3 | 4;
  experiences: ExperienceDescriptor[];
}

export interface ExperienceDescriptor {
  type: ExperienceType;
  file_name: string;       // e.g. "G7-2C-S2_context_model_work.html"
  /** L2 goal — one-sentence goal for this experience. */
  L2_goal: string;
}

// ─── Learning design (S2.5 output — the design-time layer) ─────────────────
//
// This is the "main missing artifact" from the handover (Part 0A): the human
// design work that sits between the lean pedagogy spec and the storyboard.
// It does NOT render anything — it grounds the storyboard so the pipeline
// stops jumping from spec straight to plausible-but-shallow screens.

export interface LearningDesign {
  stage_id: string;
  learning_objective: string;       // the objective + board/book alignment in one line
  board_book_alignment: string;     // what the book/board actually expects (scope, notation)
  prerequisite_assumptions: string[];
  /** What is genuinely new, why it is hard, and what is easy to confuse. */
  problem_statement: {
    new: string;
    hard: string;
    easy_to_confuse: string;
  };
  /** Explicit teach order — what must be explained before any activity. */
  explanation_sequence: string[];
  cognitive_load_plan: string;      // what to show upfront vs reveal step by step
  representation_model: string;     // primary representation / simulation model
  guide_character_role: string;     // Swiftee's PEDAGOGICAL job (not decoration)
  /** Practice ramp: guided → faded → independent, with item counts. */
  practice_ramp: PracticeStep[];
  /** Misconceptions plus the live signal that reveals each during practice. */
  expected_misconceptions: { misconception_id: string; name: string; live_signal: string }[];
  number_ranges: {
    launch: string;
    early_practice: string;
    later_fluency: string;
    do_not_change_facts: string[];  // book facts that must be preserved verbatim
  };
  feedback_model: string;
  asset_needs: string[];            // simulations / generated assets the design implies
  /** Per-file purpose — what each experience must (and must not) do. */
  file_purposes: FilePurpose[];
  mastery_evidence: string;         // what proves mastery
  passing_criteria: string;
  /** Justifies the pack file count from evidence (handover pack-planner rubric). */
  file_count_decision: FileCountDecision;
  prompt_version: string;
}

export interface PracticeStep {
  phase: 'guided' | 'faded' | 'independent';
  item_count: number;
  description: string;
}

export interface FilePurpose {
  experience_type: ExperienceType;
  purpose: string;
  must_teach: string[];   // explicit things this file must teach/practise
  must_not: string[];     // guardrails (e.g. exit: no new teaching)
}

export interface FileCountDecision {
  chosen_count: number;
  selected_files: ExperienceType[];
  omitted_files: { file: string; reason: string }[];
  rubric_condition: string;   // which row of the handover file-count rubric applies
  reasons: string[];
}

// ─── Storyboard (S3 output — two-column: ON-SCREEN ↔ NARRATION) ───────────

export interface Storyboard {
  stage_id: string;
  experience_type: ExperienceType;
  /** L2 goal carried from plan. */
  L2_goal: string;
  beats: StoryboardBeat[];
}

export interface StoryboardBeat {
  id: string;
  /** L3 goal — one idea this beat communicates. */
  L3_goal: string;
  on_screen_action: string;   // description of what renders and how
  narration: Partial<Record<Language, string>>;
  visual_action_type: string; // hint to M5: static_reveal | place_value_grid | decimal_area_model | ...
  interaction_type?: string;  // tap | choose_reason | drag | repair | undefined
  think_time_ms?: number;
  signaling?: string[];       // element ids to pulse/highlight
}

// ─── Audio manifest (S4 output) ─────────────────────────────────────────────

export interface AudioManifest {
  entries: Record<string, string>; // "beatId__lang" → base64 data URI or ""
  stats: { synthesised: number; cached: number; failed: number };
}

// ─── Build result (S5 output) ───────────────────────────────────────────────

export interface BuildResult {
  lesson_content: import('./schema.ts').LessonContent;
  html: string;
  validation_errors: string[];
}

// ─── Critic contracts (S6) ──────────────────────────────────────────────────

/**
 * Which stage owns the ROOT CAUSE of a finding — not where it was detected.
 * Lets the retry loop re-invoke the actual authoring stage instead of always
 * retrying the build.
 */
export type OwningStage =
  | 'S1_research'
  | 'S1_spec'
  | 'S2_5_design'
  | 'S2_75_manipulative_design'
  | 'S3_storyboard'
  | 'S5_build';

export interface CriticFinding {
  severity: 'block' | 'warn' | 'info';
  category: 'schema' | 'offline' | 'pedagogy' | 'answer_key' | 'visual' | 'translation';
  beat_id?: string;
  message: string;
  suggested_fix?: string;
  /** Optional — legacy findings default to 'S5_build' (today's retry behavior). */
  owning_stage?: OwningStage;
}

export interface CriticVerdict {
  critic_id: string;
  pass: boolean;             // pass = no 'block' severity findings
  findings: CriticFinding[];
}

export interface QaReport {
  ship_eligible: boolean;
  blocked_by: string[];      // critic_ids that blocked
  findings: CriticFinding[];
  attempt: number;
}

// ─── Bank entry shapes ──────────────────────────────────────────────────────

export interface Misconception {
  concept: string;
  misconception_id: string;
  name: string;
  wrong_rule: string;
  why_students_hold_it: string;
  diagnostic_item: string;
  refutation: string;
  sources: string[];
}

// ─── Research brief (S1-research output — the "was this actually researched?" gate) ─
//
// Misconceptions are OPTIONAL, not mandatory: a topic with no well-evidenced
// misconception must produce an empty target_misconceptions with a stated
// reason, never a forced/invented pick. `source` records whether this brief
// came for free from an already-approved bank file, or from a fresh Claude
// web-search pass (generator/agents-claude/agents/research/research-brief.agent.ts).

export interface ResearchBrief {
  stage_id: string;
  topic: string;
  source: 'bank_cache' | 'fresh_research';
  /** Reuses Misconception (not a new shape) — its `sources` field IS the citation. */
  target_misconceptions: Misconception[];
  /** Required and populated only when target_misconceptions is empty. */
  no_misconception_reason?: string;
  research_notes: string;
  prompt_version: string;

  // ─── Curriculum grounding (optional — populated only when a textbook PDF was
  // supplied). REQUIRED discriminator, code-set from whether extraction actually
  // ran — never a model self-report — so nothing downstream can mistake a
  // pedagogically-reasonable GUESS for a book-VERIFIED fact. See
  // agents-claude/agents/research/curriculum-extraction.agent.ts. ──────────────

  curriculum_source: 'pdf_provided' | 'no_pdf_provided';
  /** curriculum-extraction's own contentHash for this run's (path, pageRange) slice — set
   *  whenever curriculum_source is 'pdf_provided'. Used as the misconception-bank cache key
   *  instead of `topic` once a book grounds the run (see harness/tools/banks.ts's
   *  bankFileStem doc comment for why topic text is unsafe to key on post-book-grounding). */
  book_content_hash?: string;
  book_reference?: {
    board: string;
    grade: number;
    chapter_title: string;
    stage_label: string;
    /** e.g. "42-47" — echoes the page range actually sent to Claude. */
    pages_used: string;
  };
  taught_number_range?: {
    launch: string;
    early_practice: string;
    fluency: string;
  };
  /** Explicit teach order as the book presents it (e.g. contexts → number-line → symbolic). */
  teaching_sequence?: string[];
  /** The chapter's OWN exercise questions for this exact objective — grounds mastery
   *  checks and independent-phase practice in real book questions, not invented ones. */
  exercise_questions?: { problem: string; answer?: string; page_ref: string }[];
  /** Book facts (notation, symbol conventions, worked-example specifics) preserved verbatim —
   *  the book wins for scope/notation over general pedagogy when the two conflict. */
  do_not_change_facts?: string[];
  /** The model's own notes on extraction confidence/gaps (e.g. "chapter intro found on p.42,
   *  but no dedicated exercise set for this exact sub-objective — see p.45 mixed set instead"). */
  pdf_extraction_notes?: string;
}

// ─── S2.75 Manipulative & Asset Design (which interactive activity to use) ───
//
// Picks the interactive activity ("manipulative") a lesson pack uses, BEFORE
// storyboard authoring — so a human signs off on the activity itself, not
// just a screenshot of it after the fact. `LessonManipulativeCandidate`
// extends ledger.ts's DivergentCandidate (same divergent/validity-floor/
// human-gate pattern already used per engine component) rather than
// redefining it — see .claude/skills/manipulative-enhancement/SKILL.md.
//
// `existing_component` names one of schema.ts's real InteractionSpec/
// VisualAction type strings (e.g. "build_quantity", "order_sequence") — the
// only ones a live preview can be built for today. A "new_component"
// candidate has nothing built to preview yet; picking one hands off to the
// engine-ledger workflow (new-component-handoff.ts) instead of continuing
// straight to storyboard authoring for this stage.

/** One state variable a manipulative's engine state actually holds — see s2_75-divergent-maker.agent.ts. */
export interface ManipulativeStateVariable {
  name: string;      // camelCase identifier, e.g. "markerValue"
  type: string;      // e.g. "float, snaps to nearest 0.01"
  meaning: string;    // what this value MEANS mathematically, not just its name restated
}

/** One student-action → state-update → screen-consequence step. */
export interface ManipulativeInteractionStep {
  student_action: string;
  state_update: string;      // exact deterministic rule, in terms of the named state variables
  screen_consequence: string; // what changes on screen, derived FROM the new state — never a bare animation
}

/** A static visual RESOURCE a manipulative uses (SVG shape, sprite frames, icon) — has no state of its own;
 *  the manipulative's state function positions/selects/draws it. Distinct from the manipulative itself. */
export interface ManipulativeAssetUse {
  asset_id: string;
  kind: 'inline_svg_shape' | 'image_sprite_frames' | 'icon' | 'none';
  positioned_by: string; // which state variable + formula drives this asset's placement/frame/appearance
}

export interface LessonManipulativeCandidate {
  id: string;
  summary: string;
  novelty: 'conservative' | 'moderate' | 'bold';
  allowed_drift_axis: string;
  origin: 'reuse_existing' | 'extend_existing' | 'new_component';
  /** Required when origin is reuse_existing/extend_existing — must be a real schema.ts type string. */
  existing_component?: string;
  representation: string;          // metaphor/representation in one line, e.g. "100-square grid" or "balance scale"
  /** Names the misconception/insight this candidate serves — "cite, don't invent". */
  pedagogical_rationale: string;
  grounded_in: string;             // spec.L0_goal / design field / bank exemplar id this claim is anchored to
  /** The complete, minimal state model — everything the screen is a function of. See ManipulativeStateVariable. */
  state_model: ManipulativeStateVariable[];
  /** The complete list of student-action → state-update → screen-consequence rules. The actual engineering
   *  of the mechanic — must be precise enough for a different engineer to build from this text alone. */
  interaction_logic: ManipulativeInteractionStep[];
  /** Static visual resources this candidate needs, each tied to the state variable that drives it.
   *  May be empty — most manipulatives need no named sub-assets beyond primitive shapes. */
  assets_used: ManipulativeAssetUse[];
  validity_floor: {
    offline: boolean;
    additive: boolean;
    bound_to_state: boolean;
    same_objective: boolean;
    math_correct: boolean;
  };
  reason_rejected?: string;
}

export interface ValidityFloorCheckResult {
  /** Only checks a plain-TS pass can actually verify from a candidate's DESCRIPTION (no code exists
   *  yet at this stage) — offline-language scan, component-name-exists lookup, internal self-
   *  consistency, and (for origin: new_component only) whether the MECHANIC was assessed against the
   *  engine primitives (mechanic_buildable — see s2_75-mechanic-feasibility.agent.ts). Everything else
   *  (is the misconception real, is the math actually correct, is this genuinely a good idea) is a
   *  judgment call left to the human at the Manipulative Pick checkpoint. */
  check: 'offline_language' | 'known_component' | 'self_consistency' | 'mechanic_buildable' | 'state_model_bound';
  passed: boolean;
  reason: string;
}

export interface ValidityFloorResult {
  candidate_id: string;
  passed: boolean;
  checks: ValidityFloorCheckResult[];
}

import type { MovementActor } from './schema.ts';

export interface AssetProductionPlan {
  assets: Array<{
    asset_id: string;
    decision: 'engine' | 'svg' | 'image_static' | 'image_frames';
    actor?: MovementActor;
    svg_markup?: string;
    sprite_prompt?: string;
    sprite_cols?: number;
    step_calibration: string;
    rationale: string;
  }>;
}

export interface ScreenSpec {
  beat_id: string;
  must_show: Array<
    | { kind: 'quantity'; component: string; expected_value: number; }
    | { kind: 'position'; actor_id: string; expected_value: number; }
    | { kind: 'comparison'; left: string; op: '<'|'>'|'='; right: string; }
    | { kind: 'element_present'; asset_id: string; where: 'image_manifest'|'svg_inline'; }
    | { kind: 'interaction_shape'; interaction_type: string; named_checks: string[]; }
  >;
  goal_ref: string;                       // which L3_goal this screen serves (traceability)
}

export interface ReviewChecklist { screens: ScreenSpec[]; }   // supersedes the -DESIGN-TIME-CHECKLIST shape

export interface PmewQuestionSlate {
  stage_id: string;
  candidates: LessonManipulativeCandidate[];
  validity_floor_results: ValidityFloorResult[];
  surviving_candidate_ids: string[];
  chosen_candidate_id: string | null;
  human_gate: { decided_by: 'human' | 'auto_yes' | 'auto_pick'; notes?: string } | null;
  prompt_version: string;
}

export interface AssetManifestEntry {
  asset_id: string;
  kind: 'visual_component' | 'audio_cue' | 'icon' | 'other';
  description: string;
  reused_from?: string;
}

export interface ManipulativeDesignBrief {
  stage_id: string;
  chosen_candidate_id: string;
  component_name: string;
  component_status: 'existing' | 'needs_new_pmew_rung' | 'needs_new_component';
  per_experience_interaction_mode: { experience_type: ExperienceType; mode: string; rationale: string }[];
  asset_manifest: AssetManifestEntry[];
  layout_notes: string;
  prompt_version: string;
  actor?: MovementActor;
  image_manifest?: Record<string, string>;
}

export interface ExemplarPattern {
  pattern_id: string;
  interaction_type: string;
  pedagogical_purpose: string;
  how_it_works: string;
  feedback_wiring: string;
  state_structure: Record<string, string>;
  code_specifics: string;
  reusability_notes: string;
  offline_notes: string;
}

// ─── Correction record (flywheel) ───────────────────────────────────────────

export interface CorrectionRecord {
  ts: string;
  stage_id: string;
  experience_type: string;
  beat_id?: string;
  category: CriticFinding['category'] | 'human';
  before: unknown;
  after: unknown;
  note?: string;
}

// ─── Quality evaluation (Phase 3 — holistic "how good is this, really" score,
// distinct from the pass/fail critics) ──────────────────────────────────────
//
// The rubric weights below are FIXED, from handover.md's own passing
// standard — not invented by the model. One of the seven areas
// (offline_performance) plus the hard-gate check are computed in plain code
// from critics that already ran (c1/c2/c4), never re-judged by the model —
// "AI works the centre, code enforces what's mechanically checkable" applied
// to quality scoring itself. The other six areas are genuine judgment
// calls, scored by Claude, each REQUIRED to cite the specific evidence (a
// beat, a design field, a bank entry) behind its score — "cite, don't
// invent" applied to numeric scoring, not just findings.

export type QualityArea =
  | 'research_grounding' | 'learning_design' | 'practice_ramp'
  | 'simulation_fit' | 'feedback_handling' | 'visual_localization' | 'offline_performance';

export interface QualityAreaScore {
  area: QualityArea;
  max_points: number;
  score: number;
  rationale: string;
  /** Required for the 5 judged areas; 'computed from <critic>' for the 2 mechanical ones. */
  grounded_in: string;
}

export interface FileQualityScore {
  experience_type: ExperienceType;
  areas: QualityAreaScore[];
  total: number;               // sum of area scores, out of 100
  hard_gates_passed: boolean;
  hard_gate_failures: string[];
}

export interface QualityScorecard {
  stage_id: string;
  file_scores: FileQualityScore[];
  pack_average: number;
  /** Per handover.md: each file >=85, exit >=90, pack average >=90. */
  meets_bar: boolean;
  bar_failures: string[];
  overall_assessment: string;
  prompt_version: string;
}

// ─── Flywheel (Phase 4 — the first, and so far only, reader of
// corrections.jsonl). Clusters accumulated CorrectionRecords by category and
// proposes a concrete bank/prompt change per recurring pattern — never
// applied automatically, always written for a human to review and apply by
// hand (see agents-claude/agents/flywheel/corrections-synthesizer.agent.ts).

export interface FlywheelClusterProposal {
  category: CorrectionRecord['category'];
  /** How many corrections this cluster is built from — the proposal's evidence base. */
  supporting_count: number;
  /** stage_id/beat_id pairs the proposal is grounded in — never a made-up example. */
  evidence: { stage_id: string; beat_id?: string; note?: string }[];
  pattern_summary: string;
  proposed_change: string;
  /** The exact file/prompt/bank entry a human should edit — named, not vague ("the spec prompt"). */
  target_file: string;
}

export interface FlywheelProposal {
  generated_at: string;
  total_corrections_seen: number;
  source_files: string[];
  clusters: FlywheelClusterProposal[];
  /** Categories with too few corrections to cluster (below MIN_CLUSTER_SIZE) — surfaced, not dropped silently. */
  unclustered_categories: { category: string; count: number }[];
}
