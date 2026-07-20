/**
 * High-fidelity checkpoint rendering — turns a pipeline artifact into a real,
 * legible review page instead of a raw JSON/MD file a human has to parse by
 * eye. Every human checkpoint renders
 * through here (see .claude/skills/checkpoint-review/SKILL.md for the rule
 * this exists to enforce: never hand a reviewer a bare data file).
 *
 * Pure string-building only — no DOM, no server. generator/harness/
 * checkpoint-ui/server.ts hosts what this module produces and turns the
 * reviewer's click into a CheckpointDecision.
 *
 * TARGETED FEEDBACK: every reviewable unit (a misconception card, a practice-
 * ramp row, a file-purpose block, an answer-key row, a generated lesson in
 * Final Review, …) is wrapped via annoTarget() with a stable id + human
 * label. The inline script at the bottom of renderPage() adds a small 💬
 * button to each one; clicking it opens a popover, and Save appends
 * {target_id, target_label, comment} to an in-page array that gets
 * serialized into a hidden form field on submit. This is the "select an
 * element and leave feedback on it" capability from lavish-axi, reimplemented
 * offline-only and against a structured decision shape instead of freeform
 * DOM annotation (see the "why not use axi/lavish-axi" discussion this was
 * built in response to: lavish-axi's own CDN styling fallback and generic
 * annotation model don't fit this repo's offline constraint or its need for
 * a specific, parseable decision rather than freeform commentary to
 * interpret).
 *
 * All untrusted content (anything an LLM authored — spec/design/research
 * text, misconception copy, etc.) goes through escapeHtml() before
 * interpolation. This is locally-run content, not a real attack surface, but
 * an LLM output containing a stray "</textarea>" or "<script>" would still
 * break the page's own form — escaping is correctness, not just hygiene.
 */
import type {
  PedagogySpec, LearningDesign, ResearchBrief, ExperiencePlan, QaReport,
  PmewQuestionSlate, ManipulativeDesignBrief, QualityScorecard, QualityArea,
  AssetProductionPlan, LessonManipulativeCandidate,
} from '../types.ts';

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const e = escapeHtml;

/** Wraps a reviewable content block so the reviewer can attach feedback to it specifically. innerHtml must already be escaped by the caller where it contains untrusted content. */
export function annoTarget(id: string, label: string, innerHtml: string): string {
  return `<div class="anno" data-anno-id="${e(id)}" data-anno-label="${e(label)}">
    <button type="button" class="anno-btn" title="Add feedback on: ${e(label)}">💬</button>
    ${innerHtml}
  </div>`;
}

const ANNOTATION_SCRIPT = `
<script>
(function() {
  var annotations = [];
  var openPopover = null;

  function closePopover() {
    if (openPopover) { openPopover.remove(); openPopover = null; }
  }

  function esc(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  function syncHiddenField() {
    var field = document.getElementById('annotations-field');
    if (field) field.value = JSON.stringify(annotations);
  }

  function renderSummary() {
    var el = document.getElementById('feedback-summary');
    if (!el) return;
    if (!annotations.length) { el.innerHTML = ''; return; }
    el.innerHTML = '<strong>' + annotations.length + ' targeted feedback item(s):</strong><ul>' +
      annotations.map(function(a, i) {
        return '<li>[' + esc(a.target_label) + '] ' + esc(a.comment) +
          ' <a href="#" data-remove="' + i + '">(remove)</a></li>';
      }).join('') + '</ul>';
    Array.prototype.forEach.call(el.querySelectorAll('[data-remove]'), function(link) {
      link.addEventListener('click', function(ev) {
        ev.preventDefault();
        var idx = parseInt(link.getAttribute('data-remove'), 10);
        var targetId = annotations[idx].target_id;
        annotations.splice(idx, 1);
        var stillHas = annotations.some(function(a) { return a.target_id === targetId; });
        if (!stillHas) {
          var host = document.querySelector('[data-anno-id="' + CSS.escape(targetId) + '"]');
          if (host) host.classList.remove('has-feedback');
        }
        renderSummary();
        syncHiddenField();
      });
    });
  }

  document.addEventListener('click', function(ev) {
    var btn = ev.target.closest ? ev.target.closest('.anno-btn') : null;
    if (!btn) {
      if (openPopover && (!ev.target.closest || !ev.target.closest('.anno-popover'))) closePopover();
      return;
    }
    ev.preventDefault();
    closePopover();
    var host = btn.closest('.anno');
    var id = host.getAttribute('data-anno-id');
    var label = host.getAttribute('data-anno-label');
    var pop = document.createElement('div');
    pop.className = 'anno-popover';
    pop.innerHTML = '<div class="anno-popover-label">Feedback on: <strong>' + esc(label) + '</strong></div>' +
      '<textarea rows="3" placeholder="What should change here?"></textarea>' +
      '<div class="row"><button type="button" class="cancel">Cancel</button><button type="button" class="save">Save</button></div>';
    host.appendChild(pop);
    openPopover = pop;
    var textarea = pop.querySelector('textarea');
    textarea.focus();
    pop.querySelector('.cancel').addEventListener('click', closePopover);
    pop.querySelector('.save').addEventListener('click', function() {
      var comment = textarea.value.trim();
      if (comment) {
        annotations.push({ target_id: id, target_label: label, comment: comment });
        host.classList.add('has-feedback');
        renderSummary();
        syncHiddenField();
      }
      closePopover();
    });
  });

  // Exposed for renderLessonReview()'s iframe element-picker (a click target
  // there isn't a pre-rendered .anno div — it's discovered at runtime inside
  // an iframe's contentDocument) to feed the SAME annotations array/hidden
  // field every other checkpoint page already submits through.
  window.addAnnotationFromPicker = function(targetId, targetLabel, comment) {
    annotations.push({ target_id: targetId, target_label: targetLabel, comment: comment });
    renderSummary();
    syncHiddenField();
  };
})();
</script>`;

