/**
 * LessonContent schema — the JSON contract between the agentic pipeline
 * (which generates content) and the frozen beat-player (which renders it).
 *
 * Rule: the generator never writes HTML. It emits a validated LessonContent
 * JSON; the frozen beat-player engine renders it. Schema guarantees form, not
 * truth — math / pedagogy / translation are always human-gated.
 *
 * See: techniques/14-agentic-generator-pipeline.md §2 and
 *      techniques/13-experience-and-beat-architecture.md §1–2.
 */

// ─── Enumerations ──────────────────────────────────────────────────────────

export type ExperienceType =
  | 'context_model_work'
  | 'completion_practice'
  | 'misconception_repair'
  | 'exit';

export type Language = 'en' | 'hi' | 'pa';

export type VisualActionType =
  | 'static_reveal'
  | 'place_value_grid'
  | 'decimal_area_model'
  | 'side_by_side'
  | 'number_line_jump'
  | 'card_arrange';

export type InteractionType =
  | 'tap'
  | 'choose_reason'
  | 'drag'
  | 'repair'
  // ─── Production interactions (student constructs the answer) ──────────────
  | 'build_quantity'
  | 'order_sequence'
  | 'place_on_number_line'
  | 'compose_number'
  // ─── Integer-multiplication manipulatives (MR1 / MR2 / MR4) ───────────────
  | 'signed_jumps'
  | 'pattern_table'
  | 'two_panel_compare';

/**
 * Interaction types where the student PRODUCES the answer by manipulation
 * (rather than recognising it from pre-written options). The pedagogy critic
 * (c3) requires at least one of these per experience — the assessed skill must
 * actually be performed, not just clicked. A real `drag` (no `fallback:'mcq'`)
 * also counts as production; the legacy MCQ-style interactions do not.
 */
export const PRODUCTION_INTERACTIONS: InteractionType[] = [
  'build_quantity', 'order_sequence', 'place_on_number_line', 'compose_number', 'drag',
  'signed_jumps', 'pattern_table', 'two_panel_compare',
];

// ─── Top-level document ────────────────────────────────────────────────────

export interface LessonContent {
  schema_version: '1';
  stage_id: string;          // e.g. "G7-2C-S2"
  experience_type: ExperienceType;
  title: string;             // English title for the experience
  language_set: Language[];  // available languages; first = default
  beats: Beat[];
  locale: Partial<Record<Language, LocaleStrings>>;
  /** "beatId__lang" → base64 WAV data URI (may be empty for dev/preview). */
  audio_manifest: Record<string, string>;
  image_manifest?: Record<string, string>;
}

// ─── Beat ──────────────────────────────────────────────────────────────────

export interface Beat {
  id: string;
  visual_action: VisualAction;
  /** Spoken narration text per language (used as caption when audio missing). */
  narration: Partial<Record<Language, string>>;
  /** Maps lang → key in audio_manifest ("beatId__lang"). */
  audio_keys: Partial<Record<Language, string>>;
  signaling?: SignalingSpec;
  interaction?: InteractionSpec;
  /** Deliberate pause after audio ends before auto-advancing (no-interaction beats only). */
  think_time_ms?: number;
  feedback_rule?: FeedbackRule;
}

// ─── Visual actions ────────────────────────────────────────────────────────

export type VisualAction =
  | StaticRevealAction
  | PlaceValueGridAction
  | DecimalAreaModelAction
  | SideBySideAction
  | NumberLineJumpAction
  | CardArrangeAction;

// -- static_reveal ----------------------------------------------------------

export interface StaticRevealAction {
  type: 'static_reveal';
  elements: RevealElement[];
  reveal_mode: 'all_at_once' | 'sequential';
}

export type RevealElement =
  | { kind: 'text'; content: Partial<Record<Language, string>>; style?: TextStyle }
  | { kind: 'math'; latex: string }
  | { kind: 'svg_inline'; markup: string }
  | { kind: 'image'; asset_id: string; alt: string }
  | { kind: 'gap'; height_px?: number };

export interface MovementActor {
  asset_id: string;
  render: 'static_reorient' | 'frames';
  facing_default: 'right' | 'up';
  turn_on_reverse: boolean;
  reorient?: { negative: 'flipX' | 'flipY'; positive: 'none' | 'flipX' | 'flipY' };
  frames?: {
    stride: string[];
    rest: string;
    turn?: string;
    ms_per_unit: number;
    cadence_ms: number;
    bob_px: number;
    dwell_ms: number;
  };
}

