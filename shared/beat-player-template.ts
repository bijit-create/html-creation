/**
 * Frozen beat-player engine — builds one self-contained offline HTML file
 * from a validated LessonContent JSON.
 *
 * Rule: NEVER edit this file to change lesson content. Only the LessonContent
 * JSON changes per lesson. To fix a rendering bug, edit this template; bump
 * PLAYER_VERSION so QA can detect regressions.
 *
 * See: techniques/13-experience-and-beat-architecture.md §2
 *      techniques/14-agentic-generator-pipeline.md §6 (S5 step)
 *      techniques/15-animation-as-explanation.md
 *      techniques/11-offline-packaging.md
 */

import type { LessonContent } from './schema.ts';
import katex from 'katex';

export const PLAYER_VERSION = '1.6.1';

/**
 * Pre-render every {kind:'math'} element's LaTeX to MathML at build time. Browsers
 * render <math> natively, so this needs NO KaTeX CSS/fonts/JS at runtime and stays
 * fully offline (techniques/11-offline-packaging.md). Before this, the player set
 * node.textContent = el.latex, so lessons showed raw "\\begin{array}…" instead of math.
 * Deep-clones so the caller's LessonContent is untouched; on a KaTeX parse error the
 * element keeps its raw latex and the player falls back to text.
 */
function prerenderMath(content: LessonContent): LessonContent {
  const clone = JSON.parse(JSON.stringify(content));
  const walk = (o: any): void => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (o && typeof o === 'object') {
      if (o.kind === 'math' && typeof o.latex === 'string') {
        try {
          // Strip KaTeX's <annotation> TeX-source metadata: browsers don't render it,
          // but it lingers in textContent (and could surface on a browser lacking full
          // MathML Core). Removing it guarantees only the presentation MathML shows.
          o.rendered_html = katex.renderToString(o.latex, { throwOnError: false, displayMode: true, output: 'mathml' })
            .replace(/<annotation\b[\s\S]*?<\/annotation>/g, '');
        } catch { /* keep raw latex; player falls back to textContent */ }
      }
      for (const v of Object.values(o)) walk(v);
    }
  };
  walk(clone);
  return clone;
}

export function buildHtml(content: LessonContent): string {
  // Escape </script> sequences so the embedded JSON never breaks the page.
  const dataJson = JSON.stringify(prerenderMath(content)).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="${content.language_set[0] ?? 'en'}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta name="theme-color" content="#4F46E5">
<title>${escHtml(content.title)}</title>
<style>${PLAYER_CSS}</style>
</head>
<body>

<!-- lesson data — read by the frozen player engine below -->
<script type="application/json" id="lesson-data">${dataJson}<\/script>

<!-- frozen beat-player engine v${PLAYER_VERSION} (do not edit for content) -->
<div id="start-screen" class="start-screen">
  <div class="start-badge" id="start-badge"></div>
  <h1 id="start-title" class="start-title"></h1>
  <p id="start-sub" class="start-sub"></p>
  <button id="start-btn" class="btn-primary btn-large">▶ शुरू करें / Start</button>
</div>

<div id="app" class="app hidden">
  <header class="header">
    <div class="header-title" id="header-title"></div>
    <div class="header-right">
      <select id="lang-select" class="lang-select" aria-label="Language"></select>
      <div class="progress-wrap" role="progressbar" aria-valuemin="0" aria-valuemax="100">
        <div class="progress-fill" id="progress-fill"></div>
      </div>
    </div>
  </header>

  <main class="main" id="main">
    <div id="visual-stage" class="visual-stage"></div>
    <div id="interaction-layer" class="interaction-layer hidden"></div>
  </main>

  <div id="feedback-toast" class="feedback-toast hidden" aria-live="polite" aria-atomic="true"></div>

  <footer class="footer">
    <button id="replay-btn" class="btn-icon" title="Replay" aria-label="Replay">↺</button>
    <span id="beat-counter" class="beat-counter"></span>
    <button id="next-btn" class="btn-primary" disabled>Continue →</button>
  </footer>
</div>

<!-- escape-the-clip overlay: dragged ghost nodes live here so overflow:hidden never clips them -->
<div id="drag-overlay" aria-hidden="true"></div>
<canvas id="confetti-canvas" class="confetti-canvas" aria-hidden="true"></canvas>
<div class="rotation-overlay" aria-hidden="true">
  <div class="rotation-card">
    <strong>Rotate your tablet</strong>
    <span>This lesson is built for landscape mode.</span>
  </div>
</div>

<script>
${PLAYER_JS}
<\/script>
</body>
</html>`;
}

// ── Escape helper ──────────────────────────────────────────────────────────

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ─────────────────────────────────────────────────────────────────────────────
//  CSS (frozen)
// ─────────────────────────────────────────────────────────────────────────────

const PLAYER_CSS = `
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}

:root{
  --brand:#4F46E5;
  --brand-lt:#EEF2FF;
  --surface:#FFFFFF;
  --bg:#F1F5F9;
  --text:#1E293B;
  --muted:#64748B;
  --border:#E2E8F0;
  --ok:#16A34A;
  --ok-bg:#DCFCE7;
  --err:#DC2626;
  --err-bg:#FEE2E2;
  --r:12px;
  --shadow:0 1px 3px rgba(0,0,0,.08),0 4px 12px rgba(0,0,0,.06);
}

html,body{height:100%;font-family:system-ui,-apple-system,'Segoe UI',Roboto,
  'Noto Sans Devanagari','Noto Sans Gurmukhi',sans-serif;
  background:var(--bg);color:var(--text);overflow:hidden}

.hidden{display:none!important}

/* ── Layout ────────────────────────────────────────────────────────────── */
.app{display:flex;flex-direction:column;height:100dvh;max-width:720px;
  margin:0 auto;background:var(--surface);box-shadow:var(--shadow)}

.header{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;
  gap:12px;padding:10px 16px;background:var(--surface);border-bottom:1px solid var(--border)}