/** Shared page shell: header, styling, targeted-feedback script, and the Approve/Abort decision form. */
export function renderPage(opts: {
  title: string;
  subtitle: string;
  body: string;
  /** Extra <form> fields (e.g. radio candidate picks) inserted above the notes textarea. Raw HTML — caller must escape. */
  decisionFields?: string;
  interactive: boolean; // false when this is a static save-to-disk-only artifact (no live server behind it)
}): string {
  const form = opts.interactive ? `
    <form id="decision-form" method="POST" action="/submit">
      ${opts.decisionFields ?? ''}
      <input type="hidden" name="annotations" id="annotations-field" value="[]">
      <div id="feedback-summary"></div>
      <label class="field">
        <span>General notes (optional — for anything not tied to one section above)</span>
        <textarea name="notes" rows="3" placeholder="Anything else the agent should know…"></textarea>
      </label>
      <div class="actions">
        <button type="submit" name="action" value="approve" class="btn btn-approve">Approve &amp; Continue</button>
        <button type="submit" name="action" value="abort" class="btn btn-abort">Abort</button>
      </div>
    </form>
    <p class="hint">Click 💬 on any section to leave feedback tied to that specific part. To edit content directly, edit the underlying JSON file on disk, save it, then click Approve — this page re-reads it before continuing.</p>
    ${ANNOTATION_SCRIPT}
  ` : `<p class="hint">Static copy — this run was auto-approved (--yes). Saved for the record.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${e(opts.title)} — Checkpoint Review</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, Segoe UI, Roboto, sans-serif; margin: 0; background: #f6f7fb; color: #1a1a2e; }
  header { background: #1a1a2e; color: #fff; padding: 1.5rem 2rem; }
  header h1 { margin: 0 0 0.25rem; font-size: 1.4rem; }
  header p { margin: 0; opacity: 0.75; font-size: 0.95rem; }
  main { max-width: 920px; margin: 0 auto; padding: 1.5rem 2rem 4rem; }
  section.card { background: #fff; border-radius: 10px; padding: 1.25rem 1.5rem; margin-bottom: 1.25rem; box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
  section.card h2 { margin-top: 0; font-size: 1.05rem; color: #4338ca; }
  section.card h3 { font-size: 0.95rem; margin-bottom: 0.35rem; }
  .goal { font-style: italic; color: #374151; border-left: 3px solid #4338ca; padding-left: 0.75rem; }
  .pill { display: inline-block; background: #eef2ff; color: #4338ca; border-radius: 999px; padding: 0.15rem 0.6rem; font-size: 0.8rem; margin: 0.15rem 0.25rem 0.15rem 0; }
  .pill.warn { background: #fef3c7; color: #92400e; }
  .pill.bad { background: #fee2e2; color: #991b1b; }
  .pill.good { background: #dcfce7; color: #166534; }
  table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
  td, th { text-align: left; padding: 0.4rem 0.5rem; border-bottom: 1px solid #eee; vertical-align: top; }
  ul.tight { margin: 0.25rem 0; padding-left: 1.2rem; }
  ul.tight li { margin-bottom: 0.15rem; }
  code.src { font-size: 0.8rem; color: #4b5563; word-break: break-all; }
  form { background: #fff; border-radius: 10px; padding: 1.25rem 1.5rem; box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
  .field { display: block; margin-bottom: 0.75rem; }
  .field span { display: block; font-size: 0.85rem; color: #4b5563; margin-bottom: 0.25rem; }
  textarea, input[type=text] { width: 100%; font-family: inherit; font-size: 0.9rem; padding: 0.5rem; border: 1px solid #d1d5db; border-radius: 6px; }
  .actions { display: flex; gap: 0.75rem; margin-top: 0.75rem; }
  .btn { border: none; border-radius: 6px; padding: 0.6rem 1.1rem; font-size: 0.9rem; cursor: pointer; }
  .btn-approve { background: #4338ca; color: #fff; }
  .btn-abort { background: #fee2e2; color: #991b1b; }
  .hint { color: #6b7280; font-size: 0.85rem; }
  /* 480px matches the engine's real target viewport (960x540, see render-state.ts) —
     360px was too short and squeezed build_quantity's grid + place-value bridge + controls. */
  .preview-frame { width: 100%; height: 480px; border: 1px solid #e5e7eb; border-radius: 6px; background: #fff; }
  .candidate-header { display: flex; justify-content: space-between; align-items: baseline; }
  .eng-spec { margin-top: 0.75rem; border: 1px solid #e5e7eb; border-radius: 6px; padding: 0.5rem 0.75rem; background: #f9fafb; }
  .eng-spec summary { cursor: pointer; font-size: 0.85rem; font-weight: 600; color: #4338ca; }
  .eng-spec-body { margin-top: 0.5rem; }
  .eng-spec-label { font-size: 0.75rem; font-weight: 600; color: #6b7280; text-transform: uppercase; margin: 0.5rem 0 0.25rem; }
  .eng-spec-table { width: 100%; border-collapse: collapse; font-size: 0.82rem; margin-bottom: 0.25rem; }
  .eng-spec-table th, .eng-spec-table td { text-align: left; padding: 0.25rem 0.4rem; border-bottom: 1px solid #eee; vertical-align: top; }
  .eng-spec-list { margin: 0 0 0 1.1rem; padding: 0; font-size: 0.85rem; }
  .eng-spec-list li { margin-bottom: 0.5rem; }
  .spec-rule { color: #4b5563; font-size: 0.8rem; margin-left: 0.1rem; }
  .anno { position: relative; padding: 0.25rem 2.25rem 0.25rem 0.25rem; border-radius: 6px; transition: background 0.15s; }
  .anno.has-feedback { background: #fffbeb; outline: 1px dashed #f59e0b; }
  .anno-btn { position: absolute; top: 0.15rem; right: 0.15rem; background: #fff; border: 1px solid #e5e7eb; border-radius: 999px; width: 1.75rem; height: 1.75rem; cursor: pointer; font-size: 0.9rem; line-height: 1; opacity: 0.5; }
  .anno-btn:hover, .anno.has-feedback .anno-btn { opacity: 1; }
  .anno-popover { position: absolute; z-index: 20; top: 2rem; right: 0; width: 280px; background: #fff; border: 1px solid #d1d5db; border-radius: 8px; box-shadow: 0 4px 16px rgba(0,0,0,0.18); padding: 0.75rem; }
  .anno-popover-label { font-size: 0.8rem; color: #6b7280; margin-bottom: 0.35rem; }
  .anno-popover textarea { width: 100%; font-size: 0.85rem; }
  .anno-popover .row { display: flex; gap: 0.5rem; margin-top: 0.5rem; justify-content: flex-end; }
  .anno-popover button { font-size: 0.8rem; padding: 0.3rem 0.6rem; border-radius: 6px; border: none; cursor: pointer; }
  .anno-popover .save { background: #4338ca; color: #fff; }
  .anno-popover .cancel { background: #f3f4f6; }
  #feedback-summary { font-size: 0.85rem; color: #374151; margin: 0.5rem 0; }
  #feedback-summary ul { padding-left: 1.1rem; }
  #feedback-summary a { color: #991b1b; }
</style>
</head>
<body>
<header>
  <h1>${e(opts.title)}</h1>
  <p>${e(opts.subtitle)}</p>
</header>
<main>
${opts.body}
${form}
</main>
</body>
</html>`;
}

