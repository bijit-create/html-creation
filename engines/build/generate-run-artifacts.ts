/**
 * generate-run-artifacts.ts
 *
 * Bridges the gap between what the standalone design-engine produces and what
 * the folder-rebuild authoring engine requires.  The authoring engine needs six
 * JSON files in the run folder before it will start
 * (build-experiences.ts lines 91-98).  The design-engine emits only:
 *   - <stem>.learning_design.json  (a LearningDesignNotebook)
 *   - input.extraction.json        (an Extraction)
 *
 * This module reads those two files, synthesises the six required artifacts
 * plus a controlled glossary (glossary.json), and writes them all into the
 * same run folder.  It never calls an LLM — every field is derived
 * deterministically from the two source files.
 *
 * TOPIC-AGNOSTIC: every artifact is derived from the notebook + extraction, not
 * hard-coded for any one concept family.  Where a value genuinely needs
 * per-topic authoring judgment that cannot be produced deterministically
 * (bespoke manipulative geometry, Hindi/Punjabi translations, computed answer
 * keys), this module emits a topic-neutral structure grounded in the design and
 * lets the downstream authoring agent (author-lesson-html.ts) fill the
 * specifics — it never falls back to any single concept's content.
 *
 * Consumed by: build-from-design.ts and local-dashboard.ts (the entry points for
 * the automated policy-governed authoring pipeline,
 * techniques/20-policy-governed-authoring.md).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LearningDesignNotebook } from '../design/design-types.ts';
import type { Extraction } from '../design/extraction-types.ts';
import type {
  ExperienceType,
  LearningDesign,
  PracticeStep,
  FilePurpose,
  ManipulativeDesignBrief,
  AssetManifestEntry,
  AssetProductionPlan,
} from '../../shared/types.ts';

// ─── Public surface ────────────────────────────────────────────────────────────

export interface GenerateArtifactsResult {
  /** Absolute paths of every file written (or already present and skipped). */
  written: string[];
  /** Human-readable summary of what was generated. */
  summary: string;
}

/**
 * Generate all six run-folder artifacts from a design-engine run folder.
 *
 * The run folder must contain a *.learning_design.json notebook and
 * input.extraction.json; everything else is created (or skipped if already
 * present and `force` is false).
 *
 * @param runDir   Absolute path to the design-engine output folder.
 * @param force    Overwrite existing artifacts (default: false — safe to
 *                 re-run; existing files are left as-is).
 */