export type TextStyle = 'heading' | 'body' | 'label' | 'caption';

// -- place_value_grid -------------------------------------------------------

export interface PlaceValueGridAction {
  type: 'place_value_grid';
  number_a: string;   // e.g. "1.2"
  number_b: string;   // e.g. "1.20"
  /** Column to highlight this beat (drives the "look here" animation). */
  highlight_column?: 'ones' | 'tenths' | 'hundredths' | 'thousandths';
  /** Append a >/</= comparison row below the grid. */
  show_comparison?: boolean;
}

// -- decimal_area_model -----------------------------------------------------
// Uses a 10x10 decimat / hundredths grid so learners compare visible quantity,
// not string length. Useful for repairing "longer decimal is larger".

export interface DecimalAreaModelAction {
  type: 'decimal_area_model';
  models: DecimalAreaModel[];
  /** Short instruction or framing line. Narration should carry the explanation. */
  prompt?: Partial<Record<Language, string>>;
  /** Optional final comparison, e.g. "0.90 > 0.12". */
  comparison?: Partial<Record<Language, string>>;
  /** Show computed hundredths badges such as "90/100" for each model. */
  show_hundredths?: boolean;
}

export interface DecimalAreaModel {
  /** Optional id lets a tap interaction target the visual model directly. */
  id?: string;
  value: string;       // e.g. "0.9" or "0.12"
  label: Partial<Record<Language, string>>;
  caption?: Partial<Record<Language, string>>;
  is_wrong?: boolean;
  emphasize?: boolean;
  color?: 'blue' | 'green' | 'amber' | 'rose';
  /** When set, squares from compare_baseline×100 up to value×100 are highlighted amber ("extra" squares). */
  compare_baseline?: string;
}

// -- side_by_side -----------------------------------------------------------
// Used for Misconception Repair contrast beats.

export interface SideBySideAction {
  type: 'side_by_side';
  left: VisualPanel;
  right: VisualPanel;
  label_left?: Partial<Record<Language, string>>;
  label_right?: Partial<Record<Language, string>>;
}

export type VisualPanel =
  | { kind: 'place_value_grid'; number: string; is_wrong?: boolean }
  | { kind: 'text'; content: Partial<Record<Language, string>>; is_wrong?: boolean }
  | { kind: 'math'; latex: string; is_wrong?: boolean };

// -- number_line_jump -------------------------------------------------------
// See technique 15 — each hop must leave a persistent labelled arc trace.

export interface NumberLineJumpAction {
  type: 'number_line_jump';
  scale_min: number;
  scale_max: number;
  from: number;
  to: number;
  step: number;              // positive = rightward, negative = leftward
  arc: 'above' | 'below';
  axis?: 'x' | 'y';          // optional axis, defaults to x
  label_each?: string;       // stamped at each landing, e.g. "+3"
  persist_trace: true;       // always true — technique 15 makes this non-negotiable
  pace_ms_per_hop: number;
  land_pulse: boolean;
  summary?: Partial<Record<Language, string>>;
  actor?: MovementActor;
}

// -- card_arrange -----------------------------------------------------------

export interface CardArrangeAction {
  type: 'card_arrange';
  cards: { id: string; content: Partial<Record<Language, string>> }[];
  target_slots: {
    id: string;
    label?: Partial<Record<Language, string>>;
    /** card.id that belongs here */
    correct_card: string;
  }[];
}

// ─── Interactions ──────────────────────────────────────────────────────────

export type InteractionSpec =
  | TapInteraction
  | ChooseReasonInteraction
  | DragInteraction
  | RepairInteraction
  | BuildQuantityInteraction
  | OrderSequenceInteraction
  | PlaceOnNumberLineInteraction
  | ComposeNumberInteraction
  | SignedJumpsInteraction
  | PatternTableInteraction
  | TwoPanelCompareInteraction;

export interface TapInteraction {
  type: 'tap';
  prompt?: Partial<Record<Language, string>>;
  targets: { id: string; content: Partial<Record<Language, string>>; is_correct: boolean }[];
  hint?: Partial<Record<Language, string>>;
}

export interface ChooseReasonInteraction {
  type: 'choose_reason';
  prompt: Partial<Record<Language, string>>;
  options: { id: string; content: Partial<Record<Language, string>>; is_correct: boolean }[];
  hint?: Partial<Record<Language, string>>;
}