/**
 * Fixed, code-owned label text for the confidence tier — never something a
 * prompt or model phrases itself, the same discipline c3-pedagogy-semantic's
 * applySeverityCap and c5-visual's applyVisualSeverityCap already apply to
 * severity. A human must be able to tell "book-verified" from "model
 * estimate" at a glance, not by noticing a section is merely absent.
 */
export function curriculumSourceLabel(brief: ResearchBrief): { text: string; pillClass: 'good' | 'warn' } {
  return brief.curriculum_source === 'pdf_provided'
    ? { text: 'BOOK-VERIFIED — extracted from the supplied textbook PDF', pillClass: 'good' }
    : { text: 'NOT BOOK-VERIFIED — model estimate, needs human confirmation', pillClass: 'warn' };
}

function renderCurriculumGroundingSection(brief: ResearchBrief): string {
  const label = curriculumSourceLabel(brief);
  const banner = `<p class="pill ${label.pillClass}" style="display:block;margin-bottom:0.75rem">${e(label.text)}</p>`;

  if (brief.curriculum_source !== 'pdf_provided') {
    return `<section class="card">
      <h2>Curriculum grounding</h2>
      ${banner}
      <p>No textbook PDF was supplied for this run — the number range, teaching sequence, and any
      "book facts" used downstream are the model's own pedagogically-reasonable estimate, not verified
      against an actual book. Review them with that in mind.</p>
    </section>`;
  }

  const br = brief.book_reference;
  const range = brief.taught_number_range;
  const questions = brief.exercise_questions ?? [];
  const facts = brief.do_not_change_facts ?? [];

  return `<section class="card">
    <h2>Curriculum grounding</h2>
    ${banner}
    ${annoTarget('book_reference', 'book reference', `
      <p><strong>Book:</strong> ${e(br?.board ?? '(unknown)')}, Grade ${br?.grade ?? '?'}, "${e(br?.chapter_title ?? '(unknown)')}" — ${e(br?.stage_label ?? '')}</p>
      <p><strong>Pages used:</strong> ${e(br?.pages_used ?? '?')}</p>
      ${brief.pdf_extraction_notes ? `<p><strong>Extraction notes:</strong> ${e(brief.pdf_extraction_notes)}</p>` : ''}
    `)}
    ${annoTarget('taught_number_range', 'taught number range', `
      <table>
        <tr><td style="width:30%"><span class="pill">launch</span></td><td>${e(range?.launch ?? '?')}</td></tr>
        <tr><td><span class="pill">early practice</span></td><td>${e(range?.early_practice ?? '?')}</td></tr>
        <tr><td><span class="pill">fluency</span></td><td>${e(range?.fluency ?? '?')}</td></tr>
      </table>
    `)}
    ${(brief.teaching_sequence ?? []).length ? annoTarget('teaching_sequence', 'teaching sequence', `
      <p>${(brief.teaching_sequence ?? []).map(e).join(' &rarr; ')}</p>
    `) : ''}
    ${facts.length ? annoTarget('do_not_change_facts', 'do-not-change facts', `
      <ul class="tight">${facts.map(f => `<li>${e(f)}</li>`).join('')}</ul>
    `) : ''}
  </section>
  <section class="card">
    <h2>Exercise questions from the book (${questions.length})</h2>
    ${questions.length === 0
      ? '<p class="pill warn">None extracted</p>'
      : questions.map((q, i) => annoTarget(`exercise_question:${i}`, `exercise question ${i + 1}`, `
          <div style="margin-bottom:0.75rem">
            <p>${e(q.problem)} <span class="pill">p.${e(q.page_ref)}</span></p>
            ${q.answer ? `<p><strong>Answer:</strong> ${e(q.answer)}</p>` : ''}
          </div>`)).join('')}
  </section>`;
}

export function renderResearchReview(brief: ResearchBrief, inputGrade?: number): string {
  const gradeMismatch = inputGrade !== undefined && brief.book_reference && brief.book_reference.grade !== inputGrade
    ? `<p class="pill warn" style="display:block;margin-bottom:0.75rem">
        GRADE MISMATCH — the run was set up for Grade ${inputGrade}, but the supplied textbook is
        Grade ${brief.book_reference.grade} ("${e(brief.book_reference.chapter_title)}"). All downstream
        grounding (number range, teaching sequence, misconception search) below used the BOOK's grade
        (${brief.book_reference.grade}), not the typed-in grade. Confirm this is the book you intended.
      </p>`
    : '';
  const misconceptions = brief.target_misconceptions.length === 0
    ? annoTarget('misconceptions', 'target misconceptions (empty)',
        `<p class="pill warn">No misconception targeted</p><p>${e(brief.no_misconception_reason ?? '(no reason given)')}</p>`)
    : brief.target_misconceptions.map(m => annoTarget(`misconception:${m.misconception_id}`, m.name, `
      <div style="margin-bottom:1rem">
        <h3>${e(m.name)} <span class="pill">${e(m.misconception_id)}</span></h3>
        <p><strong>Wrong rule:</strong> ${e(m.wrong_rule)}</p>
        <p><strong>Why students hold it:</strong> ${e(m.why_students_hold_it)}</p>
        <p><strong>Diagnostic:</strong> ${e(m.diagnostic_item)}</p>
        <p><strong>Refutation:</strong> ${e(m.refutation)}</p>
        <p><strong>Sources:</strong></p>
        <ul class="tight">${m.sources.map(s => `<li><code class="src">${e(s)}</code></li>`).join('') || '<li>(bank entry, previously approved — no external source recorded)</li>'}</ul>
      </div>`)).join('');

  // Saving fresh research into the permanent bank is a SEPARATE, more
  // consequential decision than approving it for this one lesson — it
  // affects every future lesson on this topic, not just this run. It used
  // to happen automatically the moment this checkpoint was approved,
  // silently bundling two different decisions into one click. Now it's an
  // explicit choice, defaulting to "yes" (the old behavior) but overridable.
  const showBankPromotion = brief.source === 'fresh_research' && brief.target_misconceptions.length > 0;
  const decisionFields = showBankPromotion
    ? `<label class="field" style="display:flex;align-items:flex-start;gap:0.5rem">
        <input type="checkbox" name="save_to_bank" value="yes" checked style="margin-top:0.2rem">
        <span>Save ${brief.target_misconceptions.length} misconception(s) above into the permanent bank, so future lessons on "${e(brief.topic)}" reuse this research for free instead of researching again. Uncheck if this research shouldn't become the standing answer for this topic yet.</span>
      </label>`
    : undefined;

  return renderPage({
    title: `Research Review — ${brief.topic}`,
    subtitle: `Source: ${brief.source === 'bank_cache' ? 'reused from the approved local bank (free)' : 'fresh web research this run'}`,
    body: `
      ${gradeMismatch}
      ${renderCurriculumGroundingSection(brief)}
      <section class="card">
        <h2>Research notes</h2>
        ${annoTarget('research_notes', 'research notes', `<p>${e(brief.research_notes)}</p>`)}
      </section>
      <section class="card">
        <h2>Target misconceptions (${brief.target_misconceptions.length})</h2>
        ${misconceptions}
      </section>
    `,
    decisionFields,
    interactive: true,
  });
}