export async function generateRunArtifacts(
  runDir: string,
  force: boolean = false
): Promise<GenerateArtifactsResult> {
  // ── 1. Read the two source files ──────────────────────────────────────────
  const notebookPath = findNotebookPath(runDir);
  const extractionPath = path.join(runDir, 'input.extraction.json');

  if (!fs.existsSync(extractionPath)) {
    throw new Error(`Missing input.extraction.json in ${runDir}`);
  }

  const notebook: LearningDesignNotebook = JSON.parse(fs.readFileSync(notebookPath, 'utf8'));
  const extraction: Extraction = JSON.parse(fs.readFileSync(extractionPath, 'utf8'));

  const written: string[] = [];

  function write(filename: string, data: unknown): void {
    const p = path.join(runDir, filename);
    if (!force && fs.existsSync(p)) return;
    fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8');
    written.push(p);
  }

  const stageId = slugify(notebook.concept);
  const representation = pickRepresentation(extraction, notebook);
  const learnerAction = deriveLearnerAction(extraction, notebook, representation);
  const exerciseValues = extractExerciseValues(extraction, notebook);

  // ── 2. run_meta.json ──────────────────────────────────────────────────────
  // Minimal meta so buildExperiencesFromDisk can read { input, stage }.
  // grade is parsed from the source material where stated; it is not used to
  // shape any lesson content, only carried through as stage metadata.
  write('run_meta.json', {
    input: { yes: false },
    stage: {
      stage_id: stageId,
      grade: deriveGrade(extraction, notebook),
      topic: notebook.concept,
      learning_outcome: notebook.objective,
      prerequisites: notebook.prerequisite_demonstrated,
      language_set: ['pa', 'hi', 'en'],
    },
  });

  // ── 3. spec.json ──────────────────────────────────────────────────────────
  // Maps to harness PedagogySpec (used by lesson-verify and the human review).
  const misconceptionsForSpec = notebook.misconceptions.map((m, i) => ({
    misconception_id: `M${i + 1}`,
    name: shortMisconception(m.misconception),
    wrong_rule: m.source,
    refutation_summary: `Confronted in HTML-${m.confronted_in}; assessed in HTML-${m.assessed_in}.`,
  }));

  write('spec.json', {
    stage_id: stageId,
    L0_goal: notebook.objective,
    concept_claim: notebook.content.concept_strand.statements[0] ?? notebook.objective,
    evidence_claim: notebook.htmls.find(h => h.assessment)?.assessment ?? notebook.htmls[notebook.htmls.length - 1]?.check ?? '',
    target_misconceptions: misconceptionsForSpec,
    representation: representation.name,
    interaction_vocabulary: ['tap', 'drag', 'choose_reason', 'repair'],
    language_register: 'Plain, child-facing. No jargon beyond the controlled glossary terms.',
    answer_key: buildAnswerKey(extraction, exerciseValues),
    cognitive_load_notes: notebook.content.concept_strand.discovery,
    prompt_version: '1.0',
    // Additional fields consumed by the authoring agent prompt injection
    misconception_repair_texts: buildMisconceptionRepairTexts(notebook.misconceptions, extraction),
  });

  // ── 4. learning_design.json (harness shape) ──────────────────────────────
  // The harness LearningDesign is NOT the same shape as LearningDesignNotebook.
  // We derive each required field from the notebook.  Practice-ramp descriptions
  // are scaffold-level language (guided → faded → independent), not tied to any
  // one representation.
  const practiceRamp: PracticeStep[] = [
    { phase: 'guided',      item_count: 2, description: 'Full scaffold: the representation is visible, each step is shown, and labels/hints are present.' },
    { phase: 'faded',       item_count: 2, description: 'Reduced scaffold: labels or hints fade after the first action; shorter prompts.' },
    { phase: 'independent', item_count: 2, description: 'No scaffold: the learner works from the representation alone, with no labels or hints.' },
  ];

  const numberRanges = deriveNumberRanges(exerciseValues, extraction, notebook);

  const filePurposes: FilePurpose[] = notebook.htmls.map(h => ({
    experience_type: roleToExperienceType(h.role, h),
    purpose: h.does,
    must_teach: [h.builds],
    must_not: h.role === 'lands'
      ? ['introduce new concepts', 'teach any rule not established in earlier HTMLs']
      : [],
  }));

  const harnessDesign: LearningDesign = {
    stage_id: stageId,
    learning_objective: notebook.objective,
    board_book_alignment: extraction.interpreted_learning_target?.target ?? notebook.objective,
    prerequisite_assumptions: notebook.prerequisite_demonstrated,
    problem_statement: {
      new: notebook.content.concept_strand.statements[0] ?? '',
      hard: notebook.misconceptions.map(m => m.misconception).join('; '),
      easy_to_confuse: notebook.misconceptions
        .map(m => shortMisconception(m.misconception))
        .join('; '),
    },
    explanation_sequence: notebook.content.procedure_strand.method,
    cognitive_load_plan: notebook.content.concept_strand.discovery,
    representation_model: representation.name,
    guide_character_role: 'Guide learner attention to what changed on screen; do not give away answers.',
    practice_ramp: practiceRamp,
    expected_misconceptions: notebook.misconceptions.map((m, i) => ({
      misconception_id: `M${i + 1}`,
      name: shortMisconception(m.misconception),
      live_signal: m.source,
    })),
    number_ranges: numberRanges,
    feedback_model: 'Correct: green highlight. Wrong 1st attempt: red shake. Wrong 2nd attempt: hint (Attention sentence, L2). Wrong 3rd+: hint (Concept naming, L3).',
    asset_needs: representation.all.map(r => `${r.name} — authored inline as SVG (fully offline)`),
    file_purposes: filePurposes,
    mastery_evidence: notebook.htmls.find(h => h.assessment)?.assessment ?? '',
    passing_criteria: `High accuracy on the objective — "${notebook.objective}" — across mixed items without scaffolding.`,
    file_count_decision: {
      chosen_count: notebook.htmls.length,
      selected_files: notebook.htmls.map(h => roleToExperienceType(h.role, h)),
      omitted_files: [],
      rubric_condition: `${notebook.htmls.length} HTMLs: opens (introduce concept), builds (apply procedure), lands (fluency + assessment).`,
      reasons: [notebook.why_this_split],
    },
    prompt_version: '1.0',
  };

  write('learning_design.json', harnessDesign);

  // ── 5. plan.json ──────────────────────────────────────────────────────────
  // One ExperienceDescriptor per HTML; the `lands` HTML that has an assessment
  // also gets a second `exit` entry.
  const experiences = [];
  for (const h of notebook.htmls) {
    const expType = roleToExperienceType(h.role, h);
    const fileName = `${stageId}_${expType}.html`;
    experiences.push({
      type: expType,
      file_name: fileName,
      L2_goal: h.does,
    });
    // lands HTML with assessment → add exit experience
    if (h.assessment) {
      experiences.push({
        type: 'exit' as ExperienceType,
        file_name: `${stageId}_exit.html`,
        L2_goal: h.assessment,
      });
    }
  }

  const fileCount = notebook.htmls.length;
  if (fileCount < 2 || fileCount > 4) {
    throw new Error(
      `generate-run-artifacts: notebook has ${fileCount} HTML(s) but the harness requires 2–4.`
    );
  }

  write('plan.json', {
    stage_id: stageId,
    file_count: fileCount as 2 | 3 | 4,
    experiences,
  });

  // ── 6. manipulative_design_brief.json ─────────────────────────────────────
  // Per techniques/20 §2c: design the mathematical manipulative from scratch.
  // The concrete representation to build comes from the extraction's
  // representation_mapping (the one marked "use"); the scaffold variants below
  // are topic-neutral (guided / faded / independent / seeded-wrong), and the
  // exact geometry is left to the authoring agent, which reads this brief.
  const repMeaningClause = representation.meaning
    ? `The link between the ${representation.name} and the idea "${representation.meaning}" is visible.`
    : `The mathematical result of each action is visible on the representation.`;

  const manipBrief: ManipulativeDesignBrief & {
    // extended fields for the authoring agent
    math_function_name: string;
    what_learner_does: string;
    visible_state: string[];
    correct_state: string;
    incorrect_state: string;
    recovery: string;
    variants: Record<string, { scaffold: string; pre_fill: string }>;
  } = {
    stage_id: stageId,
    chosen_candidate_id: `${slugify(representation.name)}_interactive`,
    component_name: camelCase(representation.name),
    component_status: 'needs_new_component',
    math_function_name: camelCase(representation.name),
    what_learner_does: capitalizeFirst(learnerAction),
    visible_state: [
      `The ${representation.name} is shown and responds directly to the learner's action.`,
      `The values or selections the learner has set are visible at all times.`,
      repMeaningClause,
    ],
    correct_state: `The learner's action produces the mathematically correct configuration for the current problem (objective: ${notebook.objective}).`,
    incorrect_state: `The learner's action produces a configuration that does not match the target; the mismatch is shown, not hidden.`,
    recovery: `Tap a placed or selected element to undo it, or use a reset control to clear the current attempt.`,
    per_experience_interaction_mode: [
      { experience_type: 'context_model_work',   mode: 'guided_reveal',  rationale: 'Most of the configuration is pre-done; the learner completes the highlighted step to confirm understanding.' },
      { experience_type: 'completion_practice',  mode: 'full_placement', rationale: 'The learner performs the full action, first with scaffolding visible, then with fading support.' },
      { experience_type: 'exit',                 mode: 'independent',    rationale: 'No pre-fill and no scaffolding; the learner works from memory.' },
      { experience_type: 'misconception_repair', mode: 'seeded_wrong',   rationale: 'A common wrong configuration is pre-set; the learner must find and correct it.' },
    ],
    variants: {
      context_model_work:   { scaffold: 'high',   pre_fill: 'Most of the configuration pre-done; learner completes the one highlighted step.' },
      completion_practice:  { scaffold: 'medium', pre_fill: 'Labels/scaffolding visible; learner performs the full action.' },
      exit:                 { scaffold: 'none',   pre_fill: 'nothing' },
      misconception_repair: { scaffold: 'seeded', pre_fill: 'A common wrong configuration pre-set for the learner to find and correct.' },
    },
    asset_manifest: representation.all.map<AssetManifestEntry>((r, i) => ({
      asset_id: slugify(r.name) || `representation_${i + 1}`,
      kind: 'visual_component',
      description: `${r.name}${r.meaning ? ` — ${r.meaning}` : ''}, authored inline as SVG.`,
    })),
    layout_notes: `The ${representation.name} occupies the main working area (upper ~60% of the viewport). Any controls or inputs sit below it. A result readout appears at the bottom. No side panels unless the screen's declared job is Comparison.`,
    prompt_version: '1.0',
  };

  write('manipulative_design_brief.json', manipBrief);

  // ── 7. asset_production_plan.json ────────────────────────────────────────
  // One asset per representation the design uses; all inline SVG/CSS so the
  // lesson stays fully offline.  No external image generation.
  const assetPlan: AssetProductionPlan = {
    assets: representation.all.map(r => ({
      asset_id: slugify(r.name) || 'primary_representation',
      decision: 'svg' as const,
      svg_markup: `<!-- ${r.name}: authored inline in the HTML as SVG/CSS -->`,
      step_calibration: `Render the ${r.name} with geometry that maps directly to the mathematical values it represents.`,
      rationale: 'Fully offline; the representation is drawn inline with no external image asset.',
    })),
  };

  write('asset_production_plan.json', assetPlan);

  // ── 8. interaction_checks.json ────────────────────────────────────────────
  // Per techniques/20 §2d — the checks + story shapes + language levels are
  // topic-neutral policy and copied verbatim.  practice_ramp_numbers is derived
  // from the actual exercise values found in the source.
  write('interaction_checks.json', {
    checks: [
      'Learner action must change mathematical state (not just cosmetic)',
      'Every drag interaction must have a tap or click alternative',
      'No more than 2 detached controls per screen',
      'Complex manipulative must include a recovery action (undo/reset/remove)',
      'Active representation must constrain action to valid mathematical moves',
      'Changed state must be immediately visible after learner action',
    ],
    // Authoring-agent consumed: language level per screen job
    language_levels_per_job: {
      'Concept Establishment':  ['L2', 'L3'],
      'Guided Demonstration':   ['L1', 'L2', 'L3'],
      'Direct Manipulation':    ['L0', 'L1', 'L2'],
      'Comparison':             ['L2', 'L3'],
      'Misconception Repair':   ['L2', 'L3'],
      'Faded Practice':         ['L0', 'L1'],
      'Rule Consolidation':     ['L3', 'L4'],
      'Check / Assessment':     ['L0', 'L1'],
      'Transition':             ['L1'],
    },
    // Authoring-agent consumed: story shape per experience type
    story_shapes: {
      context_model_work:
        'PHASE 1 (1 beat): Establish the activity — no interaction. ' +
        'PHASE 2 (2-3 beats): Student uses it — at least 2 different items, each followed by confirm/reveal. ' +
        'PHASE 3 (1-2 beats): Student practises the assessed skill — production interaction. ' +
        'PHASE 4 (1 beat): Why — one choose_reason after building. Aim 8-10 beats total.',
      completion_practice:
        'PROBLEM 1 (early, support): build then confirm reveal. ' +
        'PROBLEM 2: production interaction on the assessed skill. ' +
        'PROBLEM 3+ (fading): same skill, progressively less visual support. ' +
        'CLOSING BEAT: one choose_reason why. Aim ~6 beats.',
      misconception_repair:
        'BEAT 1: wrong state displayed (seeded error visible). ' +
        'BEAT 2: learner identifies the exact error location. ' +
        'BEAT 3: why it fails + route to correct. Aim 3 beats per misconception.',
      exit:
        'BEAT 1: core evidence — production interaction on L0 skill, no scaffolding. ' +
        'BEAT 2: second production interaction, different angle. ' +
        'BEAT 3-4: one/two choose_reason reason-trap beats. Narration: state task only. Aim 4 beats.',
    },
    // Authoring-agent consumed: practice ramp values and phases (topic-derived;
    // may be short or empty when the source carries no concrete example values —
    // the author then supplies its own, keeping the 3-distinct-item rule).
    practice_ramp_numbers: buildPracticeRampValues(exerciseValues),
    // Authoring-agent consumed: TTS manifest format (event-aware, file-backed).
    // One entry per audio CLIP, keyed by screen + beat + trigger. The separate
    // TTS engine (tts-engine.ts) generates one file per entry per language at
    // audio/<key>_<lang>.<ext>; the lesson plays it with Tts.play('<key>').
    tts_manifest_format: {
      lesson_title: '<title>',
      audio: { format: 'wav', dir: 'audio' },
      entries: [
        {
          key: '<screen_id>_b<beat_number>_<trigger>',
          screen_id: '<screen_id>',
          beat_number: 0,
          trigger: {
            type: '<on_enter | on_correct | on_incorrect | on_hint | on_tap>',
            misconception_id: '<M1 — only for on_incorrect tied to a misconception>',
            level: '<1|2 — only for on_hint>',
            element_id: '<id — only for on_tap>',
          },
          // true ONLY for the on_enter narration (gates the Continue button);
          // false for on_correct / on_incorrect / on_hint / on_tap clips.
          gates_advance: true,
          sentence_function: '<Orientation|Action|Attention|Observation|Concept naming|Reasoning|Rule|Feedback>',
          text: { en: '<voiceover>', hi: '<voiceover>', pa: '<voiceover>' },
        },
      ],
    },
  });

  // ── 9. glossary.json ──────────────────────────────────────────────────────
  // Built once per lesson, before any authoring.  Terms are derived from the
  // extraction's essential concepts + the notebook concept.  Vernacular (hi/pa)
  // translation is authoring work the deterministic bridge cannot do, so those
  // fields are left for the authoring agent to fill; the English terms are
  // carried as approved_loanwords so the verifier permits them in hi/pa strings.
  const glossary = buildGlossary(notebook, extraction);
  write('glossary.json', glossary);

  const summary = [
    `Generated artifacts for "${notebook.concept}"`,
    `  Stage ID:      ${stageId}`,
    `  Notebook:      ${path.basename(notebookPath)}`,
    `  Representation:${' '}${representation.name}`,
    `  HTMLs:         ${notebook.htmls.length} (${notebook.htmls.map(h => `${h.role}:${h.html_id}`).join(', ')})`,
    `  Experiences:   ${experiences.map((e: {type: string}) => e.type).join(', ')}`,
    `  Exercise vals: ${exerciseValues.length > 0 ? exerciseValues.join(', ') : '(none found — author supplies)'}`,
    `  Files written: ${written.length > 0 ? written.map(p => path.basename(p)).join(', ') : '(all already present)'}`,
  ].join('\n');

  return { written, summary };
}