export interface DragInteraction {
  type: 'drag';
  /** Each item may carry a `value` so the engine can render a number chip. */
  items: { id: string; content: Partial<Record<Language, string>>; value?: string }[];
  slots: { id: string; label?: Partial<Record<Language, string>>; correct_item: string }[];
  hint?: Partial<Record<Language, string>>;
  /** Force the legacy tap-to-move MCQ UI (accessibility / very old browsers). */
  fallback?: 'mcq';
}

// ─── Production interactions ─────────────────────────────────────────────────
// The student CONSTRUCTS the answer; the visual reacts to what they do. The
// answer is never pre-shown. See techniques/13 §6 (interaction vocabulary).

/** Shade exactly N cells on an empty 100-grid — the active decimal_area_model. */
export interface BuildQuantityInteraction {
  type: 'build_quantity';
  prompt?: Partial<Record<Language, string>>;
  /** Cells the student must shade (e.g. 32 for 0.32). */
  target_count: number;
  /** Total cells in the grid (default 100 → a 10×10). */
  grid_total?: number;
  /** Badge shows "0.32" instead of "32/100". */
  show_as_decimal?: boolean;
  color?: 'blue' | 'green' | 'amber' | 'rose';
  /**
   * Show the live place-value chart + tenths/hundredths colouring beside the grid
   * (the concrete->abstract bridge). Opt-in only so older lessons re-render unchanged.
   * Requires grid_total = 100 (else the bridge is disabled with a console warning).
   * When true, cells are coloured by place value (full tenths blue / loose hundredths
   * amber / full whole green), which overrides `color`.
   */
  place_value_bridge?: boolean;
  hint?: Partial<Record<Language, string>>;
}

/** Drag (or tap-to-move) cards into smallest→largest / largest→smallest order. */
export interface OrderSequenceInteraction {
  type: 'order_sequence';
  prompt?: Partial<Record<Language, string>>;
  /** Cards are shuffled at render. `value` drives the correctness check. */
  cards: { id: string; value: string; label?: Partial<Record<Language, string>> }[];
  order: 'asc' | 'desc';
  /** Defaults to cards.length. */
  slot_count?: number;
  hint?: Partial<Record<Language, string>>;
}

/** Drag a marker to where a decimal sits on a 0–1 (or any) number line. */
export interface PlaceOnNumberLineInteraction {
  type: 'place_on_number_line';
  prompt?: Partial<Record<Language, string>>;
  scale_min: number;
  scale_max: number;
  target: number;
  /** Accepted distance from target (default (max-min)/100). */
  tolerance?: number;
  /** Number of tick marks (visual aid). */
  ticks?: number;
  snap_to_ticks?: boolean;
  hint?: Partial<Record<Language, string>>;
}

/** Build a decimal with place-value steppers, or type it. */
export interface ComposeNumberInteraction {
  type: 'compose_number';
  prompt?: Partial<Record<Language, string>>;
  target: string;                 // e.g. "0.32" or "12"
  mode?: 'steppers' | 'type' | 'factor_pair_table'; // default 'steppers'
  
  // -- factor_pair_table specific fields --
  /** Target number to find factors for */
  table_target?: number;
  /** Whether to pause and ask "Did the pairs start repeating?" instead of auto-highlighting */
  soft_repeat_prompt?: boolean;
  /** Whether to show a 'show the picture' toggle for the dot array */
  show_picture_btn?: boolean;
  
  // -- steppers specific fields --
  places?: ('ones' | 'tenths' | 'hundredths' | 'thousandths')[];
  max_per_place?: number;         // default 9
  /** Require the exact written form (so "0.6" ≠ "0.60"). Default: numeric compare. */
  require_exact_form?: boolean;
  hint?: Partial<Record<Language, string>>;
}

export interface RepairInteraction {
  type: 'repair';
  prompt: Partial<Record<Language, string>>;
  /** The wrong expression / work the student must fix. */
  wrong_expression: Partial<Record<Language, string>>;
  blanks: {
    id: string;
    options: { id: string; content: Partial<Record<Language, string>>; is_correct: boolean }[];
  }[];
  hint?: Partial<Record<Language, string>>;
}

// ─── Integer-multiplication manipulatives ───────────────────────────────────
// Added for the "Multiplication of Integers" lesson (build handover MR1/MR2/MR4).
// All three are PRODUCTION interactions: the learner performs the concept-carrying
// action; the answer is never pre-shown. On-screen math uses the book's plain
// notation (e.g. "-40"); narration/labels name numbers per the Language Policy.