export function renderSpecReview(spec: PedagogySpec): string {
  return renderPage({
    title: `Spec Review — ${spec.stage_id}`,
    subtitle: 'Pedagogy spec — the human-reviewed source of truth for this stage.',
    body: `
      <section class="card">
        <h2>L0 goal (transfer)</h2>
        ${annoTarget('L0_goal', 'L0 transfer goal', `<p class="goal">${e(spec.L0_goal)}</p>`)}
      </section>
      <section class="card">
        <h2>Concept &amp; evidence</h2>
        ${annoTarget('concept_claim', 'concept claim', `<p><strong>Concept claim:</strong> ${e(spec.concept_claim)}</p>`)}
        ${annoTarget('evidence_claim', 'evidence claim', `<p><strong>Evidence claim:</strong> ${e(spec.evidence_claim)}</p>`)}
        <p><strong>Representation:</strong> ${e(spec.representation)}</p>
        <p><strong>Cognitive load notes:</strong> ${e(spec.cognitive_load_notes)}</p>
      </section>
      <section class="card">
        <h2>Target misconceptions (${spec.target_misconceptions.length})</h2>
        ${spec.target_misconceptions.length === 0 ? '<p class="pill warn">None targeted this stage</p>' :
          spec.target_misconceptions.map(m => annoTarget(`misconception:${m.misconception_id}`, m.name, `
            <div style="margin-bottom:0.75rem">
              <h3>${e(m.name)} <span class="pill">${e(m.misconception_id)}</span></h3>
              <p><strong>Wrong rule:</strong> ${e(m.wrong_rule)}</p>
              <p><strong>Refutation summary:</strong> ${e(m.refutation_summary)}</p>
            </div>`)).join('')}
      </section>
      <section class="card">
        <h2>Answer key (${spec.answer_key.length} item(s))</h2>
        <table>
          <tr><th>Problem</th><th>Answer</th><th>Working</th></tr>
          ${spec.answer_key.map(a => `<tr><td>${e(a.problem)}</td><td><strong>${e(a.answer)}</strong></td><td>${e(a.working)}</td></tr>`).join('')}
        </table>
        ${annoTarget('answer_key', 'answer key (whole table)', '<p class="hint" style="margin:0.5rem 0 0">Feedback on the answer key overall goes here — flag a specific row by problem text in the comment.</p>')}
      </section>
    `,
    interactive: true,
  });
}

export function renderDesignReview(design: LearningDesign): string {
  return renderPage({
    title: `Design Review — ${design.stage_id}`,
    subtitle: 'Learning design brief — the design-time layer bridging spec to storyboard.',
    body: `
      <section class="card">
        <h2>Learning objective</h2>
        ${annoTarget('learning_objective', 'learning objective', `<p class="goal">${e(design.learning_objective)}</p>`)}
        <p><strong>Board/book alignment:</strong> ${e(design.board_book_alignment)}</p>
      </section>
      <section class="card">
        <h2>What's new / hard / confusable</h2>
        ${annoTarget('problem_statement', 'problem statement (new/hard/confusable)', `
          <p><strong>New:</strong> ${e(design.problem_statement.new)}</p>
          <p><strong>Hard:</strong> ${e(design.problem_statement.hard)}</p>
          <p><strong>Easy to confuse:</strong> ${e(design.problem_statement.easy_to_confuse)}</p>
        `)}
      </section>
      <section class="card">
        <h2>Explanation sequence</h2>
        ${annoTarget('explanation_sequence', 'explanation sequence', `
          <ol>${design.explanation_sequence.map(s => `<li>${e(s)}</li>`).join('')}</ol>
          <p><strong>Cognitive load plan:</strong> ${e(design.cognitive_load_plan)}</p>
        `)}
      </section>
      <section class="card">
        <h2>Practice ramp</h2>
        ${design.practice_ramp.map(p => annoTarget(`practice_ramp:${p.phase}`, `practice ramp — ${p.phase}`, `
          <table><tr><td style="width:30%"><span class="pill">${e(p.phase)}</span> ${p.item_count} item(s)</td><td>${e(p.description)}</td></tr></table>
        `)).join('')}
      </section>
      <section class="card">
        <h2>Expected misconceptions live signal</h2>
        ${design.expected_misconceptions.length === 0 ? '<p class="pill warn">None</p>' :
          design.expected_misconceptions.map(m => annoTarget(`expected_misconception:${m.misconception_id}`, `live signal — ${m.name}`,
            `<p><strong>${e(m.name)}</strong> (${e(m.misconception_id)}) — ${e(m.live_signal)}</p>`)).join('')}
      </section>
      <section class="card">
        <h2>File purposes (${design.file_purposes.length})</h2>
        ${design.file_purposes.map(f => annoTarget(`file_purpose:${f.experience_type}`, `file purpose — ${f.experience_type}`, `
          <div style="margin-bottom:0.75rem">
            <h3>${e(f.experience_type)}</h3>
            <p>${e(f.purpose)}</p>
            ${f.must_teach.length ? `<p><strong>Must teach:</strong></p><ul class="tight">${f.must_teach.map(t => `<li>${e(t)}</li>`).join('')}</ul>` : ''}
            ${f.must_not.length ? `<p><strong>Must not:</strong></p><ul class="tight">${f.must_not.map(t => `<li>${e(t)}</li>`).join('')}</ul>` : ''}
          </div>`)).join('')}
      </section>
      <section class="card">
        <h2>File count decision</h2>
        ${annoTarget('file_count_decision', 'file count decision', `
          <p><span class="pill">${design.file_count_decision.chosen_count} files</span> ${e(design.file_count_decision.rubric_condition)}</p>
          <ul class="tight">${design.file_count_decision.reasons.map(r => `<li>${e(r)}</li>`).join('')}</ul>
        `)}
      </section>
    `,
    interactive: true,
  });
}