// ─── Internal helpers ──────────────────────────────────────────────────────────

/**
 * Locate the design-engine notebook in the run folder.
 * The design-engine writes `<topic-stem>.learning_design.json` (the CLI and the
 * dashboard both slug the topic line), so the filename is not fixed.  Prefer the
 * legacy fixed name for back-compat, then any *.learning_design.json file whose
 * contents parse as a LearningDesignNotebook (has `concept` + `htmls`).  The
 * harness artifact this module itself writes is named `learning_design.json`
 * (no stem) and is deliberately excluded.
 */
function findNotebookPath(runDir: string): string {
  const legacy = path.join(runDir, 'design.learning_design.json');
  if (fs.existsSync(legacy)) return legacy;

  const candidates = fs
    .readdirSync(runDir)
    .filter(f => f.endsWith('.learning_design.json') && f !== 'learning_design.json');

  // Prefer a file that actually looks like a notebook.
  for (const f of candidates) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(runDir, f), 'utf8'));
      if (j && typeof j.concept === 'string' && Array.isArray(j.htmls)) {
        return path.join(runDir, f);
      }
    } catch {
      /* not this one */
    }
  }

  if (candidates.length > 0) return path.join(runDir, candidates[0]!);

  throw new Error(
    `No design notebook (*.learning_design.json) found in ${runDir}. ` +
    `Run the design engine first to produce one.`
  );
}