/**
 * MR1 — Signed jumps on a number line. The learner LAYS jumps of a fixed signed
 * size (mode 'add') or REMOVES pre-placed jumps (mode 'remove'); a live net-position
 * readout updates with every action. Correct when the net position equals `target`.
 */
export interface SignedJumpsInteraction {
  type: 'signed_jumps';
  prompt?: Partial<Record<Language, string>>;
  scale_min: number;
  scale_max: number;
  /** Net position before any of the learner's jumps (usually 0). */
  start: number;
  /** Signed size of each jump, e.g. -40 (a 40° drop) or 60 (a rise). */
  jump_value: number;
  /** Metaphor labels so the tool reads plainly (no jargon). Defaults are generic. */
  position_label?: Partial<Record<Language, string>>;   // big readout label, e.g. "Temperature (°C)"
  unit_noun?: Partial<Record<Language, string>>;         // singular unit, e.g. "drop" → "Add a drop"
  intro?: Partial<Record<Language, string>>;             // short setup scene shown above the tool
  scale_caption_left?: Partial<Record<Language, string>>;  // e.g. "colder"
  scale_caption_right?: Partial<Record<Language, string>>; // e.g. "warmer"
  /** 'add' = learner lays jumps; 'remove' = jumps are pre-placed and the learner removes them. */
  mode: 'add' | 'remove';
  /** Net position that counts as correct. */
  target: number;
  /** In 'remove' mode, how many `jump_value` jumps are pre-placed on the line. */
  preset_jumps?: number;
  /** Cap on how many jumps may be laid in 'add' mode (default 12). */
  max_jumps?: number;
  /** Optional written long-form line shown with the readout, e.g. "4 × (-40) = -160". */
  running_expression?: string;
  /**
   * Predict-and-commit gate (ER7). Shown BEFORE the learner may act; the choice is
   * stored and revisited at Check. Choosing `misconception_option_id` routes the
   * specific contrast feedback (e.g. "adding two debts vs taking debts away") instead
   * of a generic hint — this is how the addition-carry-over misconception is met.
   */
  predict?: {
    prompt: Partial<Record<Language, string>>;
    options: { id: string; label: Partial<Record<Language, string>>; is_correct: boolean }[];
    misconception_option_id?: string;
    contrast_feedback?: Partial<Record<Language, string>>;
  };
  hint?: Partial<Record<Language, string>>;
}

/**
 * MR2 — Descending-products pattern table. Some rows are given; the learner types
 * the result of each remaining row in order. A wrong entry visibly breaks the
 * constant step between consecutive results. Correct when every blank row is right.
 */
export interface PatternTableInteraction {
  type: 'pattern_table';
  prompt?: Partial<Record<Language, string>>;
  /** Rows shown already filled. `expr` is plain math notation, e.g. "3 × (-4)". */
  given_rows: { expr: string; value: number }[];
  /** Rows the learner fills, in order. Same `expr` form; `value` is the correct result. */
  blank_rows: { expr: string; value: number }[];
  /** Constant difference between consecutive row results (e.g. +4). Drives the "breaks the step" feedback. */
  step: number;
  hint?: Partial<Record<Language, string>>;
}

/**
 * MR4 — Two-panel verify-and-compare. The learner computes the left and right
 * expressions INDEPENDENTLY (types each value), then compares. Equality is derived
 * from the two true values, so a planted "distribute-as-addition" trap surfaces as
 * a genuine mismatch. Correct when both sides are computed correctly.
 */
export interface TwoPanelComparePanel {
  label: Partial<Record<Language, string>>;
  /** Raw expression the learner must evaluate, e.g. "(-20) × [15 + (-5)]". */
  expression: string;
  /** Panel total (equals the last step's value when steps are given). */
  value: number;
  /**
   * Intermediate sub-computations the learner must fill IN, in order — e.g.
   * [{expr:"15 + (-5)", value:10}, {expr:"(-20) × 10", value:-200}]. This keeps the
   * sign work (the concept-carrying arithmetic) in the learner's hands rather than
   * pre-reducing it. The engine CHECKS each entry; it never fills one in first.
   * If omitted, the panel falls back to a single total input.
   */
  steps?: { expr: string; value: number }[];
}