export interface FinalReviewExperience {
  type: string;
  htmlFileName: string;
  qaReport: QaReport | null;
}

export function renderFinalReview(stageId: string, plan: ExperiencePlan, experiences: FinalReviewExperience[]): string {
  const rows = experiences.map(exp => {
    const shipEligible = exp.qaReport?.ship_eligible ?? false;
    const badge = shipEligible ? '<span class="pill good">ship-eligible</span>' : '<span class="pill bad">needs human fix</span>';
    const blockedBy = exp.qaReport?.blocked_by?.length ? `<span class="pill warn">blocked by: ${exp.qaReport.blocked_by.map(e).join(', ')}</span>` : '';
    // This page is saved one directory below the generated lesson files
    // (runDir/checkpoints/final-review.html vs runDir/<file>.html) — the
    // relative path from here to a sibling lesson file needs "../".
    const relHref = `../${exp.htmlFileName}`;
    return annoTarget(`experience:${exp.type}`, exp.type, `
      <section class="card">
        <div class="candidate-header">
          <h2>${e(exp.type)} ${badge}</h2>
          <a href="${e(relHref)}" target="_blank">Open ${e(exp.htmlFileName)}</a>
        </div>
        ${blockedBy}
        <iframe class="preview-frame" src="${e(relHref)}" loading="lazy"></iframe>
      </section>`);
  }).join('');

  return renderPage({
    title: `Final Review — ${stageId}`,
    subtitle: `${plan.file_count} experience file(s). Review each rendered lesson below before shipping — click 💬 on a lesson to flag it.`,
    body: rows,
    interactive: true,
  });
}

/**
 * The manipulative-pick checkpoint (S2.75). Radios live inside `decisionFields`
 * (i.e. inside the actual <form>), NOT `body` — `body` renders before the
 * form tag opens, so any <input> there would never be submitted. The 💬
 * feedback buttons still work regardless of which one a card lives in,
 * since annoTarget's script finds elements by id, not by form membership.
 *
 * previewsById maps candidate_id -> full standalone HTML (from
 * candidate-fixture.ts) or null when no live preview exists yet — a null
 * renders an honest "nothing built yet" note, never a broken iframe.
 *
 * Everything shown to the reviewer is plain, everyday English — no jargon
 * (see s2_75-divergent-maker.agent.ts's prompt for the content-generation
 * side of this rule). noveltyLabel()/groundingBadge() translate the two
 * fields that are otherwise inherently technical: the raw novelty enum, and
 * grounded_in (an internal citation string never meant for a reviewer to
 * read verbatim — only whether it's grounded or an untested new idea matters
 * to them).
 */
function noveltyLabel(novelty: 'conservative' | 'moderate' | 'bold'): string {
  return { conservative: 'Familiar approach', moderate: 'A bit different', bold: 'Brand new idea' }[novelty];
}

function groundingBadge(groundedIn: string): string {
  const isUntested = /not tested before|not grounded|speculative|my own (idea|extension)|untested/i.test(groundedIn);
  return isUntested
    ? '<span class="pill warn">New idea — not tried before</span>'
    : '<span class="pill good">Fits what this lesson is already trying to teach</span>';
}

/**
 * Renders the engineering spec (state_model/interaction_logic/assets_used)
 * a reviewer needs to judge whether a candidate is actually well-engineered,
 * not just well-written. Additive to the plain-English summary/rationale
 * above it in the card — this is the part a reviewer with some technical
 * sense can use to catch a hand-waved mechanic before it gets built.
 */
function engineeringSpecBlock(c: LessonManipulativeCandidate): string {
  const stateRows = c.state_model.map((v: { name: string; type: string; meaning: string }) =>
    `<tr><td><code>${e(v.name)}</code></td><td>${e(v.type)}</td><td>${e(v.meaning)}</td></tr>`
  ).join('');

  const logicItems = c.interaction_logic.map((step: { student_action: string; state_update: string; screen_consequence: string }) => `
    <li>
      <strong>${e(step.student_action)}</strong>
      <div class="spec-rule">state update: ${e(step.state_update)}</div>
      <div class="spec-rule">on screen: ${e(step.screen_consequence)}</div>
    </li>`).join('');

  const assetRows = (c.assets_used ?? []).map((a: { asset_id: string; kind: string; positioned_by: string }) =>
    `<tr><td><code>${e(a.asset_id)}</code></td><td>${e(a.kind)}</td><td>${e(a.positioned_by)}</td></tr>`
  ).join('');

  return `
    <details class="eng-spec">
      <summary>Engineering spec — state model &amp; interaction logic</summary>
      <div class="eng-spec-body">
        <p class="eng-spec-label">State model</p>
        <table class="eng-spec-table"><thead><tr><th>variable</th><th>type</th><th>meaning</th></tr></thead>
          <tbody>${stateRows}</tbody></table>
        <p class="eng-spec-label">Interaction logic</p>
        <ol class="eng-spec-list">${logicItems}</ol>
        ${assetRows ? `
        <p class="eng-spec-label">Assets used</p>
        <table class="eng-spec-table"><thead><tr><th>asset</th><th>kind</th><th>positioned by</th></tr></thead>
          <tbody>${assetRows}</tbody></table>` : ''}
      </div>
    </details>`;
}

function autoPickCandidate(
  slate: PmewQuestionSlate,
  _humanChoices: Record<string, unknown>,
  previewsById: Record<string, string | null>
): { id: string; reason: string } {
  const surviving = slate.candidates.find(candidate => slate.surviving_candidate_ids.includes(candidate.id));
  if (!surviving) throw new Error('No surviving manipulative candidates.');
  const hasPreview = previewsById[surviving.id] ? ' It has a playable preview.' : '';
  return { id: surviving.id, reason: `First surviving candidate in the reviewed slate.${hasPreview}` };
}