/** Slugify a title for use as a stage_id / file prefix / asset id. */
function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}

/** camelCase identifier from a free-text representation name (capped, safe). */
function camelCase(s: string): string {
  const parts = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);
  if (parts.length === 0) return 'manipulative';
  const head = parts[0]!;
  const rest = parts.slice(1).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  const id = head + rest;
  // Ensure a valid JS identifier start.
  return /^[a-z]/.test(id) ? id : `m${id.charAt(0).toUpperCase()}${id.slice(1)}`;
}

function capitalizeFirst(s: string): string {
  const t = s.trim();
  return t.length === 0 ? t : t.charAt(0).toUpperCase() + t.slice(1);
}

/** A short, human-readable label for a misconception string. */
function shortMisconception(m: string): string {
  return (m.split('—')[0] ?? m).trim();
}

/**
 * Maps a notebook HTML role to the harness ExperienceType.
 * A `builds` HTML is context_model_work unless its `does` field implies
 * procedure application, in which case it's completion_practice.
 */
function roleToExperienceType(role: string, html: { does: string }): ExperienceType {
  if (role === 'opens') return 'context_model_work';
  if (role === 'lands') return 'completion_practice';
  // builds → heuristic
  const doesLower = html.does.toLowerCase();
  if (/practis|practice|complet|convert|apply|procedur|decompos|reconstruct|sum of|solve|compute|order|compare/.test(doesLower)) {
    return 'completion_practice';
  }
  return 'context_model_work';
}