export interface TwoPanelCompareInteraction {
  type: 'two_panel_compare';
  prompt?: Partial<Record<Language, string>>;
  left: TwoPanelComparePanel;
  right: TwoPanelComparePanel;
  hint?: Partial<Record<Language, string>>;
}

// ─── Signaling ─────────────────────────────────────────────────────────────

export interface SignalingSpec {
  /** Pulse-ring the element with this ID in the current visual stage. */
  highlight?: string[];
  /** Draw a pointing arrow toward this element. */
  point?: string[];
}

// ─── Feedback ──────────────────────────────────────────────────────────────

export interface FeedbackRule {
  on_correct: 'green_pop' | 'green_pop_confetti';
  on_wrong: 'red_shake';
  no_lockout: boolean;
  /** Show hint after this many wrong attempts (usually 2). */
  hint_after_attempts: number;
}

// ─── Locale strings ────────────────────────────────────────────────────────

export interface LocaleStrings {
  continue: string;
  replay: string;
  hint: string;
  correct: string;
  try_again: string;
  tap_to_start: string;
  experience_label: string; // e.g. "Context · Introduction"
}

// ─── Helpers ───────────────────────────────────────────────────────────────

/** Pick the best string for the given language, falling back to English. */
export function t(
  map: Partial<Record<Language, string>> | undefined,
  lang: Language
): string {
  if (!map) return '';
  return map[lang] ?? map['en'] ?? '';
}