export function renderManipulativePickReview(
  slate: PmewQuestionSlate,
  previewsById: Record<string, string | null>
): string {
  const survivingSet = new Set(slate.surviving_candidate_ids);
  let autoPickBanner = '';
  try {
    const auto = autoPickCandidate(slate, {}, previewsById);
    autoPickBanner = `
      <section class="card" style="border: 2px solid var(--accent); background: #faf5ff;">
        <h2 style="color: var(--accent); margin-bottom: 0.5rem;">Auto-selected: ${e(auto.id)}</h2>
        <p style="margin: 0; font-weight: 500;"><strong>Reason:</strong> ${e(auto.reason)}</p>
      </section>`;
  } catch (err) {
    // If no survivors, autoPickCandidate throws, just ignore and let the UI show empty/errors.
  }

  const cards = slate.candidates.map(c => {
    const survived = survivingSet.has(c.id);
    const preview = previewsById[c.id] ?? null;
    const statusPill = survived
      ? '<span class="pill good">passed basic checks</span>'
      : '<span class="pill bad">failed basic checks — cannot be picked</span>';
    const failReasons = !survived
      ? (slate.validity_floor_results.find(r => r.candidate_id === c.id)?.checks.filter(ch => !ch.passed).map(ch => ch.reason).join(' ') ?? '')
      : '';
    const radio = survived
      ? `<label style="display:block;margin:0.5rem 0 0"><input type="radio" name="chosen_candidate_id" value="${e(c.id)}" required> Pick this idea</label>`
      : '';
    const previewBlock = preview
      ? `<iframe class="preview-frame" srcdoc="${e(preview)}" loading="lazy"></iframe>`
      : `<p class="hint">${c.origin === 'new_component'
          ? 'No preview yet — this idea needs a brand-new piece of the tool to be built before it can be shown or used.'
          : 'No preview available for this one yet.'}</p>`;
    return annoTarget(`candidate:${c.id}`, c.representation, `
      <section class="card">
        <div class="candidate-header">
          <h2>${e(c.representation)}</h2>
          <span>${statusPill} <span class="pill">${e(noveltyLabel(c.novelty))}</span></span>
        </div>
        <p>${e(c.summary)}</p>
        <p><strong>Why this could work:</strong> ${e(c.pedagogical_rationale)}</p>
        <p>${groundingBadge(c.grounded_in)}</p>
        ${previewBlock}
        ${annoTarget(`candidate:${c.id}:engineering-spec`, `${c.representation} — engineering spec`, engineeringSpecBlock(c))}
        ${!survived ? `<p class="pill bad" style="display:block;margin-top:0.5rem">${e(failReasons)}</p>` : ''}
        ${radio}
      </section>`);
  }).join('');

  return renderPage({
    title: `Pick the Activity — ${slate.stage_id}`,
    subtitle: `${slate.candidates.length} idea(s) were generated for the main hands-on activity in this lesson. ${slate.surviving_candidate_ids.length} passed the basic checks below — pick your favorite.`,
    body: autoPickBanner + '<p class="hint">Ideas that failed a basic check (below) cannot be picked — fix the idea and regenerate instead of overriding here.</p>',
    decisionFields: cards,
    interactive: true,
  });
}

export function renderAssetProductionReview(plan: AssetProductionPlan, spriteDebugById: Record<string, string>): string {
  const assets = plan.assets.map(a => {
    let previewHtml = '';
    if (a.decision === 'svg' && a.svg_markup) {
      previewHtml = `<div style="background:#f1f5f9; padding: 1rem; border-radius: 8px;">${a.svg_markup}</div>`;
    } else if (a.decision.startsWith('image') && spriteDebugById[a.asset_id]) {
      previewHtml = `<div style="background:#f1f5f9; padding: 1rem; border-radius: 8px;"><img src="${e(spriteDebugById[a.asset_id])}" style="max-width: 100%; height: auto;" /></div>`;
    }

    return annoTarget(`asset:${a.asset_id}`, a.asset_id, `
      <section class="card">
        <h3>${e(a.asset_id)}</h3>
        <p><strong>Decision:</strong> <span class="pill">${e(a.decision)}</span></p>
        <p><strong>Rationale:</strong> ${e(a.rationale)}</p>
        ${a.step_calibration ? `<p><strong>Step calibration:</strong> ${e(a.step_calibration)}</p>` : ''}
        ${a.sprite_prompt ? `<p><strong>Prompt:</strong> ${e(a.sprite_prompt)}</p>` : ''}
        ${previewHtml}
      </section>
    `);
  }).join('');

  return renderPage({
    title: 'Asset Production Review',
    subtitle: 'Review the decisions and generated assets for this activity.',
    body: assets || '<p>No contextual assets needed for this activity.</p>',
    interactive: true,
  });
}

export function renderAssetReview(brief: ManipulativeDesignBrief): string {
  const statusPill = brief.component_status === 'existing'
    ? '<span class="pill good">ready to use as-is</span>'
    : brief.component_status === 'needs_new_pmew_rung'
      ? '<span class="pill warn">needs a small addition to an existing tool first</span>'
      : '<span class="pill bad">needs a brand-new tool built first</span>';

  return renderPage({
    title: `Asset Review — ${brief.stage_id}`,
    subtitle: `Chosen activity: ${brief.component_name}`,
    body: `
      <section class="card">
        <h2>Status</h2>
        ${annoTarget('component_status', 'component status', `<p>${statusPill}</p>`)}
      </section>
      <section class="card">
        <h2>How each lesson file uses it</h2>
        ${brief.per_experience_interaction_mode.map(m => annoTarget(`interaction_mode:${m.experience_type}`, `interaction mode — ${m.experience_type}`, `
          <div style="margin-bottom:0.75rem">
            <h3>${e(m.experience_type)}</h3>
            <p><strong>${e(m.mode)}</strong> — ${e(m.rationale)}</p>
          </div>`)).join('')}
      </section>
      <section class="card">
        <h2>What needs to be made (${brief.asset_manifest.length} item(s))</h2>
        ${brief.asset_manifest.map(a => annoTarget(`asset:${a.asset_id}`, a.asset_id, `
          <div style="margin-bottom:0.5rem">
            <span class="pill">${e(a.kind)}</span> ${e(a.description)}
            ${a.reused_from ? `<span class="hint"> — reuses ${e(a.reused_from)}</span>` : ''}
          </div>`)).join('')}
      </section>
      <section class="card">
        <h2>Layout notes</h2>
        ${annoTarget('layout_notes', 'layout notes', `<p>${e(brief.layout_notes)}</p>`)}
      </section>
    `,
    interactive: true,
  });
}