interface ChosenRepresentation {
  /** Primary representation name (e.g. "100-square grid"). */
  name: string;
  /** Its mathematical/conceptual meaning, if the extraction stated one. */
  meaning: string;
  /** Primary + any secondary representations the design says to use. */
  all: Array<{ name: string; meaning: string }>;
}

/**
 * Pick the representation(s) the lesson should build, from the extraction's
 * representation_mapping.  Prefers entries marked "use", then "simplify", then
 * the first listed.  Falls back to a notebook-derived generic name — never a
 * fixed concept-specific default.
 */
function pickRepresentation(extraction: Extraction, notebook: LearningDesignNotebook): ChosenRepresentation {
  const mappings = extraction.representation_mapping ?? [];
  const use = (r: { should_learning_material_use_it?: string }) =>
    /use|simplif/i.test(r.should_learning_material_use_it ?? '');

  const chosen = mappings.filter(use);
  const list = (chosen.length > 0 ? chosen : mappings.slice(0, 1)).map(r => ({
    name: (r.source_representation ?? '').trim(),
    meaning: (r.mathematical_or_conceptual_meaning ?? '').trim(),
  })).filter(r => r.name.length > 0);

  if (list.length === 0) {
    const fallbackName = `${notebook.concept} model`;
    return {
      name: fallbackName,
      meaning: notebook.content.concept_strand.statements[0] ?? '',
      all: [{ name: fallbackName, meaning: notebook.content.concept_strand.statements[0] ?? '' }],
    };
  }

  return { name: list[0]!.name, meaning: list[0]!.meaning, all: list };
}