.header-title{font-weight:700;font-size:13px;color:var(--brand);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.header-right{display:flex;align-items:center;gap:10px;flex-shrink:0}

.lang-select{font-size:12px;border:1px solid var(--border);border-radius:6px;
  padding:3px 6px;background:var(--surface);cursor:pointer;color:var(--text)}

.progress-wrap{width:70px;height:6px;background:var(--border);border-radius:99px;overflow:hidden}
.progress-fill{height:100%;background:var(--brand);border-radius:99px;
  transition:width .4s ease;width:0%}

.main{flex:1 1 0;overflow:hidden;display:flex;flex-direction:column;
  padding:20px 16px;gap:16px}

.visual-stage{flex:1 1 0;display:flex;flex-direction:column;
  align-items:center;justify-content:center;min-height:0;gap:12px;overflow:hidden}

.interaction-layer{flex:0 0 auto;overflow:hidden}

.footer{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;
  padding:10px 16px;background:var(--surface);border-top:1px solid var(--border);gap:12px}
.beat-counter{font-size:12px;color:var(--muted);font-weight:500;flex:1;text-align:center}

/* ── Buttons ────────────────────────────────────────────────────────────── */
.btn-primary{padding:10px 22px;background:var(--brand);color:#fff;border:none;
  border-radius:var(--r);font-size:14px;font-weight:600;cursor:pointer;
  transition:opacity .15s,transform .1s}
.btn-primary:hover:not(:disabled){opacity:.9}
.btn-primary:active:not(:disabled){transform:scale(.97)}
.btn-primary:disabled{opacity:.35;cursor:default}
.btn-large{padding:14px 36px;font-size:16px}

.btn-icon{width:36px;height:36px;display:flex;align-items:center;justify-content:center;
  border:1px solid var(--border);background:var(--surface);border-radius:8px;
  font-size:18px;cursor:pointer;color:var(--muted)}
.btn-icon:hover{background:var(--bg)}

/* ── Start screen ───────────────────────────────────────────────────────── */
.start-screen{display:flex;flex-direction:column;align-items:center;
  justify-content:center;height:100dvh;gap:16px;padding:40px 28px;
  text-align:center;background:var(--surface);max-width:720px;margin:0 auto}
.start-badge{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;
  color:var(--brand);background:var(--brand-lt);padding:4px 12px;border-radius:99px}
.start-title{font-size:26px;font-weight:700;color:var(--text);line-height:1.25}
.start-sub{font-size:15px;color:var(--muted);max-width:360px}

/* ── Static reveal ──────────────────────────────────────────────────────── */
.static-reveal{display:flex;flex-direction:column;gap:12px;align-items:center;width:100%}
.reveal-el{animation:fadeUp .35s both}
@keyframes fadeUp{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
.rv-heading{font-size:20px;font-weight:700;color:var(--brand);text-align:center}
.rv-body{font-size:15px;line-height:1.65;color:var(--text);text-align:center;max-width:480px}
.rv-label{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;
  color:var(--muted);text-align:center}
.rv-caption{font-size:12px;color:var(--muted);text-align:center;font-style:italic}
.rv-math{font-size:22px;font-weight:700;text-align:center;padding:10px 24px;
  background:var(--brand-lt);border-radius:var(--r);font-family:Georgia,serif;color:var(--brand)}
.rv-math-inline{display:inline;font-weight:700;color:var(--brand);font-family:Georgia,serif}
/* Native MathML (KaTeX build-time output). Reset the block's serif/bold so glyphs
   render cleanly, and give the equation room to breathe. */
.rv-math math{font-weight:400;font-family:math,'Cambria Math','Latin Modern Math',serif;font-size:1.05em;color:var(--ink,#111)}
.rv-math .katex{display:inline-block}

/* ── Place-value grid ───────────────────────────────────────────────────── */
.pvg-wrap{width:100%;display:flex;justify-content:center;overflow-x:auto}
.pvg-table{border-collapse:collapse;font-size:14px}
.pvg-table th{padding:8px 14px;background:#F8FAFC;color:var(--muted);
  font-weight:600;font-size:12px;border:1px solid var(--border);text-align:center}
.pvg-table th.hl{background:#E0F2FE;color:#0369A1;font-weight:700}
.pvg-table td{padding:10px 14px;border:1px solid var(--border);text-align:center;
  font-size:20px;font-weight:700;background:var(--surface)}
.pvg-table td.num-label{font-size:13px;font-weight:700;color:var(--muted);background:#F8FAFC}
.pvg-table td.hl{background:#FEF3C7;color:#B45309}
.pvg-table td.pvg-zero{color:var(--muted);font-style:italic;opacity:.55}
.pvg-table tr.row-a td{background:#FFFBEB}
.pvg-table tr.row-b td{background:#EFF6FF}
.pvg-table tr.row-a td.hl{background:#FEF3C7}
.pvg-table tr.row-b td.hl{background:#DBEAFE}
.pvg-compare{font-size:22px;font-weight:800;color:var(--brand);
  text-align:center;margin-top:10px}

/* ── Side by side ───────────────────────────────────────────────────────── */
.side-by-side{display:flex;gap:12px;width:100%;justify-content:center;flex-wrap:wrap}
.sbs-panel{flex:1;min-width:140px;max-width:240px;border-radius:var(--r);
  padding:14px 12px;border:2px solid transparent;
  display:flex;flex-direction:column;align-items:center;gap:8px}
.sbs-wrong {background:var(--err-bg);border-color:var(--err)}
.sbs-right {background:var(--ok-bg);border-color:var(--ok)}
.sbs-label{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em}
.sbs-wrong .sbs-label{color:var(--err)}
.sbs-right .sbs-label{color:var(--ok)}
.sbs-content{font-size:18px;font-weight:700;text-align:center}

/* ── Number line ────────────────────────────────────────────────────────── */
.nl-wrap{width:100%;display:flex;justify-content:center;overflow-x:auto}
.nl-summary{font-size:14px;color:var(--brand);font-weight:700;
  text-align:center;margin-top:6px;min-height:1.4em}
@keyframes nlPulse{0%,100%{r:10}50%{r:15}}

/* ── Number-line division (L0: static, to-scale quotitive structure) ──────── */
.nld-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:8px}
.nld-caption{font-size:14px;font-weight:800;color:var(--brand);text-align:center;
  min-height:1.3em;font-variant-numeric:tabular-nums}

/* ── Card arrange ───────────────────────────────────────────────────────── */
.card-pool{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-bottom:14px}
.card-slots{display:flex;flex-wrap:wrap;gap:10px;justify-content:center}
.card-item{padding:10px 18px;border:2px solid var(--border);background:var(--surface);
  border-radius:var(--r);font-size:15px;font-weight:600;cursor:grab;
  user-select:none;touch-action:none;transition:border-color .15s,opacity .15s}
.card-item:active{cursor:grabbing}
.card-slot{padding:10px 18px;border:2px dashed var(--border);background:var(--bg);
  border-radius:var(--r);font-size:15px;font-weight:600;min-width:80px;
  text-align:center;color:var(--muted);transition:background .15s}
.card-slot.drag-over{background:var(--brand-lt);border-color:var(--brand)}

/* ── Interaction layer ──────────────────────────────────────────────────── */
.interaction-prompt{font-size:15px;font-weight:600;color:var(--text);
  text-align:center;margin-bottom:12px}
.options-grid{display:flex;flex-wrap:wrap;gap:10px;justify-content:center}
.option-card{padding:12px 20px;border:2px solid var(--border);background:var(--surface);
  border-radius:var(--r);font-size:15px;font-weight:500;cursor:pointer;
  transition:border-color .15s,background .15s,transform .1s;
  min-width:100px;text-align:center}
.option-card:hover{border-color:var(--brand);background:var(--brand-lt)}

@keyframes greenPop{
  0%  {transform:scale(1)}
  40% {transform:scale(1.08);background:var(--ok-bg);border-color:var(--ok)}
  100%{transform:scale(1);background:var(--ok-bg);border-color:var(--ok)}
}
@keyframes redShake{
  0%,100%{transform:translateX(0)}
  20%{transform:translateX(-7px);background:var(--err-bg)}
  40%{transform:translateX(7px)}
  60%{transform:translateX(-5px)}
  80%{transform:translateX(5px)}
}
.correct-pop{animation:greenPop .4s forwards}
.wrong-shake {animation:redShake .5s}

/* ── Repair interaction ─────────────────────────────────────────────────── */
.repair-wrap{display:flex;flex-direction:column;align-items:center;gap:12px;width:100%}
.repair-wrong{padding:10px 18px;border-radius:var(--r);background:var(--err-bg);
  border:2px solid var(--err);font-size:16px;font-weight:700;color:var(--err);
  text-align:center}
.repair-blanks{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
.repair-blank-wrap{display:flex;flex-direction:column;align-items:center;gap:6px}
.repair-blank-label{font-size:11px;color:var(--muted);font-weight:600;
  text-transform:uppercase;letter-spacing:.06em}
.repair-options{display:flex;gap:6px;flex-wrap:wrap;justify-content:center}

/* ── Feedback toast ─────────────────────────────────────────────────────── */
.feedback-toast{position:fixed;bottom:74px;left:50%;transform:translateX(-50%);
  padding:9px 20px;border-radius:99px;font-size:14px;font-weight:600;
  pointer-events:none;z-index:100;animation:toastIn .25s ease-out}
@keyframes toastIn{
  from{opacity:0;transform:translateX(-50%) translateY(8px)}
  to  {opacity:1;transform:translateX(-50%) translateY(0)}
}
.feedback-correct{background:var(--ok-bg);color:var(--ok)}
.feedback-wrong  {background:var(--err-bg);color:var(--err)}

/* ── Hint box ───────────────────────────────────────────────────────────── */
.hint-box{margin-top:12px;padding:10px 16px;background:#FFFBEB;
  border:1px solid #FCD34D;border-radius:var(--r);font-size:13px;
  color:#92400E;text-align:center;animation:fadeUp .3s}

/* ── Narration caption ──────────────────────────────────────────────────── */
.narration-caption{font-size:12px;color:var(--muted);text-align:center;
  font-style:italic;padding:4px 8px;background:var(--bg);border-radius:6px;
  max-width:440px;margin:0 auto}

/* ── Signaling ──────────────────────────────────────────────────────────── */
@keyframes sigPulse{
  0%,100%{box-shadow:0 0 0 0 rgba(79,70,229,.4)}
  50%    {box-shadow:0 0 0 10px rgba(79,70,229,0)}
}
.signaled{animation:sigPulse 1.2s ease-out 3;border-color:var(--brand)!important}

/* ── Confetti canvas ────────────────────────────────────────────────────── */
.confetti-canvas{position:fixed;inset:0;pointer-events:none;z-index:200;
  width:100%;height:100%}

/* ── Completion screen ──────────────────────────────────────────────────── */
.completion{display:flex;flex-direction:column;align-items:center;
  gap:14px;padding:32px;text-align:center}
.completion-icon{font-size:60px}
.completion h2{font-size:26px;font-weight:700;color:var(--ok)}
.completion p{font-size:15px;color:var(--muted)}

/* v1.1 landscape tablet shell ------------------------------------------------
   The generated content still uses the same player API; this layer only changes
   the device target and visual shell to match the Feature 2 reference lessons. */
:root{
  --stage-bg:#F8FAFC;
  --outer:#0F1226;
  --r:8px;
  --stage-r:24px;
  --shadow:0 24px 64px rgba(3,7,30,.34);
  --soft-shadow:0 10px 24px rgba(15,23,42,.10);
}

html,body{
  font-size:18px;
  background:#F8FAFC;
}
body{display:block;padding:0;margin:0;overflow:hidden}

/* Full-viewport layout — fills the browser tab completely */
.app,.start-screen{
  width:100vw;
  height:100dvh;
}
.app{
  display:grid;grid-template-rows:52px minmax(0,1fr) 60px;overflow:hidden;
  max-width:none;margin:0;background:var(--surface);border-radius:0;
  box-shadow:none;border:none;
}
.start-screen{
  max-width:none;margin:0;border-radius:0;box-shadow:none;
  padding:44px 56px;gap:18px;background:
    radial-gradient(circle at 16% 20%, rgba(124,92,255,.06), transparent 32%),
    radial-gradient(circle at 84% 82%, rgba(16,185,129,.06), transparent 34%),
    var(--surface);
}
.start-badge{font-size:13px;font-weight:900;letter-spacing:.12em;padding:7px 14px}
.start-title{font-size:34px;font-weight:900;line-height:1.08}
.start-sub{font-size:18px;max-width:560px}

.header{
  padding:0 24px;gap:18px;background:rgba(255,255,255,.88);
  border-bottom:1px solid rgba(226,232,240,.9);box-shadow:var(--soft-shadow);
  backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);z-index:20
}
.header-title{font-size:16px;font-weight:800;color:var(--text)}
.header-right{gap:14px}
.lang-select{
  min-height:36px;font-size:14px;font-weight:700;border-radius:var(--r);
  padding:5px 10px
}
.progress-wrap{width:160px;height:9px}
.progress-fill{background:linear-gradient(90deg,#10B981,#0EA5E9,#7C5CFF);
  transition:width .5s cubic-bezier(.6,.1,.2,1)}

.main{
  min-height:0;overflow:hidden;padding:22px 32px 18px;gap:14px;background:
    radial-gradient(circle at 12% 18%, rgba(124,92,255,.07), transparent 30%),
    radial-gradient(circle at 88% 82%, rgba(14,165,233,.08), transparent 34%),
    var(--stage-bg)
}
.visual-stage{
  min-height:0;flex:1 1 0;gap:14px;overflow:hidden;padding:4px;animation:fade .35s ease both
}
.footer{
  padding:0 24px;background:rgba(255,255,255,.92);gap:16px;z-index:20
}
.beat-counter{font-size:15px;font-weight:800}

.btn-primary{
  min-height:48px;padding:10px 24px;background:var(--text);border-radius:99px;
  font-size:16px;font-weight:800;box-shadow:0 10px 22px rgba(30,41,59,.24);
  transition:opacity .18s,transform .12s,box-shadow .18s,background .18s
}
.btn-primary:hover:not(:disabled){background:#27325C}
.btn-primary:active:not(:disabled){transform:translateY(1px) scale(.98)}
.btn-large{padding:12px 36px;font-size:18px}
.btn-icon{
  width:48px;height:48px;border-radius:99px;font-size:22px;color:var(--text);
  box-shadow:var(--soft-shadow)
}
.btn-icon:hover{background:#F1F5F9}

.reveal-el{animation:fade .35s both}
@keyframes fade{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:translateY(0)}}
.rv-heading{font-size:32px;font-weight:900;line-height:1.12}
.rv-body{font-size:21px;line-height:1.55;max-width:760px}
.rv-label{font-size:13px;font-weight:900;letter-spacing:.10em}
.rv-caption{font-size:15px}
.rv-math{font-size:28px;font-weight:900;padding:12px 28px}
.rv-math-inline{font-weight:800}

.pvg-table{
  border-collapse:separate;border-spacing:0;font-size:18px;box-shadow:var(--soft-shadow);
  border-radius:16px;overflow:hidden;background:#fff
}
.pvg-table th{padding:12px 18px;font-size:15px;font-weight:900}
.pvg-table td{padding:14px 18px;font-size:28px;font-weight:900}
.pvg-table td.num-label{font-size:18px;font-weight:900}
.pvg-compare{font-size:30px;font-weight:900}

.dam-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:14px}
.dam-prompt{font-size:18px;font-weight:900;color:var(--text);text-align:center}
.dam-models{width:100%;display:flex;justify-content:center;align-items:stretch;gap:18px;flex-wrap:wrap}
.dam-card{
  width:min(320px,42%);min-width:min(200px,42%);background:#fff;border:2px solid var(--border);
  border-radius:18px;padding:14px;box-shadow:var(--soft-shadow);
  display:grid;grid-template-rows:auto auto 1fr auto;gap:8px;transition:.18s;overflow:hidden
}
.dam-card.emph{border-color:#10B981;box-shadow:0 12px 28px rgba(16,185,129,.18)}
.dam-card.wrong{border-color:#EF4444;background:#FFF1F2}
.dam-label{font-size:24px;font-weight:900;color:var(--text);text-align:center}
.dam-caption{min-height:1.3em;font-size:15px;font-weight:800;color:var(--muted);text-align:center}
.dam-grid{
  width:100%;aspect-ratio:1;max-width:clamp(140px,26vh,280px);max-height:clamp(140px,26vh,280px);
  display:grid;grid-template-columns:repeat(10,1fr);
  grid-template-rows:repeat(10,1fr);gap:2px;padding:8px;border-radius:14px;
  background:#E2E8F0;border:1px solid #CBD5E1
}
.dam-cell{border-radius:3px;background:#fff;border:1px solid rgba(148,163,184,.34)}
@keyframes cellPop{0%{transform:scale(0);opacity:0}60%{transform:scale(1.15)}100%{transform:scale(1);opacity:1}}
.dam-cell.fill-blue{background:#60A5FA;border-color:#3B82F6;animation:cellPop .18s both}
.dam-cell.fill-green{background:#34D399;border-color:#10B981;animation:cellPop .18s both}
.dam-cell.fill-amber{background:#FBBF24;border-color:#F59E0B;animation:cellPop .18s both}
.dam-cell.fill-rose{background:#FB7185;border-color:#F43F5E;animation:cellPop .18s both}
.dam-badge{
  justify-self:center;font-size:16px;font-weight:900;color:#334155;background:#F1F5F9;
  border:1px solid #E2E8F0;border-radius:999px;padding:5px 12px;
  animation:fade .4s .6s both
}
@keyframes cmpBounce{0%{transform:scale(0) rotate(-12deg);opacity:0}65%{transform:scale(1.18) rotate(3deg)}100%{transform:scale(1) rotate(0);opacity:1}}
.dam-comparison{font-size:28px;font-weight:900;color:var(--brand);text-align:center;animation:cmpBounce .45s .5s both}
.pvg-compare{animation:cmpBounce .45s .3s both}
.tap-target{cursor:pointer}
.tap-target:hover{border-color:var(--brand);transform:translateY(-1px)}
.tap-target.correct-pop,.tap-target.wrong-shake{transform-origin:center}

.side-by-side{gap:18px}
.sbs-panel{
  min-width:260px;max-width:380px;border-radius:18px;padding:18px 16px;
  box-shadow:var(--soft-shadow)
}
.sbs-label{font-size:13px;font-weight:900;letter-spacing:.08em}
.sbs-content{font-size:24px;font-weight:900;width:100%;white-space:pre-line}
.nl-summary{font-size:18px;font-weight:900}
.card-item,.card-slot{min-height:48px;font-size:17px;font-weight:800}
.card-slot{min-width:96px;background:#F1F5F9}

.interaction-prompt{font-size:18px;font-weight:900}
.options-grid{gap:12px}
.option-card{
  min-height:48px;min-width:132px;max-width:285px;border-radius:12px;
  font-size:17px;font-weight:800;box-shadow:0 5px 12px rgba(20,24,60,.06);
  transition:border-color .15s,background .15s,transform .1s,box-shadow .15s
}
.repair-wrong{font-size:20px;font-weight:900}
.repair-blank-label{font-size:12px;font-weight:900}
.hint-box{font-size:15px;animation:fade .3s}
.narration-caption{
  font-size:15px;line-height:1.45;padding:7px 12px;background:rgba(241,245,249,.86);
  border:1px solid rgba(226,232,240,.9);border-radius:var(--r);max-width:760px
}
.feedback-toast{
  bottom:calc(50vh - 300px + 70px);padding:10px 22px;font-size:16px;font-weight:900
}
.completion h2{font-size:32px;font-weight:900}
.completion p{font-size:18px}

.rotation-overlay{
  display:none;position:fixed;inset:0;z-index:300;align-items:center;justify-content:center;
  padding:24px;text-align:center;background:rgba(15,18,38,.92);color:#fff
}
.rotation-card{
  max-width:320px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.10);
  border-radius:18px;padding:22px;box-shadow:0 18px 48px rgba(0,0,0,.24);
  backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)
}
.rotation-card strong{display:block;font-size:22px;margin-bottom:8px}
.rotation-card span{display:block;color:#CBD5E1;font-size:16px;line-height:1.45}

@media (orientation:portrait) and (max-width:600px){
  .rotation-overlay{display:flex}
}
@media (max-width:760px){
  body{padding:8px}
  .app,.start-screen{
    width:min(960px,calc(100vw - 16px),calc((100vh - 16px) * 1.6));
    height:min(600px,calc(100vh - 16px),calc((100vw - 16px) / 1.6))
  }
  .header{padding:0 14px;gap:10px}
  .header-title{font-size:13px}
  .progress-wrap{width:96px}
  .main{padding:14px 16px 12px;gap:10px}
  .footer{padding:0 14px}
  .rv-heading{font-size:25px}
  .rv-body{font-size:17px}
  .pvg-table th{font-size:12px;padding:8px 10px}
  .pvg-table td{font-size:22px;padding:10px 12px}
  .option-card{font-size:15px;min-width:112px}
}

/* ── Production interactions (student CONSTRUCTS the answer) ───────────────── */

/* Drag overlay — fixed full-window layer so dragged ghosts escape overflow:hidden */
#drag-overlay{position:fixed;inset:0;z-index:150;pointer-events:none}
.drag-ghost{position:fixed;left:0;top:0;margin:0;z-index:151;pointer-events:none;
  box-shadow:0 12px 28px rgba(15,23,42,.28);opacity:.96}
.drag-ghost.snapping{transition:transform .2s cubic-bezier(.4,.1,.2,1)}
.drag-source-dim{opacity:.28}

/* Shared "Check my answer" button + live readout used by build/compose */
.prod-actions{display:flex;justify-content:center;margin-top:12px}
.check-btn{min-height:48px;padding:10px 26px;border:none;border-radius:99px;
  background:var(--brand);color:#fff;font-size:16px;font-weight:800;cursor:pointer;
  box-shadow:0 8px 18px rgba(79,70,229,.26);transition:opacity .15s,transform .1s}
.check-btn:hover:not(:disabled){opacity:.92}
.check-btn:active:not(:disabled){transform:scale(.97)}
.check-btn:disabled{opacity:.4;cursor:default}
.prod-readout{font-size:24px;font-weight:900;color:var(--brand);text-align:center;
  min-height:1.3em;letter-spacing:.02em}

/* build_quantity — empty paintable grid */
.bq-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:10px;min-height:0}
.bq-grid{width:min(56vw,38vh,360px);height:min(56vw,38vh,360px);aspect-ratio:1;
  display:grid;grid-template-columns:repeat(10,1fr);grid-template-rows:repeat(10,1fr);
  gap:2px;padding:6px;border-radius:14px;background:#E2E8F0;border:1px solid #CBD5E1;
  touch-action:none}
.bq-cell{border-radius:3px;background:#fff;border:1px solid rgba(148,163,184,.34);
  cursor:pointer}
.bq-cell:hover{border-color:var(--brand)}
.bq-cell.on{background:#34D399;border-color:#10B981}
.bq-cell.on.c-blue{background:#60A5FA;border-color:#3B82F6}
.bq-cell.on.c-amber{background:#FBBF24;border-color:#F59E0B}
.bq-cell.on.c-rose{background:#FB7185;border-color:#F43F5E}
.bq-cell.on.bq-ten{background:#3B82F6;border-color:#2563EB}
.bq-cell.on.bq-hundredth{background:#FBBF24;border-color:#F59E0B}
.bq-cell.on.bq-one{background:#34D399;border-color:#10B981}
.bq-grid:focus-visible{outline:3px solid var(--brand);outline-offset:3px}
.bq-pop{animation:cellPop .18s both}
.bq-workspace{display:flex;align-items:center;justify-content:center;gap:14px;max-width:100%;min-height:0}
.bq-workspace .bq-grid{width:min(40vw,36vh,300px);height:min(40vw,36vh,300px)}
.bq-bridge{display:flex;flex-direction:column;align-items:center;gap:8px;max-width:310px}
.bq-bridge .pvg-table{font-size:12px}
.bq-bridge .pvg-table th{padding:7px 9px;font-size:11px}
.bq-bridge .pvg-table td{padding:9px 11px;font-size:22px}
.bq-bridge .pvg-table td.num-label{font-size:12px}
.bq-bridge-line{font-size:14px;font-weight:900;color:var(--text);text-align:center;
  background:#F8FAFC;border:1px solid var(--border);border-radius:10px;padding:6px 10px;
  font-variant-numeric:tabular-nums}
.bq-pv-tenths{background:#DBEAFE!important;color:#1D4ED8}
.bq-pv-hundredths{background:#FEF3C7!important;color:#B45309}
@keyframes bqRegroupPulse{0%{transform:scale(1);box-shadow:none}45%{transform:scale(1.06);box-shadow:0 0 0 6px rgba(59,130,246,.18)}100%{transform:scale(1);box-shadow:none}}
.bq-regroup .bq-pv-tenths,.bq-regroup .bq-bridge-line{animation:bqRegroupPulse .58s ease-out}
.bq-regroup-cell{animation:bqRegroupPulse .58s ease-out}
/* live readout: big decimal + book-style stacked fraction + progress pill */
.bq-readout{display:flex;align-items:center;justify-content:center;gap:18px;flex-wrap:wrap}
.bq-decimal{font-size:28px;font-weight:900;color:var(--brand);min-width:2.6em;text-align:center;
  font-variant-numeric:tabular-nums}
.bq-fraction{display:inline-flex;flex-direction:column;align-items:center;line-height:1.04;
  font-weight:900;color:var(--text)}
.bq-num,.bq-den{font-size:20px;padding:0 6px;font-variant-numeric:tabular-nums}
.bq-bar{height:2px;align-self:stretch;background:var(--text);margin:2px 0}
.bq-progress{font-size:16px;font-weight:800;color:var(--muted);background:#F1F5F9;
  border:1px solid #E2E8F0;border-radius:999px;padding:5px 14px;font-variant-numeric:tabular-nums}
/* completion celebration: green outline + glow + cells flip to green */
@keyframes bqDonePulse{0%{box-shadow:0 0 0 0 rgba(16,185,129,.45)}70%{box-shadow:0 0 0 14px rgba(16,185,129,0)}100%{box-shadow:0 0 0 0 rgba(16,185,129,0)}}
.bq-grid.bq-done{outline:4px solid #10B981;outline-offset:4px;animation:bqDonePulse 1.1s ease-out 2}
.bq-grid.bq-done .bq-cell.on{background:#34D399!important;border-color:#10B981!important;animation:cellPop .26s both}
.bq-done ~ .bq-readout .bq-decimal{color:#059669}
.bq-complete .bq-readout .bq-decimal{color:#059669}

/* place_value_grid — blink the deciding digit in the highlighted column */
@keyframes pvgDigitBlink{0%,100%{transform:scale(1);color:#B45309}50%{transform:scale(1.5);color:#DC2626;text-shadow:0 0 10px rgba(220,38,38,.4)}}
.pvg-digit-blink{display:inline-block;font-weight:900;animation:pvgDigitBlink 1s ease-in-out infinite}
.pvg-table td.pvg-zero .pvg-digit-blink{color:var(--muted);animation-name:pvgDigitBlink}

/* order_sequence — pool of cards + ordered slot rail */
.os-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:14px}
.os-pool{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;min-height:56px}
.os-rail{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;align-items:center}
.os-card{min-height:48px;padding:10px 20px;border:2px solid var(--border);background:#fff;
  border-radius:12px;font-size:20px;font-weight:900;color:var(--text);cursor:grab;
  user-select:none;touch-action:none;box-shadow:var(--soft-shadow);transition:border-color .15s,opacity .15s}
.os-card.placed{cursor:default}
.os-card.active{border-color:var(--brand);box-shadow:0 0 0 3px var(--brand-lt)}
.os-slot{min-width:84px;min-height:56px;border:2px dashed var(--border);background:#F1F5F9;
  border-radius:12px;display:flex;align-items:center;justify-content:center}
.os-slot.drag-over{background:var(--brand-lt);border-color:var(--brand)}
.os-slot.filled{border-style:solid;background:#fff}
.os-sep{font-size:22px;font-weight:900;color:var(--muted)}

/* place_on_number_line — track + draggable marker */
.pnl-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:14px}
.pnl-track-box{width:min(620px,92%);padding:26px 18px 12px}
.pnl-track{position:relative;height:6px;border-radius:99px;
  background:linear-gradient(90deg,#CBD5E1,#94A3B8)}
.pnl-tick{position:absolute;top:-5px;width:2px;height:16px;background:#94A3B8;
  transform:translateX(-1px)}
.pnl-tick-label{position:absolute;top:14px;font-size:12px;font-weight:700;color:var(--muted);
  transform:translateX(-50%)}
.pnl-marker{position:absolute;top:50%;width:30px;height:30px;border-radius:50%;
  background:var(--brand);border:3px solid #fff;box-shadow:0 4px 12px rgba(79,70,229,.4);
  transform:translate(-50%,-50%);cursor:grab;touch-action:none}
.pnl-marker:focus-visible{outline:3px solid var(--brand);outline-offset:3px}

/* compose_number — place-value steppers / type input */
.cn-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:14px}
.cn-steppers{display:flex;gap:8px;align-items:flex-end;justify-content:center}
.cn-place{display:flex;flex-direction:column;align-items:center;gap:6px}
.cn-place-label{font-size:11px;font-weight:900;letter-spacing:.06em;text-transform:uppercase;
  color:var(--muted)}
.cn-digit{font-size:30px;font-weight:900;min-width:48px;text-align:center;
  background:#fff;border:2px solid var(--border);border-radius:10px;padding:6px 4px}
.cn-step-btn{width:44px;height:40px;border:1px solid var(--border);background:#fff;
  border-radius:8px;font-size:20px;font-weight:900;cursor:pointer;color:var(--text)}
.cn-step-btn:hover{background:var(--brand-lt);border-color:var(--brand)}
.cn-dot{font-size:30px;font-weight:900;align-self:center;padding:0 2px}
.cn-input{font-size:30px;font-weight:900;text-align:center;width:160px;
  border:2px solid var(--border);border-radius:12px;padding:8px}
.cn-input:focus{outline:none;border-color:var(--brand)}

/* ── Factor Pair Table ─────────────────────────────────────────────────── */
.cn-factor-table{display:flex;flex-direction:row;align-items:flex-start;justify-content:center;gap:24px;width:100%;height:100%;min-height:0}
.cn-factor-vis{flex:1;display:flex;align-items:center;justify-content:center;min-height:0;height:100%}
.cn-factor-grid-wrap{flex:1;display:flex;flex-direction:column;align-items:center;max-height:100%;overflow-y:auto;padding-right:10px}
.cn-factor-grid{display:flex;flex-direction:column;gap:8px;align-items:center;
  background:#fff;padding:16px 24px;border-radius:16px;box-shadow:var(--soft-shadow)}
.cn-factor-row{display:flex;gap:12px;align-items:center;font-size:24px;font-weight:900;
  padding:8px 16px;border-radius:8px;background:#F8FAFC;border:2px solid transparent;transition:all 0.3s}
.cn-factor-row span{min-width:24px;text-align:center}
.cn-active-row{background:#EEF2FF;border-color:#C7D2FE}
.cn-crossed{opacity:0.5;text-decoration:line-through}
.cn-factor-input{width:60px;height:40px;font-size:24px;font-weight:900;text-align:center;
  border:2px solid var(--brand);border-radius:8px;outline:none}
.cn-row-actions{display:flex;gap:10px;margin-top:4px}
.cn-row-actions button{padding:8px 16px;border-radius:8px;font-size:15px;font-weight:800;
  border:none;cursor:pointer;box-shadow:0 2px 4px rgba(0,0,0,0.1)}
.cn-row-actions button:hover{opacity:0.9}
.cn-row-actions button:first-child{background:var(--brand);color:#fff}
.cn-cross-btn{background:#FEE2E2!important;color:#DC2626!important}
.cn-stop-msg{display:flex;flex-direction:column;align-items:center;gap:10px;
  margin-top:12px;padding:12px 20px;background:#FEF3C7;border:2px solid #F59E0B;
  border-radius:12px;color:#B45309;font-weight:800;animation:fadeUp .4s}
.cn-stop-msg button{padding:10px 20px;background:#F59E0B;color:#fff;border:none;
  border-radius:8px;font-weight:900;font-size:16px;cursor:pointer;box-shadow:0 4px 12px rgba(245,158,11,0.3)}

@keyframes repeatBlink{0%,100%{background:#F8FAFC;transform:scale(1)}50%{background:#FEF3C7;border-color:#F59E0B;transform:scale(1.05)}}
.cn-repeat-blink{animation:repeatBlink 1s infinite}

.cn-factor-input:disabled { background: #F1F5F9; color: var(--text); border-color: var(--border); }

@media (max-width:760px){
  .cn-factor-table{flex-direction:column;height:auto;overflow-y:visible}
  .cn-factor-grid-wrap{overflow-y:visible}
  .bq-grid{max-width:clamp(130px,40vw,220px);max-height:clamp(130px,40vw,220px)}
  .bq-workspace{gap:8px}
  .bq-workspace .bq-grid{width:clamp(130px,34vw,210px);height:clamp(130px,34vw,210px)}
  .bq-bridge{max-width:260px}
  .bq-bridge .pvg-table th{font-size:10px;padding:6px 7px}
  .bq-bridge .pvg-table td{font-size:18px;padding:8px 8px}
  .bq-bridge-line{font-size:12px;padding:5px 8px}
  .os-card{font-size:17px;padding:8px 14px}
  .prod-readout{font-size:20px}
  .tpc-panels{flex-direction:column}
  .tpc-relation{transform:rotate(90deg)}
}

/* ── MR1 signed_jumps ─────────────────────────────────────────────────────── */
.sj-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:16px}
.sj-expr{font-size:15px;font-weight:700;color:var(--muted);font-variant-numeric:tabular-nums}
/* big running total */
.sj-total{display:flex;flex-direction:column;align-items:center;gap:2px}
.sj-total-label{font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
.sj-total-num{font-size:44px;font-weight:900;color:var(--brand);font-variant-numeric:tabular-nums;line-height:1}
.sj-pulse{animation:sjpulse .4s ease}
@keyframes sjpulse{0%{transform:scale(1)}40%{transform:scale(1.22)}100%{transform:scale(1)}}
/* chip tray */
.sj-tray-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:6px}
.sj-tray-label{font-size:13px;font-weight:700;color:var(--text)}
.sj-tray{min-height:56px;width:100%;max-width:460px;display:flex;flex-wrap:wrap;gap:8px;
  justify-content:center;align-items:center;padding:10px;border:2px dashed var(--border);
  border-radius:14px;background:#F8FAFC}
.sj-chip{min-width:52px;height:40px;display:flex;align-items:center;justify-content:center;
  border-radius:10px;color:white;font-weight:800;font-size:15px;font-variant-numeric:tabular-nums;
  box-shadow:0 2px 4px rgba(0,0,0,.18)}
.sj-chip-neg{background:linear-gradient(160deg,#F87171,#DC2626)}
.sj-chip-pos{background:linear-gradient(160deg,#34D399,#059669)}
.sj-chip-enter{animation:sjdrop .32s cubic-bezier(.2,.8,.3,1.2)}
@keyframes sjdrop{0%{transform:translateY(-34px) scale(.7);opacity:0}100%{transform:translateY(0) scale(1);opacity:1}}
.sj-chip-leave{animation:sjlift .26s ease forwards}
@keyframes sjlift{0%{transform:translateY(0) scale(1);opacity:1}100%{transform:translateY(-34px) scale(.6);opacity:0}}
/* number line */
.sj-line-box{width:100%;display:flex;justify-content:center}
.sj-track{position:relative;width:100%;max-width:520px;height:150px}
.sj-axis{position:absolute;left:0;right:0;top:108px;height:3px;background:#94A3B8;border-radius:2px}
.sj-tick{position:absolute;top:101px;width:2px;height:14px;background:#94A3B8;transform:translateX(-50%)}
.sj-tick-label{position:absolute;top:120px;transform:translateX(-50%);font-size:10px;color:var(--muted);font-variant-numeric:tabular-nums}
.sj-arc-svg{position:absolute;left:0;top:0;width:100%;height:150px;overflow:visible;pointer-events:none}
.sj-arc-labels{position:absolute;left:0;top:0;width:100%;height:150px;pointer-events:none}
.sj-arc-label{position:absolute;top:34px;transform:translateX(-50%);font-size:11px;font-weight:800;font-variant-numeric:tabular-nums}
/* marker = a labelled PIN pointing down at the line (not a draggable slider thumb) */
.sj-marker{position:absolute;top:74px;transform:translateX(-50%);z-index:2;display:flex;flex-direction:column;
  align-items:center;transition:left .45s cubic-bezier(.3,.7,.3,1)}
.sj-marker:after{content:'';width:0;height:0;border-left:8px solid transparent;border-right:8px solid transparent;
  border-top:15px solid var(--brand);filter:drop-shadow(0 1px 1px rgba(0,0,0,.3))}
.sj-marker-bubble{margin-bottom:2px;white-space:nowrap;background:var(--brand);color:white;font-size:12px;
  font-weight:800;padding:2px 8px;border-radius:8px;font-variant-numeric:tabular-nums}
.sj-hop{animation:sjhop .45s ease}
@keyframes sjhop{0%{margin-top:0}45%{margin-top:-14px}100%{margin-top:0}}
.sj-intro{font-size:14px;color:var(--text);background:#F1F5F9;border-radius:10px;padding:10px 14px;max-width:520px;text-align:center;line-height:1.45}
.sj-tray-empty{font-size:12px;color:var(--muted);font-style:italic}
.sj-scale-cap{position:absolute;top:132px;font-size:11px;font-weight:700;color:var(--muted)}
.sj-scale-left{left:0}
.sj-scale-right{right:0}
/* controls */
.sj-controls{display:flex;gap:12px;flex-wrap:wrap;justify-content:center}
.sj-btn{min-height:46px;padding:9px 20px;border:2px solid var(--brand);background:white;
  color:var(--brand);border-radius:99px;font-size:15px;font-weight:700;cursor:pointer}
.sj-btn-add{background:var(--brand);color:white}
.sj-btn:hover:not(:disabled){opacity:.92}
.sj-btn:active:not(:disabled){transform:scale(.97)}
.sj-btn:disabled{opacity:.35;cursor:default}
.sj-longform{font-size:17px;font-weight:800;color:var(--text);font-variant-numeric:tabular-nums;text-align:center;letter-spacing:.01em}
.sj-timesform{font-size:16px;font-weight:800;color:var(--brand);font-variant-numeric:tabular-nums;text-align:center}
.sj-change{font-size:16px;font-weight:800;color:#059669;text-align:center}
.sj-predict{display:flex;flex-direction:column;align-items:center;gap:8px;background:#EFF6FF;
  border:1px solid #BFDBFE;border-radius:12px;padding:10px 14px;width:100%;max-width:460px}
.sj-predict-q{font-size:14px;font-weight:700;color:var(--text);text-align:center}
.sj-predict-opts{display:flex;gap:10px;flex-wrap:wrap;justify-content:center}
.sj-predict-btn{min-height:42px;padding:8px 16px;border:2px solid #93C5FD;background:white;color:#1D4ED8;
  border-radius:99px;font-size:14px;font-weight:700;cursor:pointer}
.sj-predict-btn.sel{background:#1D4ED8;color:white;border-color:#1D4ED8}

/* ── MR2 pattern_table ────────────────────────────────────────────────────── */
.pt-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:14px}
.pt-table{border-collapse:collapse;font-size:17px;font-variant-numeric:tabular-nums}
.pt-table td{border:1px solid var(--border);padding:8px 16px;text-align:center}
.pt-expr{font-weight:600;color:var(--text)}
.pt-given .pt-val{color:var(--muted);background:#F8FAFC;font-weight:700}
.pt-input{width:74px;font-size:17px;text-align:center;padding:6px;border:2px solid var(--brand);
  border-radius:8px;font-variant-numeric:tabular-nums}
.pt-input:disabled{border-color:var(--border);background:#F8FAFC}
.pt-correct{background:#DCFCE7}
.pt-correct .pt-input{border-color:#16A34A;color:#166534;font-weight:800}
.pt-wrong .pt-input{border-color:#DC2626}
.pt-step{border:none !important;padding-left:10px !important}
.pt-step-badge{display:inline-block;font-size:12px;font-weight:800;color:#2563EB;background:#EFF6FF;
  border:1px solid #BFDBFE;border-radius:8px;padding:2px 8px;font-variant-numeric:tabular-nums;transition:opacity .25s}
.pt-step-hidden{opacity:0}

/* ── MR4 two_panel_compare ────────────────────────────────────────────────── */
.tpc-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:16px}
.tpc-panels{display:flex;align-items:center;gap:16px;justify-content:center;flex-wrap:wrap}
.tpc-panel{border:2px solid var(--border);border-radius:14px;padding:14px 16px;min-width:150px;
  display:flex;flex-direction:column;align-items:center;gap:10px;background:white}
.tpc-panel.tpc-ok{border-color:#16A34A;background:#F0FDF4}
.tpc-panel.tpc-bad{border-color:#DC2626}
.tpc-label{font-size:13px;font-weight:700;color:var(--muted);text-align:center}
.tpc-expr{font-size:16px;font-weight:700;color:var(--text);text-align:center;font-variant-numeric:tabular-nums}
.tpc-input{width:90px;font-size:18px;text-align:center;padding:8px;border:2px solid var(--brand);
  border-radius:8px;font-variant-numeric:tabular-nums}
.tpc-input:disabled{background:#F8FAFC}
.tpc-relation{font-size:28px;font-weight:900;color:var(--muted);min-width:28px;text-align:center}
.tpc-relation.tpc-eq{color:#16A34A}
.tpc-relation.tpc-neq{color:#DC2626}
.tpc-steps-toggle{margin-top:4px;background:none;border:none;color:var(--brand);font-size:12px;font-weight:700;
  text-decoration:underline;cursor:pointer;padding:2px}
.tpc-steps{margin-top:2px;background:#F8FAFC;border:1px dashed var(--border);border-radius:8px;padding:6px 10px;
  font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;text-align:left}
.tpc-step{padding:1px 0}
.tpc-summary{font-size:15px;font-weight:700;color:var(--muted);font-variant-numeric:tabular-nums;text-align:center}
.tpc-summary-eq{color:#16A34A}
.tpc-summary-neq{color:#DC2626}
.tpc-steplist{display:flex;flex-direction:column;gap:8px;width:100%;margin-top:4px}
.tpc-steprow{display:flex;align-items:center;gap:8px;justify-content:center;padding:3px 6px;border-radius:8px}
.tpc-steplabel{font-size:14px;font-weight:700;color:var(--text);font-variant-numeric:tabular-nums}
.tpc-step-input{width:80px}
.tpc-steprow.tpc-bad{background:#FEF2F2}
.tpc-steprow.tpc-ok-row{background:#F0FDF4}
`;

// ─────────────────────────────────────────────────────────────────────────────
//  JavaScript (frozen engine — vanilla, offline, no CDN)
// ─────────────────────────────────────────────────────────────────────────────

const PLAYER_JS = `
(function () {
'use strict';

// ── Load content ─────────────────────────────────────────────────────────
var CONTENT = JSON.parse(document.getElementById('lesson-data').textContent);

// ── State ────────────────────────────────────────────────────────────────
var lang = (CONTENT.language_set && CONTENT.language_set[0]) || 'en';
var beatIdx = 0;
var wrongAttempts = 0;
var interactionDone = false;
var narAudio = null;

// Production-interaction state (reset every beat)
var _shadeCount = 0;
var _shadeSet = {};
var _painting = false;
var _compose = null;
var _dragTeardown = null;

// ── DOM ──────────────────────────────────────────────────────────────────
var $startScreen = document.getElementById('start-screen');
var $startBadge  = document.getElementById('start-badge');
var $startTitle  = document.getElementById('start-title');
var $startSub    = document.getElementById('start-sub');
var $startBtn    = document.getElementById('start-btn');
var $app         = document.getElementById('app');
var $headerTitle = document.getElementById('header-title');
var $langSelect  = document.getElementById('lang-select');
var $progFill    = document.getElementById('progress-fill');
var $stage       = document.getElementById('visual-stage');
var $interaction = document.getElementById('interaction-layer');
var $toast       = document.getElementById('feedback-toast');
var $replayBtn   = document.getElementById('replay-btn');
var $beatCounter = document.getElementById('beat-counter');
var $nextBtn     = document.getElementById('next-btn');

// ── Locale helper ─────────────────────────────────────────────────────────
function lc(key) {
  var l = (CONTENT.locale && (CONTENT.locale[lang] || CONTENT.locale['en'])) || {};
  return l[key] || key;
}
function t(map) {
  if (!map) return '';
  return map[lang] || map['en'] || '';
}

// ── Init ──────────────────────────────────────────────────────────────────
(function init() {
  var typeLabels = {
    context_model_work:  'Context · Introduction',
    completion_practice: 'Practice · Worked Example',
    misconception_repair:'Repair · Contrast',
    exit:                'Exit · Evidence'
  };
  $startBadge.textContent = typeLabels[CONTENT.experience_type] || CONTENT.experience_type;
  $startTitle.textContent = CONTENT.title;
  $startSub.textContent = lc('tap_to_start') === 'tap_to_start' ? 'Tap to begin' : lc('tap_to_start');
  $headerTitle.textContent = CONTENT.title;

  // Language selector
  CONTENT.language_set.forEach(function(l) {
    var opt = document.createElement('option');
    opt.value = l;
    opt.textContent = {en:'English', hi:'हिंदी', pa:'ਪੰਜਾਬੀ'}[l] || l;
    $langSelect.appendChild(opt);
  });
  $langSelect.value = lang;
  $langSelect.addEventListener('change', function(e) { lang = e.target.value; playBeat(beatIdx); });

  $startBtn.addEventListener('click', beginLesson);
  $replayBtn.addEventListener('click', function() { playBeat(beatIdx); });
  $nextBtn.addEventListener('click', advanceBeat);
})();

function beginLesson() {
  $startScreen.classList.add('hidden');
  $app.classList.remove('hidden');
  playBeat(0);
}

// ── Beat player ───────────────────────────────────────────────────────────
function playBeat(idx) {
  beatIdx = idx;
  wrongAttempts = 0;
  interactionDone = false;
  _activeCard = null;
  _repairFilled = {};

  // Reset production-interaction state + clear any in-flight drag ghost
  _shadeCount = 0;
  _shadeSet = {};
  _painting = false;
  _compose = null;
  if (_dragTeardown) { try { _dragTeardown(); } catch (e) {} _dragTeardown = null; }
  var _ov = document.getElementById('drag-overlay');
  if (_ov) _ov.innerHTML = '';

  var beat = CONTENT.beats[idx];
  var total = CONTENT.beats.length;

  $progFill.style.width = Math.round((idx + 1) / total * 100) + '%';
  $beatCounter.textContent = (idx + 1) + ' / ' + total;

  $interaction.classList.add('hidden');
  $interaction.innerHTML = '';
  hideToast();
  $nextBtn.disabled = true;
  $nextBtn.textContent = lc('continue') === 'continue' ? 'Continue →' : lc('continue') + ' →';

  renderVisualAction(beat.visual_action, beat);
  playNarration(beat);

  if (!beat.interaction) {
    var delay = beat.think_time_ms != null ? beat.think_time_ms : 1600;
    setTimeout(function() { $nextBtn.disabled = false; }, delay);
  }
}

function advanceBeat() {
  if (beatIdx < CONTENT.beats.length - 1) {
    playBeat(beatIdx + 1);
  } else {
    showCompletion();
  }
}

// ── Narration ─────────────────────────────────────────────────────────────
function playNarration(beat) {
  if (narAudio) { narAudio.pause(); narAudio = null; }

  var key  = beat.audio_keys && beat.audio_keys[lang];
  var data = key && CONTENT.audio_manifest && CONTENT.audio_manifest[key];

  if (data) {
    narAudio = new Audio(data);
    narAudio.play().catch(function(){});
    narAudio.addEventListener('ended', function() {
      if (!beat.interaction) {
        var think = beat.think_time_ms != null ? beat.think_time_ms : 500;
        setTimeout(function() { $nextBtn.disabled = false; }, think);
      }
    });
  }

  // Show narration caption if no audio or as subtitle
  var text = t(beat.narration);
  if (text) {
    var cap = document.createElement('p');
    cap.className = 'narration-caption';
    cap.textContent = text;
    $stage.appendChild(cap);
  }
}

// ── Visual renderers ──────────────────────────────────────────────────────
function renderVisualAction(action, beat) {
  $stage.innerHTML = '';

  switch (action.type) {
    case 'static_reveal':    renderStaticReveal(action, beat); break;
    case 'place_value_grid': renderPlaceValueGrid(action, beat); break;
    case 'decimal_area_model': renderDecimalAreaModel(action, beat); break;
    case 'side_by_side':     renderSideBySide(action, beat); break;
    case 'number_line_jump': renderNumberLineJump(action, beat); break;
    case 'number_line_division': renderNumberLineDivision(action, beat); break;
    case 'card_arrange':     renderCardArrange(action, beat); break;
    default:
      $stage.innerHTML = '<p style="color:var(--muted);text-align:center">Unknown visual: ' + action.type + '</p>';
  }

  // Apply signaling after render
  if (beat.signaling && beat.signaling.highlight) {
    beat.signaling.highlight.forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.classList.add('signaled');
    });
  }

  // Wire up interaction
  if (beat.interaction) {
    $interaction.classList.remove('hidden');
    setupInteraction(beat.interaction, beat.feedback_rule || defaultFeedback());
  }
}

function defaultFeedback() {
  return { on_correct: 'green_pop_confetti', on_wrong: 'red_shake', no_lockout: true, hint_after_attempts: 2 };
}

// -- static_reveal ----------------------------------------------------------
function renderStaticReveal(action, beat) {
  var wrap = div('static-reveal');

  action.elements.forEach(function(el, i) {
    var node = div('reveal-el');
    if (action.reveal_mode === 'sequential') {
      node.style.animationDelay = (i * 380) + 'ms';
    }

    switch (el.kind) {
      case 'text':
        node.classList.add('rv-' + (el.style || 'body'));
        node.textContent = t(el.content);
        break;
      case 'math':
        node.classList.add('rv-math');
        if (el.rendered_html) { node.innerHTML = el.rendered_html; } else { node.textContent = el.latex; }
        break;
      case 'svg_inline':
        node.innerHTML = el.markup;
        break;
      case 'gap':
        node.style.height = (el.height_px || 16) + 'px';
        break;
    }
    wrap.appendChild(node);
  });

  $stage.appendChild(wrap);
}

// -- place_value_grid -------------------------------------------------------
var PVG_COLS = ['ones', 'tenths', 'hundredths', 'thousandths'];
var PVG_LABELS = {
  en: { ten_thousands:'Ten thousands', thousands:'Thousands', hundreds:'Hundreds', tens:'Tens', ones:'Ones', tenths:'Tenths', hundredths:'Hundredths', thousandths:'Thousandths' },
  hi: { ten_thousands:'दस हज़ार', thousands:'हज़ार', hundreds:'सैकड़ा', tens:'दहाई', ones:'इकाई', tenths:'दशमांश', hundredths:'सौवां', thousandths:'हज़ारवां' },
  pa: { ten_thousands:'ਦਸ ਹਜ਼ਾਰ', thousands:'ਹਜ਼ਾਰ', hundreds:'ਸੈਂਕੜਾ', tens:'ਦਹਾਈ', ones:'ਇਕਾਈ', tenths:'ਦਸਵਾਂ', hundredths:'ਸੌਵਾਂ', thousandths:'ਹਜ਼ਾਰਵਾਂ' }
};

function parseDecimal(s) {
  var parts = String(s).split('.');
  var dec = (parts[1] || '');
  return {
    ones:       parts[0] || '0',
    tenths:     dec[0]   || '',
    hundredths: dec[1]   || '',
    thousandths:dec[2]   || ''
  };
}

function renderPlaceValueGrid(action, beat) {
  var a = parseDecimal(action.number_a);
  var b = parseDecimal(action.number_b);
  var labels = PVG_LABELS[lang] || PVG_LABELS.en;
  var hl = action.highlight_column;

  // Only show columns where at least one number has a digit
  var activeCols = PVG_COLS.filter(function(c) {
    return a[c] !== '' || b[c] !== '' || c === 'ones';
  });

  var table = document.createElement('table');
  table.className = 'pvg-table';

  // Header row
  var thead = document.createElement('thead');
  var hrow  = document.createElement('tr');
  hrow.appendChild(th('', false)); // row-label column
  activeCols.forEach(function(c) {
    hrow.appendChild(th(labels[c], c === hl));
  });
  thead.appendChild(hrow);
  table.appendChild(thead);

  // Number A row
  var tbody = document.createElement('tbody');
  tbody.appendChild(pvgRow('row-a', action.number_a, a, activeCols, hl));
  // Number B row
  tbody.appendChild(pvgRow('row-b', action.number_b, b, activeCols, hl));
  table.appendChild(tbody);

  var wrap = div('pvg-wrap');
  wrap.appendChild(table);
  $stage.appendChild(wrap);

  // Comparison row
  if (action.show_comparison) {
    var av = parseFloat(action.number_a), bv = parseFloat(action.number_b);
    var sym = av > bv ? '>' : av < bv ? '<' : '=';
    var cmp = div('pvg-compare');
    cmp.textContent = action.number_a + ' ' + sym + ' ' + action.number_b;
    $stage.appendChild(cmp);
  }
}

function pvgRow(cls, label, parsed, cols, hl) {
  var tr = document.createElement('tr');
  tr.className = cls;
  var td0 = document.createElement('td');
  td0.className = 'num-label';
  td0.textContent = label;
  tr.appendChild(td0);
  cols.forEach(function(c) {
    var cell = document.createElement('td');
    var isHl = (c === hl);
    if (isHl) cell.classList.add('hl');
    var digit = (parsed[c] === '') ? '0' : parsed[c];
    if (parsed[c] === '') cell.classList.add('pvg-zero');
    if (isHl) {
      // Wrap the deciding digit so it can blink to draw the eye.
      var span = document.createElement('span');
      span.className = 'pvg-digit-blink';
      span.textContent = digit;
      cell.appendChild(span);
    } else {
      cell.textContent = digit;
    }
    tr.appendChild(cell);
  });
  return tr;
}

function th(text, highlight) {
  var el = document.createElement('th');
  el.textContent = text;
  if (highlight) el.classList.add('hl');
  return el;
}

// -- decimal_area_model -----------------------------------------------------
function renderDecimalAreaModel(action, beat) {
  var wrap = div('dam-wrap');

  if (action.prompt) {
    var prompt = div('dam-prompt');
    prompt.textContent = t(action.prompt);
    wrap.appendChild(prompt);
  }

  var models = div('dam-models');
  (action.models || []).forEach(function(model, idx) {
    models.appendChild(buildDecimalAreaCard(model, idx, !!action.show_hundredths));
  });
  wrap.appendChild(models);

  if (action.comparison) {
    var comparison = div('dam-comparison');
    comparison.textContent = t(action.comparison);
    wrap.appendChild(comparison);
  }

  $stage.appendChild(wrap);
}

function buildDecimalAreaCard(model, idx, showHundredths) {
  var color = model.color || (idx === 0 ? 'rose' : 'green');
  var card = div('dam-card' + (model.emphasize ? ' emph' : '') + (model.is_wrong ? ' wrong' : ''));
  if (model.id) card.id = model.id;

  var label = div('dam-label');
  label.textContent = t(model.label) || model.value;
  card.appendChild(label);

  var caption = div('dam-caption');
  caption.textContent = t(model.caption);
  card.appendChild(caption);

  var grid = div('dam-grid');
  var filled = decimalHundredths(model.value);
  // compare_baseline: cells above the baseline are "extra" — shown in amber to make the difference pop
  var baseline = model.compare_baseline != null ? decimalHundredths(model.compare_baseline) : -1;
  for (var i = 0; i < 100; i++) {
    var cellColor = (baseline >= 0 && i >= baseline && i < filled) ? 'amber' : color;
    var cell = div('dam-cell' + (i < filled ? ' fill-' + cellColor : ''));
    // Cascade: filled cells pop in left-to-right, 25ms apart (70 cells = ~1.75s — visible counting pace)
    if (i < filled) cell.style.animationDelay = (i * 25) + 'ms';
    // Extra cells (above baseline) pop in later so they stand out
    if (baseline >= 0 && i >= baseline && i < filled) {
      cell.style.animationDelay = (baseline * 25 + (i - baseline) * 80) + 'ms';
    }
    grid.appendChild(cell);
  }
  card.appendChild(grid);

  if (showHundredths) {
    var badge = div('dam-badge');
    badge.textContent = filled + '/100';
    card.appendChild(badge);
  }

  return card;
}

function decimalHundredths(value) {
  var n = Number(String(value).trim());
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n * 100)));
}

// -- side_by_side -----------------------------------------------------------
function renderSideBySide(action, beat) {
  var wrap = div('side-by-side');
  wrap.appendChild(buildPanel(action.left, action.label_left, true));
  wrap.appendChild(buildPanel(action.right, action.label_right, false));
  $stage.appendChild(wrap);
}

function buildPanel(panel, labelMap, isLeft) {
  var d = div('sbs-panel ' + (panel.is_wrong ? 'sbs-wrong' : 'sbs-right'));

  if (labelMap) {
    var lbl = div('sbs-label');
    lbl.textContent = t(labelMap);
    d.appendChild(lbl);
  }

  var content = div('sbs-content');
  switch (panel.kind) {
    case 'text':
      content.textContent = t(panel.content);
      break;
    case 'math':
      if (panel.rendered_html) { content.innerHTML = panel.rendered_html; } else { content.textContent = panel.latex; }
      break;
    case 'place_value_grid':
      content.innerHTML = miniPVG(panel.number);
      break;
  }
  d.appendChild(content);
  return d;
}

function miniPVG(numStr) {
  var p = parseDecimal(numStr);
  var cols = PVG_COLS.filter(function(c) { return p[c] !== '' || c === 'ones'; });
  var labels = PVG_LABELS[lang] || PVG_LABELS.en;
  var html = '<table class="pvg-table" style="font-size:12px"><thead><tr>';
  html += '<th></th>';
  cols.forEach(function(c) { html += '<th>' + labels[c] + '</th>'; });
  html += '</tr></thead><tbody><tr>';
  html += '<td class="num-label" style="font-size:12px">' + numStr + '</td>';
  cols.forEach(function(c) { html += '<td style="font-size:16px">' + p[c] + '</td>'; });
  html += '</tr></tbody></table>';
  return html;
}

// -- number_line_jump -------------------------------------------------------
// axis 'x' (default): horizontal line, values run left→right.
// axis 'y': vertical line, values run top→bottom (e.g. depth increasing downward).
function renderNumberLineJump(action, beat) {
  var vertical = action.axis === 'y';
  var W = vertical ? 200 : 520, H = vertical ? 420 : 140, PAD = 36;
  var lineY = 80;              // cross-axis position when horizontal
  var lineX = W / 2;           // cross-axis position when vertical
  var range = action.scale_max - action.scale_min;

  // mainOf(v) = coordinate along the number line's own axis.
  function mainOf(v) {
    var span = vertical ? (H - 2 * PAD) : (W - 2 * PAD);
    return PAD + (v - action.scale_min) / range * span;
  }
  // xOf is kept as the name threaded through animation helpers below —
  // it returns the FULL {x,y} position for value v on the line.
  function xOf(v) {
    return vertical ? { x: lineX, y: mainOf(v) } : { x: mainOf(v), y: lineY };
  }

  var svgNS = 'http://www.w3.org/2000/svg';
  var svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('width', '100%');
  svg.style.maxWidth = W + 'px';
  svg.id = 'nl-svg-' + beatIdx;

  // Number line
  var line = vertical
    ? svgEl(svgNS, 'line', {x1:lineX,y1:PAD,x2:lineX,y2:H-PAD,stroke:'#94A3B8','stroke-width':2})
    : svgEl(svgNS, 'line', {x1:PAD,y1:lineY,x2:W-PAD,y2:lineY,stroke:'#94A3B8','stroke-width':2});
  svg.appendChild(line);

  // Ticks & labels — use integer counting to avoid floating-point accumulation (0.1+0.1+0.1 ≠ 0.3)
  var tickStep = Math.abs(action.step);
  var totalSteps = Math.round((action.scale_max - action.scale_min) / tickStep);
  for (var ti = 0; ti <= totalSteps; ti++) {
    var v = Math.round((action.scale_min + ti * tickStep) * 1e9) / 1e9; // kill float dust
    var m = mainOf(v);
    if (vertical) {
      svg.appendChild(svgEl(svgNS,'line',{x1:lineX-5,y1:m,x2:lineX+5,y2:m,stroke:'#94A3B8','stroke-width':1.5}));
      var lbl = svgEl(svgNS,'text',{x:lineX+12,y:m+4,'text-anchor':'start','font-size':11,fill:'#64748B'});
    } else {
      svg.appendChild(svgEl(svgNS,'line',{x1:m,y1:lineY-5,x2:m,y2:lineY+5,stroke:'#94A3B8','stroke-width':1.5}));
      var lbl = svgEl(svgNS,'text',{x:m,y:lineY+20,'text-anchor':'middle','font-size':11,fill:'#64748B'});
    }
    // Display as clean decimal — strip trailing zeros after rounding to 2dp
    lbl.textContent = parseFloat(v.toFixed(2));
    svg.appendChild(lbl);
  }

  // Trace group
  var traceG = document.createElementNS(svgNS,'g');
  traceG.id = 'nl-traces-' + beatIdx;
  svg.appendChild(traceG);

  // Token or Actor
  // wrap must match the SVG's own box exactly (not the wider .nl-wrap flex
  // container) — the actor <img> below is absolutely positioned using the
  // SVG's local pixel coordinates (0..W), so wrap has to be exactly W wide
  // and centered the same way the SVG is, or the actor drifts off the line.
  var wrap = div('nl-wrap');
  wrap.style.position = 'relative';
  wrap.style.width = W + 'px';
  wrap.style.margin = '0 auto';

  var token = null;
  var actorEl = null;

  if (!action.actor) {
    var p0 = xOf(action.from);
    token = svgEl(svgNS,'circle',{id:'nl-tok-'+beatIdx,cx:p0.x,cy:p0.y,r:10,fill:'#4F46E5',stroke:'white','stroke-width':2.5});
    svg.appendChild(token);
  }

  // Summary text
  var sumText = document.createElementNS(svgNS,'text');
  sumText.setAttribute('id','nl-sum-'+beatIdx);
  sumText.setAttribute('x', W/2);
  sumText.setAttribute('y', H - 8);
  sumText.setAttribute('text-anchor','middle');
  sumText.setAttribute('font-size','13');
  sumText.setAttribute('fill','#4F46E5');
  sumText.setAttribute('font-weight','700');
  sumText.setAttribute('opacity','0');
  svg.appendChild(sumText);

  wrap.appendChild(svg);
  $stage.appendChild(wrap);

  if (action.actor) {
    actorEl = document.createElement('img');
    actorEl.id = 'nl-tok-' + beatIdx;
    actorEl.className = 'movement-actor';
    actorEl.style.position = 'absolute';
    // Let's assume height 60 for actor to clear the line
    actorEl.style.height = '60px';
    if (!vertical) actorEl.style.top = (lineY - 60) + 'px';
    actorEl.style.transformOrigin = 'bottom center';
    wrap.appendChild(actorEl);
    placeActor(actorEl, xOf, action.from, action.actor, 1, vertical); // 1 = positive direction initially
  }

  // Animate after a short delay (let render settle)
  setTimeout(function() {
    if (action.actor) {
      animNLJActor(action, beatIdx, xOf, lineY, W, svgNS, actorEl, vertical);
    } else {
      animNLJ(action, beatIdx, xOf, lineY, W, svgNS, vertical);
    }
  }, 200);
}

function resolveAsset(id) {
  if (CONTENT.image_manifest && CONTENT.image_manifest[id]) return CONTENT.image_manifest[id];
  return id; // fallback
}

// vertical: actor travels along y (top). Direction reversal is expressed via
// flipY / reorient.negative-positive instead of flipX, and there's no bob axis
// conflict since bob is a small extra y-offset added on top of the main-axis position.
function placeActor(el, xOf, value, actor, dir, vertical) {
  var p = xOf(value);
  var flipX = false;
  var flipY = false;

  var facing = actor.facing_default || 'right';
  var isReverse = vertical
    ? ((dir < 0 && facing === 'up') || (dir > 0 && facing !== 'up'))
    : ((dir < 0 && facing === 'right') || (dir > 0 && facing === 'left'));

  if (actor.render === 'static_reorient' && actor.reorient) {
    var r = dir < 0 ? actor.reorient.negative : actor.reorient.positive;
    if (r === 'flipX') flipX = true;
    if (r === 'flipY') flipY = true;
    el.src = resolveAsset(actor.asset_id);
  } else if (actor.render === 'frames' && actor.frames) {
    el.src = resolveAsset(actor.frames.rest);
    if (actor.turn_on_reverse && isReverse) { if (vertical) flipY = true; else flipX = true; }
  } else {
    el.src = resolveAsset(actor.asset_id);
  }

  if (vertical) {
    el.style.left = p.x + 'px';
    el.style.top = p.y + 'px';
    el.style.transform = 'translate(-50%, -50%)' + (flipX ? ' scaleX(-1)' : '') + (flipY ? ' scaleY(-1)' : '');
  } else {
    el.style.left = p.x + 'px';
    el.style.transform = 'translateX(-50%)' + (flipX ? ' scaleX(-1)' : '') + (flipY ? ' scaleY(-1)' : '');
  }
}

function animateActor(el, xOf, from, to, actor, onLanding, vertical) {
  var dir = Math.sign(to - from);
  var start = xOf(from);
  var end = xOf(to);
  var frames = actor.frames;

  if (actor.render !== 'frames' || !frames) {
    // Simple translation
    placeActor(el, xOf, from, actor, dir, vertical);
    var startTime = null;
    var dur = frames ? frames.ms_per_unit : 600;
    dur *= Math.abs(to - from); // if step is > 1 unit, adjust dur? The spec says ms_per_unit is travel time per 1-unit hop. We animate 1 unit at a time.
    function stepAnim(now) {
      if (!startTime) startTime = now;
      var t = Math.min(1, (now - startTime) / dur);
      if (vertical) {
        el.style.top = (start.y + (end.y - start.y) * t) + 'px';
      } else {
        el.style.left = (start.x + (end.x - start.x) * t) + 'px';
      }
      if (t < 1) requestAnimationFrame(stepAnim);
      else {
        if (vertical) el.style.top = end.y + 'px'; else el.style.left = end.x + 'px';
        if (onLanding) onLanding();
      }
    }
    requestAnimationFrame(stepAnim);
    return;
  }

  var durMs = frames.ms_per_unit;
  var cadenceMs = frames.cadence_ms;
  var bobPx = frames.bob_px;
  var isReverse = vertical
    ? ((dir < 0 && actor.facing_default === 'up') || (dir > 0 && actor.facing_default !== 'up'))
    : ((dir < 0 && actor.facing_default === 'right') || (dir > 0 && actor.facing_default === 'left'));
  var flipAxis = actor.turn_on_reverse && isReverse;
  var baseTransform = vertical
    ? 'translate(-50%, -50%)' + (flipAxis ? ' scaleY(-1)' : '')
    : 'translateX(-50%)' + (flipAxis ? ' scaleX(-1)' : '');

  // Pre-flip if needed
  el.style.transform = baseTransform;

  var startTime = null;
  function walkStep(now) {
    if (!startTime) startTime = now;
    var elapsed = now - startTime;
    var t = Math.min(1, elapsed / durMs);

    var frameIdx = Math.floor(elapsed / cadenceMs) % frames.stride.length;
    var bob = Math.abs(Math.sin(t * Math.PI)) * bobPx;

    el.src = resolveAsset(frames.stride[frameIdx]);
    if (vertical) {
      var cy = start.y + (end.y - start.y) * t;
      el.style.left = start.x + 'px';
      el.style.top = cy + 'px';
      el.style.transform = baseTransform + ' translateX(' + bob + 'px)';
    } else {
      var cx = start.x + (end.x - start.x) * t;
      el.style.left = cx + 'px';
      el.style.transform = baseTransform + ' translateY(-' + bob + 'px)';
    }

    if (t < 1) {
      requestAnimationFrame(walkStep);
    } else {
      el.src = resolveAsset(frames.rest);
      if (vertical) { el.style.left = end.x + 'px'; el.style.top = end.y + 'px'; }
      else el.style.left = end.x + 'px';
      el.style.transform = baseTransform;
      if (onLanding) onLanding();
    }
  }
  requestAnimationFrame(walkStep);
}

function animNLJActor(action, idx, xOf, lineY, W, svgNS, actorEl, vertical) {
  var traces = document.getElementById('nl-traces-'+idx);
  var sumT   = document.getElementById('nl-sum-'+idx);
  if (!traces) return;

  var steps = [];
  var pos = action.from;
  var maxIter = 50;
  while (maxIter-- > 0 && (action.step > 0 ? pos < action.to : pos > action.to)) {
    steps.push({from: pos, to: pos + action.step});
    pos += action.step;
  }

  var hopIdx = 0;
  function doHop() {
    if (hopIdx >= steps.length) {
      if (action.summary) {
        sumT.textContent = t(action.summary) || action.summary;
        sumT.setAttribute('opacity','1');
      }
      if (!CONTENT.beats[beatIdx] || !CONTENT.beats[beatIdx].interaction) {
        $nextBtn.disabled = false;
      }
      return;
    }

    var hop = steps[hopIdx];
    var p1 = xOf(hop.from), p2 = xOf(hop.to);
    // Arc bulges perpendicular to the line's own axis: up/down when horizontal,
    // left/right when vertical. 'above' == negative cross-axis direction.
    var bulge = 40 * (action.arc === 'above' ? -1 : 1);
    var cpX = vertical ? p1.x + bulge : (p1.x + p2.x) / 2;
    var cpY = vertical ? (p1.y + p2.y) / 2 : lineY + bulge;

    animateActor(actorEl, xOf, hop.from, hop.to, action.actor, function() {
      // On landing
      if (action.persist_trace) {
        var arc = document.createElementNS(svgNS,'path');
        arc.setAttribute('d','M '+p1.x+' '+p1.y+' Q '+cpX+' '+cpY+' '+p2.x+' '+p2.y);
        arc.setAttribute('fill','none');
        arc.setAttribute('stroke','#818CF8');
        arc.setAttribute('stroke-width','2');
        arc.setAttribute('stroke-dasharray','4 2');
        traces.appendChild(arc);

        if (action.label_each) {
          var lbl = document.createElementNS(svgNS,'text');
          lbl.setAttribute('x', cpX + (vertical ? (action.arc === 'above' ? -14 : 14) : 0));
          lbl.setAttribute('y', vertical ? cpY : (action.arc === 'above' ? cpY - 5 : cpY + 16));
          lbl.setAttribute('text-anchor','middle');
          lbl.setAttribute('font-size','11');
          lbl.setAttribute('fill','#6366F1');
          lbl.setAttribute('font-weight','700');
          lbl.textContent = action.label_each;
          traces.appendChild(lbl);
        }
      }

      var vLbl = document.createElementNS(svgNS,'text');
      vLbl.setAttribute('x', vertical ? p2.x + 20 : p2.x);
      vLbl.setAttribute('y', vertical ? p2.y : lineY - 16);
      vLbl.setAttribute('text-anchor', vertical ? 'start' : 'middle');
      vLbl.setAttribute('font-size','12');
      vLbl.setAttribute('fill','#4F46E5');
      vLbl.setAttribute('font-weight','700');
      vLbl.textContent = hop.to;
      traces.appendChild(vLbl);

      hopIdx++;
      setTimeout(doHop, action.actor.frames ? action.actor.frames.dwell_ms : 140);
    }, vertical);
  }
  doHop();
}

function svgEl(ns, tag, attrs) {
  var el = document.createElementNS(ns, tag);
  Object.keys(attrs).forEach(function(k) { el.setAttribute(k, attrs[k]); });
  return el;
}

function animNLJ(action, idx, xOf, lineY, W, svgNS, vertical) {
  var token  = document.getElementById('nl-tok-'+idx);
  var traces = document.getElementById('nl-traces-'+idx);
  var sumT   = document.getElementById('nl-sum-'+idx);
  if (!token || !traces) return;

  var steps = [];
  var pos = action.from;
  var maxIter = 50;
  while (maxIter-- > 0 && (action.step > 0 ? pos < action.to : pos > action.to)) {
    steps.push({from: pos, to: pos + action.step});
    pos += action.step;
  }

  var hopIdx = 0;

  function doHop() {
    if (hopIdx >= steps.length) {
      if (action.summary) {
        sumT.textContent = t(action.summary) || action.summary;
        sumT.setAttribute('opacity','1');
      }
      if (!CONTENT.beats[beatIdx] || !CONTENT.beats[beatIdx].interaction) {
        $nextBtn.disabled = false;
      }
      return;
    }
    var hop = steps[hopIdx];
    var p1 = xOf(hop.from), p2 = xOf(hop.to);
    var bulge = 40 * (action.arc === 'above' ? -1 : 1);
    var cpX = vertical ? p1.x + bulge : (p1.x + p2.x) / 2;
    var cpY = vertical ? (p1.y + p2.y) / 2 : lineY + bulge;
    var dur = action.pace_ms_per_hop;
    var start = null;

    function step(now) {
      if (!start) start = now;
      var t_ = Math.min((now - start) / dur, 1);
      var e = t_ < .5 ? 2*t_*t_ : -1+(4-2*t_)*t_;
      var cx, cy;
      if (vertical) {
        cy = p1.y + (p2.y - p1.y) * e;
        var bulgeMag = Math.abs(bulge);
        var sign = action.arc === 'below' ? 1 : -1;
        cx = p1.x + Math.sin(e * Math.PI) * bulgeMag * sign;
      } else {
        cx = p1.x + (p2.x - p1.x) * e;
        cy = action.arc === 'below'
          ? lineY + Math.sin(e * Math.PI) * Math.abs(bulge)
          : lineY - Math.sin(e * Math.PI) * Math.abs(bulge);
      }
      token.setAttribute('cx', cx);
      token.setAttribute('cy', cy);

      if (t_ < 1) {
        requestAnimationFrame(step);
      } else {
        token.setAttribute('cx', p2.x);
        token.setAttribute('cy', p2.y);

        // Stamp persistent trace
        if (action.persist_trace) {
          var arc = document.createElementNS(svgNS,'path');
          arc.setAttribute('d','M '+p1.x+' '+p1.y+' Q '+cpX+' '+cpY+' '+p2.x+' '+p2.y);
          arc.setAttribute('fill','none');
          arc.setAttribute('stroke','#818CF8');
          arc.setAttribute('stroke-width','2');
          arc.setAttribute('stroke-dasharray','4 2');
          traces.appendChild(arc);

          if (action.label_each) {
            var lbl = document.createElementNS(svgNS,'text');
            lbl.setAttribute('x', cpX + (vertical ? (action.arc === 'above' ? -14 : 14) : 0));
            lbl.setAttribute('y', vertical ? cpY : (action.arc === 'above' ? cpY - 5 : cpY + 16));
            lbl.setAttribute('text-anchor','middle');
            lbl.setAttribute('font-size','11');
            lbl.setAttribute('fill','#6366F1');
            lbl.setAttribute('font-weight','700');
            lbl.textContent = action.label_each;
            traces.appendChild(lbl);
          }
        }

        // Landing value label
        var vLbl = document.createElementNS(svgNS,'text');
        vLbl.setAttribute('x', vertical ? p2.x + 20 : p2.x);
        vLbl.setAttribute('y', vertical ? p2.y : lineY - 16);
        vLbl.setAttribute('text-anchor', vertical ? 'start' : 'middle');
        vLbl.setAttribute('font-size','12');
        vLbl.setAttribute('fill','#4F46E5');
        vLbl.setAttribute('font-weight','700');
        vLbl.textContent = hop.to;
        traces.appendChild(vLbl);

        hopIdx++;
        setTimeout(doHop, dur * 0.25);
      }
    }
    requestAnimationFrame(step);
  }
  doHop();
}

// -- card_arrange -----------------------------------------------------------
function renderCardArrange(action, beat) {
  var pool = div('card-pool');
  action.cards.forEach(function(card) {
    var c = div('card-item');
    c.draggable = true;
    c.dataset.id = card.id;
    c.textContent = t(card.content);
    c.addEventListener('dragstart', function(e) {
      e.dataTransfer.setData('text/plain', card.id);
    });
    c.addEventListener('click', function() { activateCard(c); });
    pool.appendChild(c);
  });

  var slots = div('card-slots');
  action.target_slots.forEach(function(slot) {
    var s = div('card-slot');
    s.dataset.id = slot.id;
    s.dataset.correct = slot.correct_card;
    s.textContent = t(slot.label) || '?';
    s.addEventListener('dragover', function(e) {
      e.preventDefault();
      s.classList.add('drag-over');
    });
    s.addEventListener('dragleave', function() { s.classList.remove('drag-over'); });
    s.addEventListener('drop', function(e) {
      e.preventDefault();
      s.classList.remove('drag-over');
      var cardId = e.dataTransfer.getData('text/plain');
      dropCard(cardId, slot.id, s, action);
    });
    s.addEventListener('click', function() { tapSlot(s, action); });
    slots.appendChild(s);
  });

  $stage.appendChild(pool);
  $stage.appendChild(slots);
}

var _activeCard = null;
function activateCard(c) {
  if (_activeCard) _activeCard.classList.remove('signaled');
  _activeCard = c;
  c.classList.add('signaled');
}
function tapSlot(s, action) {
  if (!_activeCard) return;
  dropCard(_activeCard.dataset.id, s.dataset.id, s, action);
  _activeCard.classList.remove('signaled');
  _activeCard = null;
}
function dropCard(cardId, slotId, slotEl, action) {
  var slot = action.target_slots.find(function(sl) { return sl.id === slotId; });
  if (!slot) return;
  var isCorrect = (cardId === slot.correct_card);
  if (isCorrect) {
    slotEl.textContent = action.cards.find(function(c){return c.id===cardId;}) ? t(action.cards.find(function(c){return c.id===cardId;}).content) : cardId;
    slotEl.classList.add('correct-pop');
    // Check if all slots filled correctly
    var allDone = action.target_slots.every(function(sl) {
      return document.querySelector('.card-slot[data-id="'+sl.id+'"].correct-pop');
    });
    if (allDone) {
      interactionDone = true;
      launchConfetti();
      setTimeout(function(){ $nextBtn.disabled = false; }, 800);
    }
  } else {
    slotEl.classList.add('wrong-shake');
    setTimeout(function(){ slotEl.classList.remove('wrong-shake'); }, 500);
  }
}

// ── Interaction setup ─────────────────────────────────────────────────────
function setupInteraction(spec, fr) {
  switch (spec.type) {
    case 'choose_reason':        setupChooseReason(spec, fr); break;
    case 'tap':                  setupTap(spec, fr); break;
    case 'drag':                 setupDrag(spec, fr); break;
    case 'repair':               setupRepair(spec, fr); break;
    case 'build_quantity':       setupBuildQuantity(spec, fr); break;
    case 'order_sequence':       setupOrderSequence(spec, fr); break;
    case 'place_on_number_line': setupPlaceOnNumberLine(spec, fr); break;
    case 'compose_number':       setupComposeNumber(spec, fr); break;
    case 'signed_jumps':         setupSignedJumps(spec, fr); break;
    case 'pattern_table':        setupPatternTable(spec, fr); break;
    case 'two_panel_compare':    setupTwoPanelCompare(spec, fr); break;
  }
}

function setupChooseReason(spec, fr) {
  if (spec.prompt) {
    var p = div('interaction-prompt');
    p.textContent = t(spec.prompt);
    $interaction.appendChild(p);
  }
  var grid = div('options-grid');
  spec.options.forEach(function(opt) {
    var btn = document.createElement('button');
    btn.className = 'option-card';
    btn.textContent = t(opt.content);
    btn.dataset.correct = opt.is_correct ? '1' : '0';
    btn.addEventListener('click', function() { handleOptionClick(btn, spec, fr); });
    grid.appendChild(btn);
  });
  $interaction.appendChild(grid);
}

function setupTap(spec, fr) {
  if (spec.prompt) {
    var p = div('interaction-prompt');
    p.textContent = t(spec.prompt);
    $interaction.appendChild(p);
  }
  var grid = div('options-grid');
  var needsFallbackCards = false;
  spec.targets.forEach(function(tgt) {
    var visualTarget = document.getElementById(tgt.id);
    if (visualTarget) {
      visualTarget.classList.add('tap-target');
      visualTarget.dataset.correct = tgt.is_correct ? '1' : '0';
      visualTarget.setAttribute('role', 'button');
      visualTarget.setAttribute('tabindex', '0');
      visualTarget.setAttribute('aria-label', t(tgt.content));
      visualTarget.addEventListener('click', function() { handleOptionClick(visualTarget, spec, fr); });
      visualTarget.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOptionClick(visualTarget, spec, fr);
        }
      });
    } else {
      needsFallbackCards = true;
      var btn = document.createElement('button');
      btn.className = 'option-card';
      btn.id = tgt.id;
      btn.textContent = t(tgt.content);
      btn.dataset.correct = tgt.is_correct ? '1' : '0';
      btn.addEventListener('click', function() { handleOptionClick(btn, spec, fr); });
      grid.appendChild(btn);
    }
  });
  if (needsFallbackCards) $interaction.appendChild(grid);
}

// Real pointer-drag, with the legacy MCQ UI kept as an accessibility fallback.
function setupDrag(spec, fr) {
  if (!('PointerEvent' in window) || spec.fallback === 'mcq') {
    return setupDragFallback(spec, fr);
  }

  if (spec.prompt) {
    var pp = div('interaction-prompt');
    pp.textContent = t(spec.prompt);
    $interaction.appendChild(pp);
  }

  var rail = div('os-rail');
  spec.slots.forEach(function(slot) {
    var s = div('os-slot');
    s.dataset.slotId = slot.id;
    s.dataset.correctItem = slot.correct_item;
    if (t(slot.label)) {
      var sl = div('rv-label');
      sl.textContent = t(slot.label);
      s.appendChild(sl);
    }
    rail.appendChild(s);
  });

  var pool = div('os-pool');
  spec.items.forEach(function(item) {
    var card = div('os-card');
    card.dataset.itemId = item.id;
    card.textContent = item.value != null ? item.value : t(item.content);
    makeDraggable(card, {
      getDropZones: function() { return Array.prototype.slice.call(rail.querySelectorAll('.os-slot')); },
      onDrop: function(zone, handle) {
        if (!zone || zone.classList.contains('filled')) return false;
        var ok = handle.dataset.itemId === zone.dataset.correctItem;
        if (!ok) { zone.classList.add('wrong-shake'); setTimeout(function(){ zone.classList.remove('wrong-shake'); }, 500); showToast('wrong', fr); return false; }
        zone.innerHTML = '';
        zone.appendChild(handle);
        handle.classList.add('placed');
        zone.classList.add('filled');
        zone.classList.add('correct-pop');
        var slotsLeft = rail.querySelectorAll('.os-slot:not(.filled)').length;
        if (slotsLeft === 0) fireGate(true, fr);
        return true;
      }
    });
    pool.appendChild(card);
  });

  var wrap = div('os-wrap');
  wrap.appendChild(rail);
  wrap.appendChild(pool);
  $stage.appendChild(wrap);
}

function setupDragFallback(spec, fr) {
  // Build a choose-reason-style UI as the tap-to-move fallback (per technique 13 §6)
  var p = div('interaction-prompt');
  p.textContent = 'Match each item to the correct slot:';
  $interaction.appendChild(p);

  spec.items.forEach(function(item) {
    var row = div('options-grid');
    var label = div('rv-label');
    label.textContent = t(item.content);
    row.appendChild(label);

    spec.slots.forEach(function(slot) {
      var btn = document.createElement('button');
      btn.className = 'option-card';
      btn.textContent = t(slot.label) || slot.id;
      btn.dataset.correct = (item.id === slot.correct_item) ? '1' : '0';
      btn.addEventListener('click', function() { handleOptionClick(btn, spec, fr); });
      row.appendChild(btn);
    });
    $interaction.appendChild(row);
  });
}

function setupRepair(spec, fr) {
  var wrap = div('repair-wrap');

  var wrongDiv = div('repair-wrong');
  wrongDiv.textContent = t(spec.wrong_expression);
  wrap.appendChild(wrongDiv);

  var p = div('interaction-prompt');
  p.textContent = t(spec.prompt) || 'Fix the mistake:';
  wrap.appendChild(p);

  var blanksWrap = div('repair-blanks');
  spec.blanks.forEach(function(blank) {
    var bw = div('repair-blank-wrap');
    var bLabel = div('repair-blank-label');
    bLabel.textContent = blank.id;
    bw.appendChild(bLabel);

    var optsDiv = div('repair-options');
    blank.options.forEach(function(opt) {
      var btn = document.createElement('button');
      btn.className = 'option-card';
      btn.style.padding = '8px 14px';
      btn.textContent = t(opt.content);
      btn.dataset.correct = opt.is_correct ? '1' : '0';
      btn.dataset.blankId = blank.id;
      btn.addEventListener('click', function() { handleRepairClick(btn, spec, fr); });
      optsDiv.appendChild(btn);
    });
    bw.appendChild(optsDiv);
    blanksWrap.appendChild(bw);
  });
  wrap.appendChild(blanksWrap);
  $interaction.appendChild(wrap);
}

var _repairFilled = {};
function handleRepairClick(btn, spec, fr) {
  if (interactionDone) return;
  var blankId = btn.dataset.blankId;
  var isCorrect = btn.dataset.correct === '1';
  if (isCorrect) {
    btn.classList.add('correct-pop');
    _repairFilled[blankId] = true;
    if (Object.keys(_repairFilled).length >= spec.blanks.length) {
      interactionDone = true;
      showToast('correct', fr);
      if (fr.on_correct === 'green_pop_confetti') launchConfetti();
      var beat = CONTENT.beats[beatIdx];
      setTimeout(function(){ $nextBtn.disabled = false; }, (beat.think_time_ms||800));
    }
  } else {
    wrongAttempts++;
    btn.classList.add('wrong-shake');
    setTimeout(function(){ btn.classList.remove('wrong-shake'); }, 500);
    showToast('wrong', fr);
    if (spec.hint && wrongAttempts >= (fr.hint_after_attempts||2)) showHint(t(spec.hint));
  }
}

function handleOptionClick(btn, spec, fr) {
  if (interactionDone) return;
  var isCorrect = btn.dataset.correct === '1';
  if (isCorrect) {
    btn.classList.add('correct-pop');
    showToast('correct', fr);
    if (fr.on_correct === 'green_pop_confetti') launchConfetti();
    interactionDone = true;
    var beat = CONTENT.beats[beatIdx];
    setTimeout(function(){ $nextBtn.disabled = false; }, (beat.think_time_ms||800));
  } else {
    wrongAttempts++;
    btn.classList.add('wrong-shake');
    setTimeout(function(){ btn.classList.remove('wrong-shake'); }, 500);
    showToast('wrong', fr);
    var hintAfter = fr ? fr.hint_after_attempts : 2;
    var hint = (spec.hint || (spec.options && spec.options[0] && spec.options[0].hint));
    if (t(spec.hint) && wrongAttempts >= hintAfter) showHint(t(spec.hint));
  }
}

// ── Feedback ──────────────────────────────────────────────────────────────
function showToast(type, fr) {
  var text = type === 'correct'
    ? (lc('correct') !== 'correct' ? lc('correct') : '✓ Correct!')
    : (lc('try_again') !== 'try_again' ? lc('try_again') : 'Try again');
  $toast.className = 'feedback-toast feedback-' + type;
  $toast.textContent = text;
  $toast.classList.remove('hidden');
  if (type === 'correct') setTimeout(hideToast, 2000);
}

function hideToast() {
  $toast.classList.add('hidden');
  $toast.className = 'feedback-toast hidden';
}

function showHint(text) {
  if (document.getElementById('hint-box')) return;
  var box = div('hint-box');
  box.id = 'hint-box';
  box.textContent = '💡 ' + text;
  // Production manipulatives render in $stage; recognition options in $interaction.
  var host = $interaction.children.length ? $interaction : $stage;
  host.appendChild(box);
}

// ── Confetti ──────────────────────────────────────────────────────────────
function launchConfetti() {
  var canvas = document.getElementById('confetti-canvas');
  var ctx = canvas.getContext('2d');
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  var particles = [];
  var colors = ['#60A5FA','#34D399','#F87171','#FBBF24','#A78BFA'];
  for (var i = 0; i < 90; i++) {
    particles.push({
      x: Math.random() * canvas.width,
      y: -10 - Math.random() * 20,
      r: Math.random() * 6 + 3,
      color: colors[Math.floor(Math.random() * colors.length)],
      vx: (Math.random() - .5) * 3,
      vy: Math.random() * 3 + 2,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - .5) * .15
    });
  }
  var alive = true;
  setTimeout(function() { alive = false; ctx.clearRect(0,0,canvas.width,canvas.height); }, 2800);
  function draw() {
    if (!alive) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    particles.forEach(function(p) {
      p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r);
      ctx.restore();
    });
    requestAnimationFrame(draw);
  }
  draw();
}

// ── Production interactions (student constructs the answer) ─────────────────

var CHECK_LABEL = { en: 'Check', hi: 'जाँचें', pa: 'ਜਾਂਚੋ' };
function checkLabel() { return CHECK_LABEL[lang] || 'Check'; }

// Shared gate: one place that owns correct/wrong feedback + advancing.
function fireGate(ok, fr, hintText, shakeEl) {
  if (interactionDone) return;
  fr = fr || defaultFeedback();
  var beat = CONTENT.beats[beatIdx];
  if (ok) {
    interactionDone = true;
    showToast('correct', fr);
    if (fr.on_correct === 'green_pop_confetti') launchConfetti();
    setTimeout(function(){ $nextBtn.disabled = false; }, (beat && beat.think_time_ms) || 800);
  } else {
    wrongAttempts++;
    if (shakeEl) {
      shakeEl.classList.add('wrong-shake');
      setTimeout(function(){ shakeEl.classList.remove('wrong-shake'); }, 500);
    }
    showToast('wrong', fr);
    if (hintText && wrongAttempts >= (fr.hint_after_attempts || 2)) showHint(hintText);
  }
}

// Register a teardown into the per-beat chain (cleared in playBeat).
function chainTeardown(fn) {
  var prev = _dragTeardown;
  _dragTeardown = function() { try { fn(); } catch (e) {} if (prev) prev(); };
}

/**
 * Offline pointer-drag helper. Drags a clone ("ghost") inside #drag-overlay so
 * the dragged node escapes the overflow:hidden clipping on the lesson shell.
 * Unifies mouse + touch via Pointer Events. opts:
 *   getDropZones(): el[]   onDrop(zone|null, handle): boolean (true=accept)
 *   axis: 'xy'|'x'   clamp(cx,cy): {x,y}   onMove(cx,cy)   noGhost: bool
 */
function makeDraggable(handle, opts) {
  opts = opts || {};
  handle.style.touchAction = 'none';
  var overlay = document.getElementById('drag-overlay');
  var ghost = null, zones = [], grabDX = 0, grabDY = 0, lastZone = null, srcRect = null;
  var moved = false, startX = 0, startY = 0;
  var DRAG_THRESHOLD = 4;

  function moveGhost(cx, cy) {
    if (!ghost) return;
    var x = cx - grabDX, y = cy - grabDY;
    if (opts.axis === 'x') y = srcRect.top;
    if (opts.clamp) { var c = opts.clamp(cx, cy); if (c) { x = c.x; y = c.y; } }
    ghost.style.transform = 'translate(' + x + 'px,' + y + 'px)';
  }

  function zoneUnder(cx, cy) {
    for (var i = 0; i < zones.length; i++) {
      var r = zones[i].getBoundingClientRect();
      if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) return zones[i];
    }
    return null;
  }

  function createGhost(cx, cy) {
    ghost = handle.cloneNode(true);
    ghost.className = handle.className + ' drag-ghost';
    ghost.style.width = srcRect.width + 'px';
    ghost.style.height = srcRect.height + 'px';
    moveGhost(cx, cy);
    overlay.appendChild(ghost);
    handle.classList.add('drag-source-dim');
  }

  function onMove(e) {
    if (!moved) {
      if (Math.abs(e.clientX - startX) <= DRAG_THRESHOLD && Math.abs(e.clientY - startY) <= DRAG_THRESHOLD) return;
      moved = true;                       // first real movement → begin the drag
      if (!opts.noGhost) createGhost(e.clientX, e.clientY);
    }
    moveGhost(e.clientX, e.clientY);
    if (opts.onMove) opts.onMove(e.clientX, e.clientY);
    if (zones.length) {
      var z = zoneUnder(e.clientX, e.clientY);
      if (z !== lastZone) {
        if (lastZone) lastZone.classList.remove('drag-over');
        if (z) z.classList.add('drag-over');
        lastZone = z;
      }
    }
  }

  function cleanup() {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onUp);
    if (lastZone) { lastZone.classList.remove('drag-over'); lastZone = null; }
  }

  function onDown(e) {
    if (interactionDone || handle.classList.contains('placed')) return;
    e.preventDefault();
    try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    zones = opts.getDropZones ? opts.getDropZones() : [];
    srcRect = handle.getBoundingClientRect();
    grabDX = e.clientX - srcRect.left;
    grabDY = e.clientY - srcRect.top;
    moved = false; startX = e.clientX; startY = e.clientY;  // ghost is created lazily on first move
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  }

  function onUp(e) {
    // A tap with no drag: let the element's own click handler (tap-to-move / select) act.
    // Don't snap-back and don't fire the gate on a no-move release.
    if (!moved) { cleanup(); return; }
    var z = zones.length ? zoneUnder(e.clientX, e.clientY) : null;
    var accepted = opts.onDrop ? opts.onDrop(z, handle) : false;
    if (ghost) {
      if (accepted) {
        if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
        ghost = null;
        handle.classList.remove('drag-source-dim');
      } else {
        ghost.classList.add('snapping');
        ghost.style.transform = 'translate(' + srcRect.left + 'px,' + srcRect.top + 'px)';
        var g = ghost; ghost = null;
        setTimeout(function() {
          if (g && g.parentNode) g.parentNode.removeChild(g);
          handle.classList.remove('drag-source-dim');
        }, 220);
      }
    }
    cleanup();
  }

  handle.addEventListener('pointerdown', onDown);
  chainTeardown(function() {
    handle.removeEventListener('pointerdown', onDown);
    cleanup();
    if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
  });
}

// 1. build_quantity — the child BUILDS a quantity by filling the grid row-by-row.
//    Click or drag to a cell → fills up to there (each full row = one tenth), so
//    reaching 48 is a swipe, not 48 taps. The value ticks up live as a decimal AND
//    a book-style fraction. Hitting the target auto-celebrates (outline + colour + confetti).
function setupBuildQuantity(spec, fr) {
  var total = spec.grid_total || 100;
  var target = spec.target_count;
  var color = spec.color || 'blue';
  var bridgeEnabled = spec.place_value_bridge === true && total === 100;
  if (spec.place_value_bridge === true && total !== 100) {
    console.warn('[build_quantity] place_value_bridge needs grid_total=100; bridge disabled (grid_total=' + total + ').');
  }
  var wrap = div('bq-wrap');

  var prompt = div('interaction-prompt');
  prompt.textContent = t(spec.prompt) || ('Build ' + (target / total).toFixed(2) + '.');
  wrap.appendChild(prompt);

  // ── live readout: the value ONLY, as a decimal AND a book-style fraction (n/total) ──
  // (No "n/target" pill — two different n/x fractions on screen reads as a contradiction.)
  var readout = div('bq-readout');
  var decEl = div('bq-decimal');
  var fracEl = div('bq-fraction');
  readout.appendChild(decEl); readout.appendChild(fracEl);
  function renderReadout(n) {
    decEl.textContent = (n / total).toFixed(2);
    fracEl.innerHTML = '<span class="bq-num">' + n + '</span>' +
      '<span class="bq-bar"></span><span class="bq-den">' + total + '</span>';
  }

  var bridgeEl = null;
  var bridgeCells = null;
  var bridgeLine = null;

  function buildPlaceValueBridge(n) {
    var labels = PVG_LABELS[lang] || PVG_LABELS.en;
    var box = div('bq-bridge');
    box.setAttribute('aria-live', 'polite');

    var table = document.createElement('table');
    table.className = 'pvg-table bq-pv-table';
    var thead = document.createElement('thead');
    var hrow = document.createElement('tr');
    hrow.appendChild(th('', false));
    hrow.appendChild(th(labels.ones, false));
    hrow.appendChild(th(labels.tenths, false));
    hrow.appendChild(th(labels.hundredths, false));
    thead.appendChild(hrow);
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    var row = document.createElement('tr');
    row.className = 'row-a';
    var label = document.createElement('td');
    label.className = 'num-label';
    label.textContent = '0.00';
    row.appendChild(label);

    var ones = document.createElement('td');
    ones.className = 'bq-pv-ones';
    var tenths = document.createElement('td');
    tenths.className = 'bq-pv-tenths';
    var hundredths = document.createElement('td');
    hundredths.className = 'bq-pv-hundredths';
    row.appendChild(ones);
    row.appendChild(tenths);
    row.appendChild(hundredths);
    tbody.appendChild(row);
    table.appendChild(tbody);

    bridgeCells = { label: label, ones: ones, tenths: tenths, hundredths: hundredths };
    bridgeLine = div('bq-bridge-line');
    box.appendChild(table);
    box.appendChild(bridgeLine);
    updatePlaceValueBridge(n, false);
    return box;
  }

  function pulseRegroup(n) {
    if (!bridgeEl || n <= 0 || n % 10 !== 0) return;
    bridgeEl.classList.remove('bq-regroup');
    void bridgeEl.offsetWidth;
    bridgeEl.classList.add('bq-regroup');
    var start = Math.max(0, n - 10);
    for (var j = start; j < n; j++) {
      if (!cells[j]) continue;
      cells[j].classList.remove('bq-regroup-cell');
      void cells[j].offsetWidth;
      cells[j].classList.add('bq-regroup-cell');
    }
    setTimeout(function() {
      if (bridgeEl) bridgeEl.classList.remove('bq-regroup');
      for (var k = start; k < n; k++) if (cells[k]) cells[k].classList.remove('bq-regroup-cell');
    }, 650);
  }

  function updatePlaceValueBridge(n, pulse) {
    if (!bridgeCells || !bridgeLine) return;
    var labels = PVG_LABELS[lang] || PVG_LABELS.en;
    var ones = Math.floor(n / 100);
    var remainder = n % 100;
    var tenths = Math.floor(remainder / 10);
    var hundredths = remainder % 10;
    var decimal = (n / total).toFixed(2);
    bridgeCells.label.textContent = decimal;
    bridgeCells.ones.textContent = String(ones);
    bridgeCells.tenths.textContent = String(tenths);
    bridgeCells.hundredths.textContent = String(hundredths);
    bridgeLine.textContent = ones + ' ' + labels.ones + ' + ' + tenths + ' ' + labels.tenths + ' + ' + hundredths + ' ' + labels.hundredths + ' = ' + decimal;
    if (pulse) pulseRegroup(n);
  }

  // ── grid ──
  var grid = div('bq-grid');
  var cells = [];
  for (var i = 0; i < total; i++) {
    var cell = div('bq-cell c-' + color);
    cell.dataset.i = i;
    grid.appendChild(cell);
    cells.push(cell);
  }
  grid.setAttribute('role', 'slider');
  grid.setAttribute('tabindex', '0');
  grid.setAttribute('aria-valuemin', '0');
  grid.setAttribute('aria-valuemax', String(total));

  var done = false, countTimer = null;
  function celebrate() {
    if (done) return;
    done = true;
    wrap.classList.add('bq-complete');
    grid.classList.add('bq-done');           // green outline + glow + cells flip colour
    fireGate(true, fr);                       // confetti + advance handled by the gate
  }

  // Count the readout from a→b so the value visibly increments (0.10, 0.20, …).
  function tickReadout(a, b) {
    if (countTimer) { clearInterval(countTimer); countTimer = null; }
    var steps = Math.abs(b - a);
    if (steps === 0) { renderReadout(b); return; }
    var dir = b > a ? 1 : -1, cur = a;
    var per = Math.min(45, Math.max(8, Math.round(420 / steps)));
    renderReadout(cur);
    countTimer = setInterval(function() {
      cur += dir; renderReadout(cur);
      if (cur === b) { clearInterval(countTimer); countTimer = null; }
    }, per);
  }

  // Fill cells 0..n-1 (row-major), clear the rest. Newly added cells cascade in.
  function setLevel(n, animate) {
    if (interactionDone) return;
    n = Math.max(0, Math.min(total, n));
    var prev = _shadeCount;
    for (var i = 0; i < total; i++) {
      var on = i < n;
      if (on && !cells[i].classList.contains('on')) {
        cells[i].classList.add('on');
        if (animate && i >= prev) {
          cells[i].style.animationDelay = ((i - prev) * 16) + 'ms';
          cells[i].classList.remove('bq-pop'); void cells[i].offsetWidth; cells[i].classList.add('bq-pop');
        }
      } else if (!on && cells[i].classList.contains('on')) {
        cells[i].classList.remove('on', 'bq-pop', 'bq-ten', 'bq-hundredth', 'bq-one', 'bq-regroup-cell'); cells[i].style.animationDelay = '';
      }
      if (bridgeEnabled) {
        cells[i].classList.remove('bq-ten', 'bq-hundredth', 'bq-one');
        if (on) {
          if (n > 0 && n % 100 === 0) cells[i].classList.add('bq-one');                            // a full whole = 1 one (matches chart ones=1)
          else cells[i].classList.add(i < Math.floor((n % 100) / 10) * 10 ? 'bq-ten' : 'bq-hundredth');
        }
      }
    }
    _shadeCount = n;
    grid.setAttribute('aria-valuenow', String(n));
    if (animate) tickReadout(prev, n); else renderReadout(n);
    if (bridgeEnabled) updatePlaceValueBridge(n, animate && n > prev && n % 10 === 0);
    if (n === target) celebrate();
  }

  function levelFromEvent(e) {
    var el = document.elementFromPoint(e.clientX, e.clientY);
    if (el && el.classList.contains('bq-cell')) return (+el.dataset.i) + 1;
    return null;
  }
  grid.addEventListener('pointerdown', function(e) {
    if (interactionDone) return;
    e.preventDefault();
    _painting = true;
    var idx = (+(e.target.dataset ? e.target.dataset.i : -1));
    if (e.target.classList && e.target.classList.contains('bq-cell')) {
      // click the topmost filled cell to step back one; else fill up to it
      setLevel((idx + 1 === _shadeCount) ? idx : idx + 1, true);
    }
  });
  grid.addEventListener('pointermove', function(e) {
    if (!_painting || interactionDone) return;
    var lvl = levelFromEvent(e);
    if (lvl != null && lvl !== _shadeCount) setLevel(lvl, false);
  });
  grid.addEventListener('keydown', function(e) {
    if (interactionDone) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); setLevel(_shadeCount + 1, true); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); setLevel(_shadeCount - 1, true); }
    else if (e.key === 'PageUp') { e.preventDefault(); setLevel(_shadeCount + 10, true); }
    else if (e.key === 'PageDown') { e.preventDefault(); setLevel(_shadeCount - 10, true); }
  });
  function endPaint() { _painting = false; }
  document.addEventListener('pointerup', endPaint);
  chainTeardown(function() {
    document.removeEventListener('pointerup', endPaint);
    if (countTimer) clearInterval(countTimer);
  });

  renderReadout(0);
  if (bridgeEnabled) {
    var workspace = div('bq-workspace');
    bridgeEl = buildPlaceValueBridge(0);
    workspace.appendChild(grid);
    workspace.appendChild(bridgeEl);
    wrap.appendChild(workspace);
  } else {
    wrap.appendChild(grid);
  }
  wrap.appendChild(readout);
  $stage.appendChild(wrap);
}

// 2. order_sequence — drag/tap decimals into smallest→largest order (the L0 skill).
function setupOrderSequence(spec, fr) {
  var wrap = div('os-wrap');
  if (spec.prompt) { var pp = div('interaction-prompt'); pp.textContent = t(spec.prompt); wrap.appendChild(pp); }

  var n = spec.slot_count || spec.cards.length;
  var sep = spec.order === 'desc' ? ' > ' : ' < ';
  var rail = div('os-rail');
  var slotEls = [];
  for (var i = 0; i < n; i++) {
    var s = div('os-slot'); s.dataset.pos = i;
    rail.appendChild(s); slotEls.push(s);
  }
  var readout = div('prod-readout');
  var pool = div('os-pool');
  var active = null;

  function zones() { return slotEls.concat([pool]); }
  function updateReadout() {
    readout.textContent = slotEls.map(function(sl) {
      var c = sl.querySelector('.os-card'); return c ? c.dataset.value : '?';
    }).join(sep);
  }
  function checkComplete() {
    var allFilled = slotEls.every(function(sl) { return !!sl.querySelector('.os-card'); });
    if (!allFilled) return;
    var sorted = spec.cards.map(function(c) { return Number(c.value); })
      .sort(function(a, b) { return spec.order === 'desc' ? b - a : a - b; });
    var ok = slotEls.every(function(sl, idx) { return Number(sl.querySelector('.os-card').dataset.value) === sorted[idx]; });
    if (ok) { slotEls.forEach(function(sl) { sl.classList.add('correct-pop'); }); fireGate(true, fr); }
    else {
      fireGate(false, fr, t(spec.hint), null);
      slotEls.forEach(function(sl) { sl.classList.add('wrong-shake'); setTimeout(function(){ sl.classList.remove('wrong-shake'); }, 500); });
    }
  }
  function placeCard(card, zone) {
    if (!zone || zone === card.parentNode) return false;
    if (zone.classList.contains('os-slot')) {
      var occ = zone.querySelector('.os-card');
      if (occ && occ !== card) {
        // SWAP: send the occupant back to wherever this card came from.
        var origin = card.parentNode;
        if (origin && origin !== pool) origin.appendChild(occ);
        else pool.appendChild(occ);
        occ.classList.remove('active');
      }
    }
    card.classList.remove('active');
    zone.appendChild(card);
    slotEls.forEach(function(sl) { if (sl.querySelector('.os-card')) sl.classList.add('filled'); else sl.classList.remove('filled'); });
    updateReadout();
    checkComplete();
    return true;
  }

  // shuffle a copy for the pool
  var shuffled = spec.cards.slice();
  for (var k = shuffled.length - 1; k > 0; k--) { var j = Math.floor(Math.random() * (k + 1)); var tmp = shuffled[k]; shuffled[k] = shuffled[j]; shuffled[j] = tmp; }
  shuffled.forEach(function(card) {
    var c = div('os-card');
    c.dataset.itemId = card.id;
    c.dataset.value = card.value;
    c.textContent = card.value;
    c.setAttribute('tabindex', '0');
    c.setAttribute('role', 'button');
    makeDraggable(c, { getDropZones: zones, onDrop: function(zone, handle) { return placeCard(handle, zone); } });
    c.addEventListener('click', function() {
      if (interactionDone) return;
      if (active === c) { c.classList.remove('active'); active = null; }
      else { if (active) active.classList.remove('active'); active = c; c.classList.add('active'); }
    });
    pool.appendChild(c);
  });
  function zoneClick(zone) { return function() { if (active && placeCard(active, zone)) active = null; }; }
  slotEls.forEach(function(sl) { sl.addEventListener('click', zoneClick(sl)); });
  pool.addEventListener('click', function(e) { if (e.target === pool && active && placeCard(active, pool)) active = null; });

  updateReadout();
  wrap.appendChild(rail);
  wrap.appendChild(readout);
  wrap.appendChild(pool);
  $stage.appendChild(wrap);
}

// 3. place_on_number_line — drag a marker to where a decimal sits; tolerance check.
function setupPlaceOnNumberLine(spec, fr) {
  var wrap = div('pnl-wrap');
  if (spec.prompt) { var pp = div('interaction-prompt'); pp.textContent = t(spec.prompt); wrap.appendChild(pp); }
  var readout = div('prod-readout'); readout.textContent = '—';
  var box = div('pnl-track-box');
  var track = div('pnl-track');
  box.appendChild(track);

  var range = spec.scale_max - spec.scale_min;
  var ticks = spec.ticks || 0;
  for (var i = 0; i <= ticks; i++) {
    var frac = ticks ? i / ticks : 0;
    var tk = div('pnl-tick'); tk.style.left = (frac * 100) + '%'; track.appendChild(tk);
    var lb = div('pnl-tick-label'); lb.style.left = (frac * 100) + '%';
    lb.textContent = String(+(spec.scale_min + frac * range).toFixed(2)); track.appendChild(lb);
  }
  var marker = div('pnl-marker'); marker.style.left = '0%';
  marker.setAttribute('tabindex', '0'); marker.setAttribute('role', 'slider');
  track.appendChild(marker);

  var tol = spec.tolerance != null ? spec.tolerance : range / 100;
  var current = spec.scale_min;
  function setFromX(clientX) {
    var r = track.getBoundingClientRect();
    var f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    if (spec.snap_to_ticks && ticks) f = Math.round(f * ticks) / ticks;
    current = spec.scale_min + f * range;
    marker.style.left = (f * 100) + '%';
    readout.textContent = (+current.toFixed(2)).toString();
  }
  function setFromValue(v) {
    current = Math.max(spec.scale_min, Math.min(spec.scale_max, v));
    if (spec.snap_to_ticks && ticks) {
      var f = Math.round(((current - spec.scale_min) / range) * ticks) / ticks;
      current = spec.scale_min + f * range;
    }
    marker.style.left = (((current - spec.scale_min) / range) * 100) + '%';
    readout.textContent = (+current.toFixed(2)).toString();
  }
  makeDraggable(marker, {
    axis: 'x', noGhost: true,
    onMove: function(cx) { setFromX(cx); },
    onDrop: function() { fireGate(Math.abs(current - spec.target) <= tol, fr, t(spec.hint), marker); return true; }
  });
  marker.addEventListener('keydown', function(e) {
    if (interactionDone) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); setFromValue(current + tol); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setFromValue(current - tol); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fireGate(Math.abs(current - spec.target) <= tol, fr, t(spec.hint), marker); }
  });

  wrap.appendChild(readout);
  wrap.appendChild(box);
  $stage.appendChild(wrap);
}

// 4. compose_number — place-value steppers or a typed value; live readout.
function setupComposeNumber(spec, fr) {
  var wrap = div('cn-wrap');
  if (spec.prompt) { var pp = div('interaction-prompt'); pp.textContent = t(spec.prompt); wrap.appendChild(pp); }
  var readout = div('prod-readout');
  var mode = spec.mode || 'steppers';
  var actions = div('prod-actions');
  var checkBtn = document.createElement('button');
  checkBtn.className = 'check-btn';
  checkBtn.textContent = checkLabel();

  if (mode === 'factor_pair_table') {
    var tableTarget = spec.table_target || Number(spec.target);
    var tWrap = div('cn-factor-table');
    var pairs = []; // {left, partner, crossed: boolean}
    var activeLeft = 1;
    var reversalReached = false;
    
    function renderTable() {
      tWrap.innerHTML = '';
      
      // Update Visualization
      leftPane.innerHTML = '';
      if (spec.show_picture_btn !== false) {
        var svgNS = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(svgNS, 'svg');
        var VB_W = 500, VB_H = 400;
        var BALL_R = 14;
        svg.setAttribute('viewBox', '0 0 ' + VB_W + ' ' + VB_H);
        svg.style.width = '100%';
        svg.style.maxHeight = '100%';
        svg.style.maxWidth = '500px';

        // Add defs for gradients
        var defs = document.createElementNS(svgNS, 'defs');
        defs.innerHTML = '<radialGradient id="ballGrad" cx="35%" cy="35%" r="65%"><stop offset="0%" stop-color="#93C5FD"/><stop offset="50%" stop-color="#3B82F6"/><stop offset="100%" stop-color="#1E3A8A"/></radialGradient><radialGradient id="ballGradLeftover" cx="35%" cy="35%" r="65%"><stop offset="0%" stop-color="#FCA5A5"/><stop offset="50%" stop-color="#EF4444"/><stop offset="100%" stop-color="#7F1D1D"/></radialGradient>';
        svg.appendChild(defs);
        
        var perRow = Math.floor(tableTarget / activeLeft);
        var fitted = perRow * activeLeft;
        var leftover = tableTarget - fitted;
        var cols = Math.max(perRow, 1);
        var gapX = Math.min(38, (VB_W - 130) / Math.max(cols, 1));
        var gapY = Math.min(42, (VB_H - 120) / Math.max(activeLeft, 1));
        var rad = Math.max(7, Math.min(BALL_R, gapX/2 - 3, gapY/2 - 3));
        
        var gridW = (cols - 1) * gapX;
        var gridH = (activeLeft - 1) * gapY;
        var centreX = leftover > 0 ? (VB_W/2 - 55) : VB_W/2;
        var startX = centreX - gridW/2;
        var startY = VB_H/2 - gridH/2;
        
        var pts = [];
        for (var i = 0; i < fitted; i++) {
          var rr = Math.floor(i / perRow);
          var cc = i % perRow;
          pts.push({ x: startX + cc*gapX, y: startY + rr*gapY, leftover: false });
        }
        var loX = VB_W - 62;
        var loStartY = VB_H/2 - ((leftover-1)*gapY)/2;
        for (var i = 0; i < leftover; i++) {
          pts.push({ x: loX, y: loStartY + i*gapY, leftover: true });
        }
        
        // Shadows
        pts.forEach(function(p) {
          var sh = document.createElementNS(svgNS, 'circle');
          sh.setAttribute('cx', p.x + 2); sh.setAttribute('cy', p.y + 5);
          sh.setAttribute('r', rad); sh.setAttribute('fill', 'rgba(0,0,0,0.15)');
          svg.appendChild(sh);
        });
        
        // Balls
        pts.forEach(function(p) {
          var c = document.createElementNS(svgNS, 'circle');
          c.setAttribute('cx', p.x); c.setAttribute('cy', p.y);
          c.setAttribute('r', rad);
          c.setAttribute('fill', p.leftover ? 'url(#ballGradLeftover)' : 'url(#ballGrad)');
          svg.appendChild(c);
        });
        
        leftPane.appendChild(svg);
      }
      tWrap.appendChild(leftPane);
      
      var grid = div('cn-factor-grid');
      // Render locked rows
      pairs.forEach(function(p) {
        var cls = 'cn-factor-row';
        if (p.crossed) cls += ' cn-crossed';
        if (reversalReached && p.isReversal) cls += ' cn-repeat-blink';
        var r = div(cls);
        r.innerHTML = '<span>' + p.left + '</span><span>&times;</span><span>' + (p.partner || '?') + '</span><span>=</span><span>' + (p.crossed ? '&ne;' : '') + tableTarget + '</span>';
        grid.appendChild(r);
      });
      
      if (reversalReached) {
        var stopMsg = div('cn-stop-msg');
        if (spec.soft_repeat_prompt) {
          stopMsg.innerHTML = '<p>Did the pairs start repeating?</p>';
          var yBtn = document.createElement('button'); yBtn.textContent = 'Yes, stop here';
          yBtn.addEventListener('click', function() { 
            fireGate(true, fr, t(spec.hint), yBtn); 
            setTimeout(function(){ var n = document.getElementById('next-btn'); if(n) n.click(); }, 1200);
          });
          stopMsg.appendChild(yBtn);
        } else {
          stopMsg.innerHTML = '<p>Let\\'s continue to the next.</p>';
          var stopBtn = document.createElement('button'); stopBtn.textContent = 'Continue';
          stopBtn.addEventListener('click', function() { 
            fireGate(true, fr, t(spec.hint), stopBtn); 
            setTimeout(function(){ var n = document.getElementById('next-btn'); if(n) n.click(); }, 800);
          });
          stopMsg.appendChild(stopBtn);
        }
        grid.appendChild(stopMsg);
      } else {
        // Active row
        var rActive = div('cn-factor-row cn-active-row');
        rActive.innerHTML = '<span>' + activeLeft + '</span><span>&times;</span>';
        var inp = document.createElement('input');
        inp.className = 'cn-factor-input'; inp.type = 'text'; inp.inputMode = 'numeric';
        rActive.appendChild(inp);
        rActive.insertAdjacentHTML('beforeend', '<span>=</span><span>' + tableTarget + '</span>');
        
        var rowActions = div('cn-row-actions');
        var checkRowBtn = document.createElement('button');
        checkRowBtn.textContent = 'Check';
        var crossBtn = document.createElement('button');
        crossBtn.className = 'cn-cross-btn';
        crossBtn.textContent = 'No exact partner';
        
        function verifyRow() {
          if (inp.disabled) return;
          var val = parseInt(inp.value.trim(), 10);
          if (activeLeft * val === tableTarget) {
            // Check if reversal
            var isReversal = false;
            var reversalIndex = -1;
            for (var i = 0; i < pairs.length; i++) {
              if (pairs[i].left === val && pairs[i].partner === activeLeft) {
                isReversal = true;
                reversalIndex = i;
                break;
              }
            }
            if (!isReversal && val <= activeLeft) {
              isReversal = true;
            }
            pairs.push({left: activeLeft, partner: val, crossed: false, isReversal: isReversal});
            inp.disabled = true;
            if (isReversal) {
              reversalReached = true;
              if (reversalIndex >= 0) pairs[reversalIndex].isReversal = true;
            } else {
              activeLeft++;
            }
            renderTable();
          } else {
            inp.classList.add('wrong-shake');
            setTimeout(function() { inp.classList.remove('wrong-shake'); }, 500);
          }
        }
        
        checkRowBtn.addEventListener('click', verifyRow);
        inp.addEventListener('keydown', function(e) { if (e.key === 'Enter') verifyRow(); });
        
        crossBtn.addEventListener('click', function() {
          if (tableTarget % activeLeft !== 0) {
            pairs.push({left: activeLeft, partner: null, crossed: true});
            activeLeft++;
            renderTable();
          } else {
            crossBtn.classList.add('wrong-shake');
            setTimeout(function() { crossBtn.classList.remove('wrong-shake'); }, 500);
          }
        });
        
        rowActions.appendChild(checkRowBtn);
        rowActions.appendChild(crossBtn);
        grid.appendChild(rActive);
        grid.appendChild(rowActions);
        setTimeout(function() { inp.focus(); }, 10);
      }
      
      tWrap.appendChild(grid);
    }
    
    renderTable();
    wrap.appendChild(tWrap);
    // Hide default actions for this mode
    actions.style.display = 'none';
  } else if (mode === 'type') {
    var input = document.createElement('input');
    input.className = 'cn-input'; input.type = 'text'; input.inputMode = 'decimal';
    input.setAttribute('aria-label', t(spec.prompt) || 'Type the number');
    readout.textContent = '—';
    input.addEventListener('input', function() {
      // require_exact_form answers are expressions (e.g. an expanded sum
      // "80000+2000+900+90+4") compared as an exact STRING below. The old
      // digits-and-dot-only sanitizer stripped the '+' signs, making such an
      // answer impossible to enter. Keep +, -, spaces (and .) for exact form.
      if (spec.require_exact_form) {
        input.value = input.value.replace(/[^0-9+\-.\s]/g, '');
        readout.textContent = input.value || '—';
        return;
      }
      var cleaned = input.value.replace(/[^0-9.]/g, '');
      var di = cleaned.indexOf('.');
      if (di >= 0) cleaned = cleaned.slice(0, di + 1) + cleaned.slice(di + 1).replace(/\\./g, '');
      input.value = cleaned;
      readout.textContent = input.value || '—';
    });
    input.addEventListener('keydown', function(e) { if (e.key === 'Enter') { e.preventDefault(); doCheck(); } });
    function doCheck() {
      var v = input.value.trim();
      var ok = spec.require_exact_form ? (v === String(spec.target)) : (Number(v) === Number(spec.target));
      fireGate(ok, fr, t(spec.hint), input);
    }
    checkBtn.addEventListener('click', doCheck);
    wrap.appendChild(readout);
    wrap.appendChild(input);
  } else {
    var places = spec.places || ['ones', 'tenths', 'hundredths'];
    var maxp = spec.max_per_place != null ? spec.max_per_place : 9;
    var labels = PVG_LABELS[lang] || PVG_LABELS.en;
    var weight = { ten_thousands: 10000, thousands: 1000, hundreds: 100, tens: 10, ones: 1, tenths: 0.1, hundredths: 0.01, thousandths: 0.001 };
    _compose = {}; places.forEach(function(p) { _compose[p] = 0; });
    function built() { var s = 0; places.forEach(function(p) { s += (_compose[p] || 0) * weight[p]; }); return s; }
    function refresh() { readout.textContent = (+built().toFixed(3)).toString(); }
    var steppers = div('cn-steppers');
    places.forEach(function(p, idx) {
      if (p !== 'ones' && idx > 0 && places[idx - 1] === 'ones') { var dot = div('cn-dot'); dot.textContent = '.'; steppers.appendChild(dot); }
      var col = div('cn-place');
      var lab = div('cn-place-label'); lab.textContent = labels[p] || p; col.appendChild(lab);
      var up = document.createElement('button'); up.className = 'cn-step-btn'; up.textContent = '▲'; up.setAttribute('aria-label', 'increase ' + p);
      var digit = div('cn-digit'); digit.textContent = '0';
      var down = document.createElement('button'); down.className = 'cn-step-btn'; down.textContent = '▼'; down.setAttribute('aria-label', 'decrease ' + p);
      up.addEventListener('click', function() { if (interactionDone) return; _compose[p] = Math.min(maxp, (_compose[p] || 0) + 1); digit.textContent = _compose[p]; refresh(); });
      down.addEventListener('click', function() { if (interactionDone) return; _compose[p] = Math.max(0, (_compose[p] || 0) - 1); digit.textContent = _compose[p]; refresh(); });
      col.appendChild(up); col.appendChild(digit); col.appendChild(down);
      steppers.appendChild(col);
    });
    refresh();
    checkBtn.addEventListener('click', function() { fireGate(Number(built().toFixed(3)) === Number(spec.target), fr, t(spec.hint), readout); });
    wrap.appendChild(readout);
    wrap.appendChild(steppers);
  }

  actions.appendChild(checkBtn);
  wrap.appendChild(actions);
  $stage.appendChild(wrap);
}

// ── Completion ────────────────────────────────────────────────────────────
function showCompletion() {
  $stage.innerHTML = '';
  var c = div('completion');
  c.innerHTML = '<div class="completion-icon">🎉</div><h2>' +
    (lc('correct') !== 'correct' ? lc('correct') : 'Well done!') +
    '</h2><p>' + CONTENT.title + '</p>';
  $stage.appendChild(c);
  $interaction.classList.add('hidden');
  $nextBtn.disabled = true;
  $nextBtn.textContent = '✓ Done';
  launchConfetti();
}

// ── Integer-multiplication manipulatives (MR1 / MR2 / MR4) ───────────────────

// Format an integer the way the book prints it: plain "-40", "60", "0"
// (no explicit '+' on positives — that matches the book's on-screen notation).
function fmtSigned(n) { return String(n); }
// Signed with an explicit leading '+' for positives — used for CHANGE readouts
// ("+200") and step badges, where the direction of change is the point.
function fmtDelta(n) { return (n > 0 ? '+' : '') + String(n); }

// MR1 — signed_jumps: lay (mode 'add') or remove (mode 'remove') fixed signed
// jumps. Every action is shown THREE ways at once: a physical chip drops onto /
// lifts off a tray, a marker HOPS along the number line, and a big running total
// ticks. Concrete (chips) + spatial (line) + symbolic (total), kept in sync.
function setupSignedJumps(spec, fr) {
  var wrap = div('sj-wrap');
  if (spec.intro) { var introEl = div('sj-intro'); introEl.textContent = t(spec.intro); wrap.appendChild(introEl); }
  if (spec.prompt) { var pp = div('interaction-prompt'); pp.textContent = t(spec.prompt); wrap.appendChild(pp); }

  var jump = Number(spec.jump_value);
  var start = Number(spec.start) || 0;
  var maxJumps = spec.max_jumps != null ? Number(spec.max_jumps) : 12;
  var presetCount = (spec.mode === 'remove') ? (Number(spec.preset_jumps) || 0) : 0;
  // count = number of jump_value jumps currently on the line/tray.
  var count = presetCount;
  var range = spec.scale_max - spec.scale_min;
  var jumpNeg = jump < 0;
  var chipColor = jumpNeg ? '#DC2626' : '#059669';
  var jumpTerm = jumpNeg ? '(' + jump + ')' : String(jump);   // "(-40)" or "60"
  var startNet = start + presetCount * jump;                  // position before the learner acts
  // plain-language labels (metaphor-agnostic; content supplies the words)
  var unitNoun = t(spec.unit_noun) || (jumpNeg ? 'step down' : 'step up');
  var addWord = 'Add a ' + unitNoun;
  var removeWord = 'Remove a ' + unitNoun;

  function net() { return start + count * jump; }
  function xPct(v) {
    var p = (v - spec.scale_min) / range * 100;
    return Math.max(0, Math.min(100, p));
  }

  // ── predict-and-commit gate (ER7) ────────────────────────────────────────
  var needsPredict = !!spec.predict;
  var predicted = !needsPredict;   // if no prediction required, treat as already committed
  var predictedId = null;
  if (needsPredict) {
    var predWrap = div('sj-predict');
    var pq = div('sj-predict-q'); pq.textContent = t(spec.predict.prompt); predWrap.appendChild(pq);
    var popts = div('sj-predict-opts');
    (spec.predict.options || []).forEach(function (o) {
      var b = document.createElement('button');
      b.className = 'sj-predict-btn'; b.type = 'button'; b.textContent = t(o.label);
      b.addEventListener('click', function () {
        if (interactionDone) return;
        predictedId = o.id; predicted = true;
        var all = popts.querySelectorAll('.sj-predict-btn');
        for (var k = 0; k < all.length; k++) all[k].classList.remove('sel');
        b.classList.add('sel');
        redrawLine(false);   // unlock the controls now that a commitment exists
      });
      popts.appendChild(b);
    });
    predWrap.appendChild(popts);
  }

  // ── big running total ──────────────────────────────────────────────────
  var totalWrap = div('sj-total');
  var totalLabel = div('sj-total-label');
  totalLabel.textContent = t(spec.position_label) || (lc('net_label') !== 'net_label' ? lc('net_label') : 'Total');
  var totalNum = div('sj-total-num');
  totalWrap.appendChild(totalLabel); totalWrap.appendChild(totalNum);
  // change-from-start readout (e.g. "Improves by +200") — shown for removal events
  var changeReadout = div('sj-change');
  // symbolic level-raising: repeated-addition long form (add) / removal short form (remove)
  var longform = div('sj-longform');
  // times/short form, e.g. "4 × (-40) = -160"
  var timesLine = div('sj-timesform');

  // ── chip tray ──────────────────────────────────────────────────────────
  var trayWrap = div('sj-tray-wrap');
  var trayLabel = div('sj-tray-label');
  trayLabel.textContent = 'Each ' + unitNoun + ' = ' + fmtSigned(jump);
  var tray = div('sj-tray');
  var trayEmpty = div('sj-tray-empty'); trayEmpty.textContent = 'Each one you add shows up here';
  tray.appendChild(trayEmpty);
  trayWrap.appendChild(trayLabel); trayWrap.appendChild(tray);
  var chipEls = [];
  function makeChip(animate) {
    var chip = div('sj-chip' + (jumpNeg ? ' sj-chip-neg' : ' sj-chip-pos'));
    chip.textContent = fmtSigned(jump);
    if (animate) chip.classList.add('sj-chip-enter');
    tray.appendChild(chip);
    chipEls.push(chip);
  }
  function dropChip() { makeChip(true); }
  function liftChip() {
    var chip = chipEls.pop();
    if (!chip) return;
    chip.classList.add('sj-chip-leave');
    setTimeout(function () { if (chip.parentNode) chip.parentNode.removeChild(chip); }, 260);
  }

  // ── number line (HTML track + SVG arc overlay + hopping marker) ──────────
  var box = div('sj-line-box');
  var track = div('sj-track');
  var axis = div('sj-axis'); track.appendChild(axis);
  // ticks + labels (crisp HTML, not stretched SVG)
  var rawStep = range / 8;
  var mag = Math.pow(10, Math.floor(Math.log(rawStep) / Math.LN10));
  var tickStep = Math.max(1, Math.round(rawStep / mag) * mag);
  var firstTick = Math.ceil(spec.scale_min / tickStep) * tickStep;
  for (var tv = firstTick; tv <= spec.scale_max + 1e-9; tv += tickStep) {
    var tk = div('sj-tick'); tk.style.left = xPct(tv) + '%'; track.appendChild(tk);
    var tl = div('sj-tick-label'); tl.style.left = xPct(tv) + '%'; tl.textContent = String(Math.round(tv)); track.appendChild(tl);
  }
  // arc overlay
  var svgNS = 'http://www.w3.org/2000/svg';
  var arcSvg = document.createElementNS(svgNS, 'svg');
  arcSvg.setAttribute('class', 'sj-arc-svg');
  arcSvg.setAttribute('viewBox', '0 0 1000 150');
  arcSvg.setAttribute('preserveAspectRatio', 'none');
  var arcsG = document.createElementNS(svgNS, 'g');
  arcSvg.appendChild(arcsG);
  track.appendChild(arcSvg);
  var arcLabels = div('sj-arc-labels'); track.appendChild(arcLabels);
  // marker
  var marker = div('sj-marker');
  var bubble = div('sj-marker-bubble'); marker.appendChild(bubble);
  track.appendChild(marker);
  // direction captions so the line reads plainly (e.g. "colder ← → warmer")
  if (spec.scale_caption_left || spec.scale_caption_right) {
    var capL = div('sj-scale-cap sj-scale-left'); capL.textContent = t(spec.scale_caption_left) || '';
    var capR = div('sj-scale-cap sj-scale-right'); capR.textContent = t(spec.scale_caption_right) || '';
    track.appendChild(capL); track.appendChild(capR);
  }
  box.appendChild(track);

  var AXIS_Y = 108; // in the 0..150 viewBox
  function redrawLine(hop) {
    arcsG.innerHTML = '';
    arcLabels.innerHTML = '';
    trayEmpty.style.display = chipEls.length ? 'none' : '';
    for (var i = 0; i < count; i++) {
      var a = start + i * jump, b = start + (i + 1) * jump;
      var xa = xPct(a) * 10, xb = xPct(b) * 10, mid = (xa + xb) / 2;
      var d = 'M ' + xa + ' ' + AXIS_Y + ' Q ' + mid + ' 30 ' + xb + ' ' + AXIS_Y;
      arcsG.appendChild(svgEl(svgNS, 'path', { d: d, fill: 'none', stroke: chipColor, 'stroke-width': 3, opacity: 0.85 }));
      var al = div('sj-arc-label'); al.style.left = (mid / 10) + '%';
      al.textContent = fmtSigned(jump); al.style.color = chipColor;
      arcLabels.appendChild(al);
    }
    marker.style.left = xPct(net()) + '%';
    bubble.textContent = fmtSigned(net());
    if (hop) { marker.classList.add('sj-hop'); setTimeout(function () { marker.classList.remove('sj-hop'); }, 450); }
    totalNum.textContent = fmtSigned(net());
    totalNum.classList.remove('sj-pulse'); void totalNum.offsetWidth; totalNum.classList.add('sj-pulse');
    // ── symbolic level-raising: name what the action just DID ──────────────
    if (spec.mode === 'add') {
      changeReadout.style.display = 'none';
      if (count === 0) { longform.style.display = 'none'; timesLine.style.display = 'none'; }
      else {
        var parts = [];
        for (var li = 0; li < count; li++) parts.push(jumpTerm);
        longform.textContent = parts.join(' + ') + ' = ' + fmtSigned(net());
        longform.style.display = '';
        timesLine.textContent = count + ' × ' + jumpTerm + ' = ' + fmtSigned(net());
        timesLine.style.display = '';
      }
    } else { // remove: the concept is the CHANGE produced by taking jumps away
      timesLine.style.display = 'none';
      var removed = presetCount - count;
      if (removed > 0) {
        var chg = net() - startNet;   // e.g. +200
        changeReadout.textContent = (chg > 0 ? 'Improves by ' : 'Changes by ') + fmtDelta(chg);
        changeReadout.style.display = '';
        // "subtracted 5 × (-40) = +200"
        longform.textContent = 'subtracted ' + removed + ' × ' + jumpTerm + ' = ' + fmtDelta(chg);
        longform.style.display = '';
      } else {
        changeReadout.style.display = 'none';
        longform.style.display = 'none';
      }
    }
    addBtn.disabled = interactionDone || !predicted || count >= maxJumps;
    removeBtn.disabled = interactionDone || !predicted || count <= 0;
    checkBtn.disabled = interactionDone || !predicted;
  }

  // ── controls ─────────────────────────────────────────────────────────────
  var controls = div('sj-controls');
  var addBtn = document.createElement('button');
  addBtn.className = 'sj-btn sj-btn-add';
  addBtn.textContent = addWord + ' (' + fmtSigned(jump) + ')';
  addBtn.addEventListener('click', function () {
    if (interactionDone || count >= maxJumps) return;
    count++; dropChip(); redrawLine(true);
  });
  var removeBtn = document.createElement('button');
  removeBtn.className = 'sj-btn sj-btn-remove';
  removeBtn.textContent = removeWord;
  removeBtn.addEventListener('click', function () {
    if (interactionDone || count <= 0) return;
    count--; liftChip(); redrawLine(true);
  });
  if (spec.mode === 'remove') { controls.appendChild(removeBtn); controls.appendChild(addBtn); }
  else { controls.appendChild(addBtn); controls.appendChild(removeBtn); }

  var actions = div('prod-actions');
  var checkBtn = document.createElement('button');
  checkBtn.className = 'check-btn';
  checkBtn.textContent = checkLabel();
  checkBtn.addEventListener('click', function () {
    if (interactionDone) return;
    var predictedWrong = needsPredict && spec.predict.misconception_option_id &&
      predictedId === spec.predict.misconception_option_id;
    var contrast = (needsPredict && spec.predict.contrast_feedback) ? t(spec.predict.contrast_feedback) : '';
    var ok = net() === Number(spec.target);
    if (ok) {
      addBtn.disabled = true; removeBtn.disabled = true;
      // surface the designed contrast even on a correct action, so the
      // addition-carry-over learner confronts why their prediction was wrong.
      if (predictedWrong && contrast) showHint(contrast);
      fireGate(true, fr, t(spec.hint), box);
    } else if (predictedWrong && contrast) {
      // specific misconception routing — fires immediately, not after 2 generic tries
      wrongAttempts++; showToast('wrong', fr); showHint(contrast);
    } else {
      fireGate(false, fr, t(spec.hint), box);
    }
  });
  actions.appendChild(checkBtn);

  if (needsPredict) wrap.appendChild(predWrap);
  wrap.appendChild(totalWrap);
  wrap.appendChild(changeReadout);
  wrap.appendChild(trayWrap);
  wrap.appendChild(box);
  wrap.appendChild(longform);
  wrap.appendChild(timesLine);
  if (spec.running_expression) { var ex = div('sj-expr'); ex.textContent = spec.running_expression; wrap.appendChild(ex); }
  wrap.appendChild(controls);
  wrap.appendChild(actions);
  $stage.appendChild(wrap);

  // pre-place any preset chips (remove mode) without animation
  for (var pi = 0; pi < count; pi++) makeChip(false);
  redrawLine(false);
}

// MR2 — pattern_table: given rows shown filled; learner types each blank row's
// result in order. A wrong entry breaks the visible constant step.
function setupPatternTable(spec, fr) {
  var wrap = div('pt-wrap');
  if (spec.prompt) { var pp = div('interaction-prompt'); pp.textContent = t(spec.prompt); wrap.appendChild(pp); }

  var table = document.createElement('table');
  table.className = 'pt-table';
  var given = spec.given_rows || [];
  var blanks = spec.blank_rows || [];
  var step = Number(spec.step);
  var solvedCount = 0;
  var cur = 0; // index into blanks of the next row to solve

  // value of the row immediately above blank index bi (for step-break messaging)
  function prevValue(bi) {
    if (bi > 0) return Number(blanks[bi - 1].value);
    return given.length ? Number(given[given.length - 1].value) : null;
  }

  var inputs = [];
  var overallIndex = 0;
  var stepLabel = (step > 0 ? '+' : '') + step;   // e.g. "+4"
  function makeStepBadge() {
    var b = document.createElement('span');
    b.className = 'pt-step-badge';
    b.textContent = '↓ ' + stepLabel;   // going DOWN the table, each result changes by +step
    return b;
  }
  // Each row carries a third cell that shows the constant step from the row above.
  // Given rows reveal it immediately (establishing the pattern); blank rows reveal
  // theirs only once solved (confirming the learner kept the step).
  function addRow(expr, opts) {
    var tr = document.createElement('tr');
    tr.className = 'pt-row' + (opts && opts.given ? ' pt-given' : '');
    var td1 = document.createElement('td'); td1.className = 'pt-expr'; td1.textContent = expr;
    var td2 = document.createElement('td'); td2.className = 'pt-val';
    var td3 = document.createElement('td'); td3.className = 'pt-step';
    var badge = null;
    if (overallIndex > 0) {                 // the first row has no "step from above"
      badge = makeStepBadge();
      if (!(opts && opts.given)) badge.classList.add('pt-step-hidden');
      td3.appendChild(badge);
    }
    tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(td3);
    table.appendChild(tr);
    overallIndex++;
    return { val: td2, badge: badge };
  }

  given.forEach(function (r) {
    var cells = addRow(r.expr, { given: true });
    cells.val.textContent = fmtSigned(Number(r.value));
  });

  blanks.forEach(function (r, bi) {
    var cells = addRow(r.expr, {});
    var input = document.createElement('input');
    input.className = 'pt-input';
    input.type = 'text';
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('aria-label', r.expr);
    input.disabled = bi !== 0;
    cells.val.appendChild(input);
    inputs.push({ input: input, cell: cells.val, badge: cells.badge, row: r, bi: bi });
  });

  function checkRow(entry) {
    if (interactionDone) return;
    var raw = entry.input.value.trim().replace(/[^0-9\-]/g, '');
    if (raw === '' || raw === '-') return;
    var val = Number(raw);
    if (val === Number(entry.row.value)) {
      entry.input.disabled = true;
      entry.cell.classList.add('pt-correct');
      entry.cell.classList.remove('pt-wrong');
      if (entry.badge) entry.badge.classList.remove('pt-step-hidden');
      solvedCount++;
      if (solvedCount >= blanks.length) {
        fireGate(true, fr, t(spec.hint), null);
      } else {
        cur = entry.bi + 1;
        inputs[cur].input.disabled = false;
        inputs[cur].input.focus();
      }
    } else {
      entry.cell.classList.add('pt-wrong');
      entry.input.classList.add('wrong-shake');
      setTimeout(function () { entry.input.classList.remove('wrong-shake'); }, 500);
      // step-break message: did their entry break the constant step?
      var pv = prevValue(entry.bi);
      var msg = t(spec.hint);
      if (pv != null) {
        var expectedStep = Number(entry.row.value) - pv;
        var theirStep = val - pv;
        if (theirStep !== expectedStep) {
          // make the break VISIBLE by echoing the learner's own step vs the constant one
          msg = (lc('step_break') !== 'step_break' ? lc('step_break')
            : 'Your answer makes the step ' + fmtDelta(theirStep) + ', but every step so far is ' + fmtDelta(step) + '.');
        }
      }
      wrongAttempts++;
      showToast('wrong', fr);
      if (msg && wrongAttempts >= (fr.hint_after_attempts || 2)) showHint(msg);
    }
  }

  inputs.forEach(function (entry) {
    entry.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); checkRow(entry); }
    });
    entry.input.addEventListener('blur', function () { checkRow(entry); });
  });

  wrap.appendChild(table);
  var actions = div('prod-actions');
  var checkBtn = document.createElement('button');
  checkBtn.className = 'check-btn';
  checkBtn.textContent = checkLabel();
  checkBtn.addEventListener('click', function () { if (cur < inputs.length) checkRow(inputs[cur]); });
  actions.appendChild(checkBtn);
  wrap.appendChild(actions);
  $stage.appendChild(wrap);
}

// MR4 — two_panel_compare: learner computes LHS and RHS independently, then the
// engine reveals whether they are equal (derived from the true values).
function setupTwoPanelCompare(spec, fr) {
  var wrap = div('tpc-wrap');
  if (spec.prompt) { var pp = div('interaction-prompt'); pp.textContent = t(spec.prompt); wrap.appendChild(pp); }

  var panels = div('tpc-panels');

  function parseInput(inp) {
    var raw = inp.value.trim().replace(/[^0-9\-]/g, '');
    if (raw === '' || raw === '-') return null;
    return Number(raw);
  }

  // Each panel exposes one input PER sub-step the learner must compute. The sign
  // work (e.g. (-20)×(-5) = +100) is theirs; the engine only checks entries.
  function makePanel(side, data) {
    var panel = div('tpc-panel');
    var lab = div('tpc-label'); lab.textContent = t(data.label); panel.appendChild(lab);
    var expr = div('tpc-expr'); expr.textContent = data.expression; panel.appendChild(expr);
    var steps = (data.steps && data.steps.length) ? data.steps : [{ expr: data.expression, value: data.value }];
    var stepInputs = [];
    var list = div('tpc-steplist');
    steps.forEach(function (s) {
      var row = div('tpc-steprow');
      var slab = div('tpc-steplabel'); slab.textContent = s.expr + ' =';
      var input = document.createElement('input');
      input.className = 'tpc-input tpc-step-input';
      input.type = 'text';
      input.setAttribute('inputmode', 'numeric');
      input.setAttribute('aria-label', s.expr);
      input.addEventListener('input', function () { refreshCompareBtn(); refreshSummary(); });
      row.appendChild(slab); row.appendChild(input);
      list.appendChild(row);
      stepInputs.push({ input: input, value: Number(s.value), row: row, expr: s.expr });
    });
    panel.appendChild(list);
    return { panel: panel, stepInputs: stepInputs, data: data, last: stepInputs[stepInputs.length - 1] };
  }

  var left = makePanel('left', spec.left);
  var mid = div('tpc-relation'); mid.textContent = '?';
  var right = makePanel('right', spec.right);
  panels.appendChild(left.panel);
  panels.appendChild(mid);
  panels.appendChild(right.panel);

  function allFilled() {
    var ok = true;
    [left, right].forEach(function (p) { p.stepInputs.forEach(function (si) { if (parseInput(si.input) == null) ok = false; }); });
    return ok;
  }

  // running compare line: echoes each side's FINAL expression = typed value.
  var summary = div('tpc-summary');
  function refreshSummary() {
    var lv = parseInput(left.last.input), rv = parseInput(right.last.input);
    summary.textContent = left.last.expr + ' = ' + (lv == null ? '?' : fmtSigned(lv))
      + '    ' + mid.textContent + '    '
      + right.last.expr + ' = ' + (rv == null ? '?' : fmtSigned(rv));
  }

  var actions = div('prod-actions');
  var cmpBtn = document.createElement('button');
  cmpBtn.className = 'check-btn';
  cmpBtn.textContent = (lc('compare') !== 'compare' ? lc('compare') : 'Compare');
  cmpBtn.disabled = true;
  function refreshCompareBtn() { cmpBtn.disabled = interactionDone || !allFilled(); }
  cmpBtn.addEventListener('click', function () {
    if (interactionDone) return;
    // check EVERY sub-step; mark the specific wrong rows
    var anyWrong = false;
    [left, right].forEach(function (p) {
      p.stepInputs.forEach(function (si) {
        var v = parseInput(si.input);
        if (v === si.value) { si.row.classList.remove('tpc-bad'); si.row.classList.add('tpc-ok-row'); }
        else {
          anyWrong = true;
          si.row.classList.remove('tpc-ok-row'); si.row.classList.add('tpc-bad', 'wrong-shake');
          (function (r) { setTimeout(function () { r.classList.remove('wrong-shake'); }, 500); })(si.row);
        }
      });
    });
    if (anyWrong) {
      wrongAttempts++;
      showToast('wrong', fr);
      if (t(spec.hint) && wrongAttempts >= (fr.hint_after_attempts || 2)) showHint(t(spec.hint));
      return;
    }
    // all sub-steps correct → lock inputs and reveal the relation the learner earned
    [left, right].forEach(function (p) {
      p.panel.classList.remove('tpc-bad'); p.panel.classList.add('tpc-ok');
      p.stepInputs.forEach(function (si) { si.input.disabled = true; });
    });
    var equal = Number(spec.left.value) === Number(spec.right.value);
    mid.textContent = equal ? '=' : '≠';
    mid.classList.add(equal ? 'tpc-eq' : 'tpc-neq');
    summary.classList.add(equal ? 'tpc-summary-eq' : 'tpc-summary-neq');
    refreshSummary();
    fireGate(true, fr, t(spec.hint), null);
  });
  actions.appendChild(cmpBtn);

  wrap.appendChild(panels);
  wrap.appendChild(summary);
  wrap.appendChild(actions);
  refreshSummary();
  $stage.appendChild(wrap);
}

// ── DOM helper ────────────────────────────────────────────────────────────
function div(cls) {
  var el = document.createElement('div');
  el.className = cls;
  return el;
}

})();
`;