/** Plain-English label per rubric area — the raw QualityArea enum values
 *  (research_grounding, offline_performance, etc.) are internal/technical,
 *  never shown to a reviewer verbatim (same rule as noveltyLabel() above). */
function areaLabel(area: QualityArea): string {
  const labels: Record<QualityArea, string> = {
    research_grounding: 'How well the targeted idea is researched',
    learning_design: 'How well it follows the teaching plan',
    practice_ramp: 'Whether there\'s enough practice, at the right level of help',
    simulation_fit: 'Whether the chosen activity is used consistently',
    feedback_handling: 'How well mistakes get corrected',
    visual_localization: 'Whether all three languages read naturally',
    offline_performance: 'Technical correctness (works offline, no errors)',
  };
  return labels[area];
}

export function renderQualityScorecard(scorecard: QualityScorecard): string {
  const overallPill = scorecard.meets_bar
    ? '<span class="pill good">meets the quality bar</span>'
    : '<span class="pill bad">does not meet the quality bar yet</span>';

  const fileCards = scorecard.file_scores.map(f => {
    const gatesPill = f.hard_gates_passed
      ? '<span class="pill good">passed the basic checks</span>'
      : '<span class="pill bad">failed a basic check</span>';
    const areasRows = f.areas.map(a => `
      <tr>
        <td>${e(areaLabel(a.area))}</td>
        <td style="white-space:nowrap">${a.score.toFixed(1)} / ${a.max_points}</td>
        <td>${e(a.rationale)}</td>
      </tr>`).join('');
    return annoTarget(`quality:${f.experience_type}`, `${f.experience_type} score`, `
      <section class="card">
        <div class="candidate-header">
          <h2>${e(f.experience_type)} — ${f.total.toFixed(1)} / 100</h2>
          ${gatesPill}
        </div>
        ${!f.hard_gates_passed ? `<p class="pill bad" style="display:block;margin:0.5rem 0">${f.hard_gate_failures.map(e).join('; ')}</p>` : ''}
        <table><tr><th>What's being scored</th><th>Score</th><th>Why</th></tr>${areasRows}</table>
      </section>`);
  }).join('');

  return renderPage({
    title: `Quality Score — ${scorecard.stage_id}`,
    subtitle: `Pack average: ${scorecard.pack_average.toFixed(1)} / 100. ${overallPill.replace(/<[^>]+>/g, '')}`,
    body: `
      <section class="card">
        <h2>Overall</h2>
        <p>${overallPill}</p>
        ${annoTarget('overall_assessment', 'overall assessment', `<p>${e(scorecard.overall_assessment)}</p>`)}
        ${scorecard.bar_failures.length ? `<ul class="tight">${scorecard.bar_failures.map(f => `<li class="hint">${e(f)}</li>`).join('')}</ul>` : ''}
      </section>
      ${fileCards}
    `,
    interactive: true,
  });
}

/**
 * Click-anywhere-in-the-lesson review gate for author-lesson-html.ts's output
 * (the LLM-authored lesson HTML / engine fixture, not a pre-rendered summary
 * of one). Reimplements review-feedback.html's element picker (hover-
 * highlight, click-select, widen-to-parent) but feeds annotations into the
 * SAME plumbing every other checkpoint already uses — annoTarget()'s
 * `annotations` array / #annotations-field / POST /submit — via the
 * `window.addAnnotationFromPicker` hook ANNOTATION_SCRIPT exposes above.
 *
 * `lessonUrl` must be a path this same runRichCheckpoint server also serves
 * (RichCheckpointOptions.extraFiles) — same-origin access to the iframe's
 * contentDocument is required for the picker to reach inside it, the same
 * file:// wall HANDOVER-drag-engine-and-glow.md hit and fixed with a local
 * HTTP server.
 */