/** Derive a one-line description of what the learner physically does. */
function deriveLearnerAction(
  extraction: Extraction,
  notebook: LearningDesignNotebook,
  rep: ChosenRepresentation
): string {
  const action = (extraction.learner_actions_required ?? [])[0]?.learner_action?.trim();
  if (action) return action;
  const method = notebook.content.procedure_strand.method?.[0]?.trim();
  if (method) return method;
  return `interact with the ${rep.name} to work through "${notebook.objective}"`;
}

/** Parse a grade/class number from the source material; carried as metadata only. */
function deriveGrade(extraction: Extraction, notebook: LearningDesignNotebook): number {
  const haystacks = [
    extraction.input_topic_line,
    extraction.interpreted_learning_target?.target,
    notebook.source_topic_line,
    notebook.concept,
  ].filter((s): s is string => typeof s === 'string');
  for (const h of haystacks) {
    const m = h.match(/\b(?:grade|class|std|standard)\s*[-:]?\s*(\d{1,2})\b/i);
    if (m) {
      const g = Number(m[1]);
      if (g >= 1 && g <= 12) return g;
    }
  }
  // Not stated anywhere — 0 signals "unknown" without asserting a specific grade.
  return 0;
}

/**
 * Collect concrete example values (integers, decimals, or simple fractions)
 * from the fields of the source that carry worked/practice items.  Order-
 * preserving and deduped.  Returns strings so decimals and fractions survive.
 * May be empty for a topic whose source carries no numeric examples.
 */