/** Validate minimal structural invariants on a LessonContent object. */
export function validateLessonContent(c: LessonContent): string[] {
  const errors: string[] = [];
  if (c.schema_version !== '1') errors.push('schema_version must be "1"');
  if (!c.stage_id)              errors.push('stage_id is required');
  if (!c.experience_type)       errors.push('experience_type is required');
  if (!c.language_set?.length)  errors.push('language_set must have at least one language');
  if (!c.beats?.length)         errors.push('beats[] must not be empty');

  const validExperienceTypes: ExperienceType[] = [
    'context_model_work', 'completion_practice', 'misconception_repair', 'exit'
  ];
  if (!validExperienceTypes.includes(c.experience_type)) {
    errors.push(`Unknown experience_type: ${c.experience_type}`);
  }

  // Check each beat has a valid visual_action type
  const validVisualTypes: VisualActionType[] = [
    'static_reveal', 'place_value_grid', 'decimal_area_model', 'side_by_side', 'number_line_jump', 'card_arrange'
  ];
  c.beats?.forEach((beat, i) => {
    if (!beat.id) errors.push(`beat[${i}] missing id`);
    if (!beat.visual_action?.type) {
      errors.push(`beat[${i}] missing visual_action.type`);
    } else if (!validVisualTypes.includes(beat.visual_action.type)) {
      errors.push(`beat[${i}] unknown visual_action.type: ${beat.visual_action.type}`);
    }
  });

  // Interaction structural checks (production interactions)
  const validInteractionTypes: InteractionType[] = [
    'tap', 'choose_reason', 'drag', 'repair',
    'build_quantity', 'order_sequence', 'place_on_number_line', 'compose_number',
    'signed_jumps', 'pattern_table', 'two_panel_compare',
  ];
  c.beats?.forEach((beat, i) => {
    const it = beat.interaction;
    if (!it) return;
    if (!validInteractionTypes.includes(it.type)) {
      errors.push(`beat[${i}] unknown interaction.type: ${it.type}`);
      return;
    }
    if (it.type === 'build_quantity') {
      const total = it.grid_total ?? 100;
      if (it.target_count < 1 || it.target_count > total) {
        errors.push(`beat[${i}] build_quantity.target_count ${it.target_count} out of range [1, ${total}]`);
      }
    } else if (it.type === 'order_sequence') {
      if (!it.cards || it.cards.length < 2) {
        errors.push(`beat[${i}] order_sequence needs at least 2 cards`);
      }
    } else if (it.type === 'place_on_number_line') {
      if (!(it.scale_min < it.scale_max)) {
        errors.push(`beat[${i}] place_on_number_line: scale_min must be < scale_max`);
      } else if (it.target < it.scale_min || it.target > it.scale_max) {
        errors.push(`beat[${i}] place_on_number_line: target ${it.target} outside [${it.scale_min}, ${it.scale_max}]`);
      }
    } else if (it.type === 'compose_number') {
      if (!Number.isFinite(Number(String(it.target).trim()))) {
        errors.push(`beat[${i}] compose_number.target "${it.target}" is not a finite number`);
      }
    } else if (it.type === 'signed_jumps') {
      if (!(it.scale_min < it.scale_max)) {
        errors.push(`beat[${i}] signed_jumps: scale_min must be < scale_max`);
      }
      if (!it.jump_value) {
        errors.push(`beat[${i}] signed_jumps: jump_value must be a non-zero number`);
      }
      if (it.mode !== 'add' && it.mode !== 'remove') {
        errors.push(`beat[${i}] signed_jumps: mode must be 'add' or 'remove'`);
      }
      if (it.mode === 'remove' && !(Number(it.preset_jumps) >= 1)) {
        errors.push(`beat[${i}] signed_jumps: remove mode needs preset_jumps >= 1`);
      }
      if (it.target < it.scale_min || it.target > it.scale_max) {
        errors.push(`beat[${i}] signed_jumps: target ${it.target} outside [${it.scale_min}, ${it.scale_max}]`);
      }
    } else if (it.type === 'pattern_table') {
      if (!it.given_rows?.length) errors.push(`beat[${i}] pattern_table needs at least one given row`);
      if (!it.blank_rows?.length) errors.push(`beat[${i}] pattern_table needs at least one blank row`);
      [...(it.given_rows || []), ...(it.blank_rows || [])].forEach((r, ri) => {
        if (!Number.isFinite(Number(r.value))) {
          errors.push(`beat[${i}] pattern_table row ${ri} value "${r.value}" is not a finite number`);
        }
      });
    } else if (it.type === 'two_panel_compare') {
      if (!it.left || !it.right) {
        errors.push(`beat[${i}] two_panel_compare needs both left and right panels`);
      } else {
        if (!Number.isFinite(Number(it.left.value))) errors.push(`beat[${i}] two_panel_compare.left.value is not a finite number`);
        if (!Number.isFinite(Number(it.right.value))) errors.push(`beat[${i}] two_panel_compare.right.value is not a finite number`);
        [['left', it.left], ['right', it.right]].forEach(([side, panel]: any) => {
          if (panel && panel.steps) {
            panel.steps.forEach((s: any, si: number) => {
              if (!Number.isFinite(Number(s.value))) errors.push(`beat[${i}] two_panel_compare.${side}.steps[${si}].value is not a finite number`);
            });
            const last = panel.steps[panel.steps.length - 1];
            if (last && Number(last.value) !== Number(panel.value)) {
              errors.push(`beat[${i}] two_panel_compare.${side}: last step value must equal panel value`);
            }
          }
        });
      }
    }
  });

  // Offline check: no https:// references anywhere
  const jsonStr = JSON.stringify(c);
  if (/https?:\/\//.test(jsonStr)) {
    errors.push('LessonContent contains http(s):// URL — violates offline constraint');
  }

  // Validate image_manifest
  if (c.image_manifest) {
    for (const [key, val] of Object.entries(c.image_manifest)) {
      if (!val.startsWith('data:image/')) {
        errors.push(`Image manifest entry "${key}" must be a data URI`);
      }
    }
    
    // Validate image references
    c.beats?.forEach((beat, i) => {
      if (beat.visual_action.type === 'static_reveal') {
        beat.visual_action.elements.forEach(el => {
          if (el.kind === 'image' && !c.image_manifest![el.asset_id]) {
            errors.push(`beat[${i}] references unknown asset_id "${el.asset_id}" in image`);
          }
        });
      }
      if (beat.visual_action.type === 'number_line_jump' && beat.visual_action.actor) {
        const actor = beat.visual_action.actor;
        if (!c.image_manifest![actor.asset_id]) {
          errors.push(`beat[${i}] actor references unknown asset_id "${actor.asset_id}"`);
        }
        if (actor.render === 'frames' && actor.frames) {
          actor.frames.stride.forEach(s => {
            if (!c.image_manifest![s]) errors.push(`beat[${i}] actor frame stride references unknown asset_id "${s}"`);
          });
          if (!c.image_manifest![actor.frames.rest]) errors.push(`beat[${i}] actor frame rest references unknown asset_id "${actor.frames.rest}"`);
          if (actor.frames.turn && !c.image_manifest![actor.frames.turn]) errors.push(`beat[${i}] actor frame turn references unknown asset_id "${actor.frames.turn}"`);
        }
      }
    });
  }

  return errors;
}