export function renderLessonReview(opts: {
  title: string;
  subtitle: string;
  lessonUrl: string;
}): string {
  const body = `
    <style>
      .lesson-review-toolbar { display: flex; align-items: center; gap: 0.75rem; margin-bottom: 0.75rem; }
      .lesson-review-toolbar .hint { margin: 0; }
      .btn-pick { border: 2px solid #4338ca; background: #fff; color: #4338ca; font-weight: 700; border-radius: 6px; padding: 0.5rem 1rem; cursor: pointer; }
      .btn-pick.active { background: #4338ca; color: #fff; }
      .lesson-review-frame-wrap { position: relative; }
      .lesson-review-frame { width: 100%; height: 640px; border: 1px solid #e5e7eb; border-radius: 10px; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
      .picker-popup { position: absolute; z-index: 30; width: 300px; background: #fff; border: 2px solid #4338ca; border-radius: 10px; box-shadow: 0 4px 16px rgba(0,0,0,0.18); padding: 0.75rem; display: none; }
      .picker-popup.visible { display: block; }
      .picker-popup .picker-tag { font-size: 0.75rem; font-weight: 800; color: #4338ca; background: #eef2ff; border-radius: 999px; padding: 0.15rem 0.6rem; display: inline-block; margin-bottom: 0.4rem; }
      .picker-popup textarea { width: 100%; min-height: 60px; font-size: 0.85rem; padding: 0.4rem; border: 1px solid #d1d5db; border-radius: 6px; margin-bottom: 0.5rem; }
      .picker-popup .picker-actions { display: flex; gap: 0.4rem; }
      .picker-popup button { font-size: 0.8rem; padding: 0.35rem 0.6rem; border-radius: 6px; border: none; cursor: pointer; }
      .picker-popup .picker-add { background: #4338ca; color: #fff; flex: 1; }
      .picker-popup .picker-widen { background: #f3f4f6; }
      .picker-popup .picker-cancel { background: #fee2e2; color: #991b1b; }
    </style>
    <section class="card">
      <div class="lesson-review-toolbar">
        <button type="button" class="btn-pick" id="lr-btn-pick">🎯 Pick element</button>
        <p class="hint" id="lr-pick-status">Click "Pick element", then click anything below to leave feedback tied to it. "Widen" moves the selection to the parent element if you picked something too small.</p>
      </div>
      <div class="lesson-review-frame-wrap">
        <iframe class="lesson-review-frame" id="lr-frame" src="${e(opts.lessonUrl)}"></iframe>
        <div class="picker-popup" id="lr-popup">
          <span class="picker-tag" id="lr-tag"></span>
          <textarea id="lr-comment" placeholder="What should change here?"></textarea>
          <div class="picker-actions">
            <button type="button" class="picker-widen" id="lr-widen">Widen to parent</button>
            <button type="button" class="picker-cancel" id="lr-cancel">Cancel</button>
            <button type="button" class="picker-add" id="lr-add">Add feedback</button>
          </div>
        </div>
      </div>
    </section>
    <script>
    (function() {
      var $frame = document.getElementById('lr-frame');
      var $btnPick = document.getElementById('lr-btn-pick');
      var $status = document.getElementById('lr-pick-status');
      var $wrap = document.querySelector('.lesson-review-frame-wrap');
      var $popup = document.getElementById('lr-popup');
      var $tag = document.getElementById('lr-tag');
      var $comment = document.getElementById('lr-comment');
      var pickerActive = false;
      var selectedEl = null;
      var hoverEl = null;
      var seq = 0;

      var HIGHLIGHT_STYLE_ID = '__lr_highlight_style';
      var HIGHLIGHT_CSS =
        '.__lr_hover { outline: 2px dashed #4338ca !important; outline-offset: 2px !important; cursor: crosshair !important; }' +
        '.__lr_selected { outline: 3px solid #4338ca !important; outline-offset: 2px !important; }';

      function iframeDoc() {
        try { return $frame.contentDocument || $frame.contentWindow.document; }
        catch (err) { return null; }
      }

      function ensureHighlightStyle(doc) {
        if (!doc || doc.getElementById(HIGHLIGHT_STYLE_ID)) return;
        var style = doc.createElement('style');
        style.id = HIGHLIGHT_STYLE_ID;
        style.textContent = HIGHLIGHT_CSS;
        doc.head.appendChild(style);
      }

      function elementLabel(el) {
        if (!el) return '';
        var label = el.tagName.toLowerCase();
        if (el.id) label += '#' + el.id;
        else if (el.className && typeof el.className === 'string' && el.className.trim()) {
          label += '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.');
        }
        return label;
      }

      function onMouseOver(ev) {
        if (!pickerActive) return;
        if (hoverEl) hoverEl.classList.remove('__lr_hover');
        hoverEl = ev.target;
        hoverEl.classList.add('__lr_hover');
      }
      function onMouseOut(ev) {
        if (!pickerActive) return;
        if (ev.target === hoverEl) { hoverEl.classList.remove('__lr_hover'); hoverEl = null; }
      }
      function onClickCapture(ev) {
        if (!pickerActive) return;
        ev.preventDefault();
        ev.stopPropagation();
        selectElement(ev.target);
      }

      function attachPickerListeners(doc) {
        ensureHighlightStyle(doc);
        doc.addEventListener('mouseover', onMouseOver, true);
        doc.addEventListener('mouseout', onMouseOut, true);
        doc.addEventListener('click', onClickCapture, true);
      }

      function setPicker(on) {
        pickerActive = on;
        $btnPick.classList.toggle('active', on);
        $btnPick.textContent = on ? '🎯 Picking… (click something)' : '🎯 Pick element';
        if (!on && hoverEl) { hoverEl.classList.remove('__lr_hover'); hoverEl = null; }
      }

      function clearSelectionHighlight() {
        if (selectedEl) { try { selectedEl.classList.remove('__lr_selected'); } catch (err) {} }
      }

      function selectElement(el) {
        clearSelectionHighlight();
        selectedEl = el;
        selectedEl.classList.add('__lr_selected');
        setPicker(false);
        showPopupAt(el);
      }

      function showPopupAt(el) {
        $tag.textContent = elementLabel(el);
        $comment.value = '';
        $popup.classList.add('visible');
        var wrapRect = $wrap.getBoundingClientRect();
        var elRect = el.getBoundingClientRect();
        var popupWidth = $popup.offsetWidth || 300;
        var left = elRect.left - wrapRect.left;
        var top = elRect.bottom - wrapRect.top + 10;
        left = Math.max(8, Math.min(left, wrapRect.width - popupWidth - 8));
        var popupHeight = $popup.offsetHeight || 180;
        if (top + popupHeight > wrapRect.height - 8) {
          top = elRect.top - wrapRect.top - popupHeight - 10;
          if (top < 8) top = 8;
        }
        $popup.style.left = left + 'px';
        $popup.style.top = top + 'px';
        $comment.focus();
      }

      function hidePopup() { $popup.classList.remove('visible'); }

      function clearSelection() {
        clearSelectionHighlight();
        selectedEl = null;
        hidePopup();
      }

      $btnPick.addEventListener('click', function () { setPicker(!pickerActive); });

      $frame.addEventListener('load', function () {
        var doc = iframeDoc();
        if (doc) {
          attachPickerListeners(doc);
          $status.textContent = 'Click "Pick element", then click anything below to leave feedback tied to it. "Widen" moves the selection to the parent element if you picked something too small.';
        } else {
          $status.textContent = 'Could not reach into the lesson page — this review must be opened from the checkpoint server, not a plain file.';
        }
      });

      document.getElementById('lr-widen').addEventListener('click', function () {
        if (!selectedEl || !selectedEl.parentElement) return;
        var parent = selectedEl.parentElement;
        clearSelectionHighlight();
        selectedEl = parent;
        selectedEl.classList.add('__lr_selected');
        showPopupAt(parent);
      });

      document.getElementById('lr-cancel').addEventListener('click', clearSelection);

      document.getElementById('lr-add').addEventListener('click', function () {
        var comment = $comment.value.trim();
        if (!comment || !selectedEl) return;
        var label = elementLabel(selectedEl);
        var id = 'lesson_element:' + (seq++) + ':' + label;
        if (window.addAnnotationFromPicker) window.addAnnotationFromPicker(id, label, comment);
        clearSelection();
      });
    })();
    </script>
  `;

  return renderPage({
    title: opts.title,
    subtitle: opts.subtitle,
    body,
    interactive: true,
  });
}

/** Generic fallback for any artifact type that doesn't have a dedicated view yet — still styled and readable, never a bare file. */
export function renderGenericJsonReview(title: string, subtitle: string, data: unknown): string {
  return renderPage({
    title,
    subtitle,
    body: `<section class="card"><pre style="white-space:pre-wrap;font-size:0.85rem;">${e(JSON.stringify(data, null, 2))}</pre></section>`,
    interactive: true,
  });
}