function extractExerciseValues(extraction: Extraction, notebook: LearningDesignNotebook): string[] {
  const sources: string[] = [];
  for (const ex of extraction.textbook_examples_to_use ?? []) if (ex.example) sources.push(ex.example);
  for (const pe of extraction.practice_or_assessment_expectations ?? []) if (pe.expected_task_type) sources.push(pe.expected_task_type);
  for (const sl of extraction.scope_limits ?? []) if (sl.limit) sources.push(sl.limit);
  for (const cc of notebook.content.procedure_strand.cases_collapsed ?? []) if (cc.example) sources.push(cc.example);

  const seen = new Set<string>();
  const ordered: string[] = [];
  // Fractions (a/b), decimals (0.48), or integers (12345). Percentages captured as the number.
  const numRe = /-?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?/g;
  for (const text of sources) {
    for (const m of text.matchAll(numRe)) {
      const raw = m[0].replace(/\s+/g, '');
      // Skip bare page-ref-looking single/double digit integers ONLY when they
      // have no decimal/fraction and the source is a scope note — but we can't
      // tell reliably, so keep everything and let dedup + the cap bound noise.
      if (!seen.has(raw)) {
        seen.add(raw);
        ordered.push(raw);
      }
      if (ordered.length >= 12) break;
    }
    if (ordered.length >= 12) break;
  }
  return ordered.slice(0, 8);
}

/** Split exercise values across the practice phases (best-effort; may be short). */
function buildPracticeRampValues(values: readonly string[]): {
  guided: string[];
  faded: string[];
  independent: string[];
  exit: string[];
} {
  const v = [...values];
  return {
    guided:      v.slice(0, 2),
    faded:       v.slice(2, 4),
    independent: v.slice(4, 6),
    exit:        v.slice(6, 7),
  };
}

/** Descriptive number ranges for the harness LearningDesign (strings). */
function deriveNumberRanges(
  values: readonly string[],
  extraction: Extraction,
  notebook: LearningDesignNotebook
): LearningDesign['number_ranges'] {
  const doNotChange = (extraction.scope_limits ?? []).map(s => s.limit).filter(Boolean);
  if (values.length >= 3) {
    return {
      launch:         values.slice(0, 2).join(', '),
      early_practice: values.slice(2, 4).join(', ') || values.slice(0, 2).join(', '),
      later_fluency:  values.slice(4).join(', ') || values.slice(2).join(', '),
      do_not_change_facts: doNotChange,
    };
  }
  // No concrete values in the source — describe the range from the objective.
  const generic = `Items appropriate to "${notebook.objective}" (author selects concrete values).`;
  return {
    launch:         values[0] ?? generic,
    early_practice: generic,
    later_fluency:  generic,
    do_not_change_facts: doNotChange,
  };
}

/** Build a topic-neutral answer key from the source's worked examples. */
function buildAnswerKey(
  extraction: Extraction,
  values: readonly string[]
): Array<{ id: string; problem: string; answer: string; working: string }> {
  const examples = extraction.textbook_examples_to_use ?? [];
  if (examples.length > 0) {
    return examples.slice(0, 7).map((ex, i) => ({
      id: `Q${i + 1}`,
      problem: ex.example ?? '',
      answer: ex.what_it_teaches ?? '',
      working: ex.why_relevant ?? '',
    }));
  }
  // No worked examples — carry the bare example values so the author has anchors.
  return values.slice(0, 7).map((v, i) => ({
    id: `Q${i + 1}`,
    problem: v,
    answer: '',
    working: '',
  }));
}

/**
 * Build misconception repair texts for all misconceptions.  The English repair
 * is derived from the extraction's own remediation guidance where it matches,
 * else from the notebook misconception itself.  Hindi/Punjabi translation is
 * authoring work this deterministic bridge cannot do; a neutral vernacular
 * prompt is carried and the authoring agent (policy RULE 10) refines it.
 */
function buildMisconceptionRepairTexts(
  misconceptions: LearningDesignNotebook['misconceptions'],
  extraction: Extraction
): Array<{
  misconception_id: string;
  confronted_in: string;
  assessed_in: string;
  repair: { en: string; hi: string; pa: string };
}> {
  const risks = extraction.misconception_risks ?? [];
  return misconceptions.map((m, i) => {
    const matched = risks.find(r =>
      keywordOverlap(r.possible_misconception ?? '', m.misconception) >= 2
    );
    const en = (matched?.how_learning_material_should_address_it?.trim())
      || `Look again — "${shortMisconception(m.misconception)}". Name the specific error and check the underlying relation, not the surface pattern.`;
    return {
      misconception_id: `M${i + 1}`,
      confronted_in: m.confronted_in,
      assessed_in: m.assessed_in,
      // Neutral vernacular scaffold — the authoring agent writes the real
      // Hindi/Punjabi repair on screen (it authors trilingual content).
      repair: {
        en,
        hi: 'अपना उत्तर फिर से देखो। गलती कहाँ है, यह पहचानो और कारण जाँचो।',
        pa: 'ਆਪਣਾ ਉੱਤਰ ਦੁਬਾਰਾ ਦੇਖੋ। ਗਲਤੀ ਕਿੱਥੇ ਹੈ, ਇਹ ਪਛਾਣੋ ਅਤੇ ਕਾਰਨ ਜਾਂਚੋ।',
      },
    };
  });
}

/** Count shared lowercase word tokens (length ≥ 4) between two strings. */
function keywordOverlap(a: string, b: string): number {
  const toks = (s: string) => new Set(
    s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4)
  );
  const sa = toks(a);
  const sb = toks(b);
  let n = 0;
  for (const w of sa) if (sb.has(w)) n++;
  return n;
}

// ─── Glossary ────────────────────────────────────────────────────────────────

/** Shape: { entries: GlossaryEntry[] } — the controlled vocabulary table
 *  (techniques/20 §9).  hi/pa are left empty when not derivable; the authoring
 *  agent fills the on-screen vernacular and the English terms ride in
 *  approved_loanwords so the verifier permits them in vernacular strings. */
export interface GlossaryEntry {
  concept: string;
  en: string;
  hi: string;
  pa: string;
  kid_gloss: string;
  when_to_use: string;
}

export interface Glossary {
  stage_id: string;
  entries: GlossaryEntry[];
}

function buildGlossary(
  notebook: LearningDesignNotebook,
  extraction: Extraction
): Glossary & { approved_loanwords: string[] } {
  const stageId = slugify(notebook.concept);

  const entries: GlossaryEntry[] = [];
  const seen = new Set<string>();
  const push = (term: string, gloss: string) => {
    const t = term.trim();
    if (!t) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({
      concept: t,
      en: t,
      hi: '',
      pa: '',
      kid_gloss: gloss.trim() || t,
      when_to_use: 'From the screen that introduces this idea onward.',
    });
  };

  // The lesson's own concept is always a term.
  push(notebook.concept, notebook.content.concept_strand.statements[0] ?? notebook.concept);

  // Essential concepts from the extraction carry the child-facing gloss.
  for (const c of extraction.essential_concepts ?? []) {
    push(c.concept_name ?? '', c.child_facing_translation ?? c.role_in_learning_target ?? '');
  }

  // Approved loanwords = the controlled English terms (so the pure-vernacular
  // check in lesson-verify allows them inside hi/pa strings).
  const approvedLoanwords = entries.map(e => e.en.toLowerCase());

  return {
    stage_id: stageId,
    entries,
    approved_loanwords: approvedLoanwords,
  };
}
