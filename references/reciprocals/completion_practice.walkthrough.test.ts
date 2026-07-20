// @vitest-environment jsdom
// Phase C verification: walk every beat of completion_practice.html end to end
// (all 18 screens), confirm the swap_slots (#1) engine is reused verbatim with
// no flip_sort (#3) present, and check offline/verbatim/lang-switch constraints.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const FILE_PATH = join(__dirname, 'completion_practice.html');
const html = readFileSync(FILE_PATH, 'utf-8');

function loadPage() {
  document.documentElement.innerHTML = html.replace(/^[\s\S]*?<html[^>]*>/i, '<html>').replace(/<\/html>[\s\S]*$/i, '</html>');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!scriptMatch) throw new Error('no script found');
  const errors: any[] = [];
  window.onerror = (msg) => { errors.push(msg); };
  // eslint-disable-next-line no-eval
  (0, eval)(scriptMatch[1]);
  return { errors };
}

function click(el: Element | null) {
  if (!el) throw new Error('element not found for click');
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}
function pointerdown(el: Element | null, x = 0, y = 0) {
  if (!el) throw new Error('element not found for pointerdown');
  el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }));
}
function pointerup(el: Element | null, x = 0, y = 0) {
  if (!el) throw new Error('element not found for pointerup');
  el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: x, clientY: y }));
}

// jsdom has no layout engine — getBoundingClientRect() is an all-zero rect for
// every element by default, so the real drop-zone rect check in mountSwapSlots
// would always report "not over target". Stub distinct fake rects so a
// pointerdown on top + pointerup(frame) at the bottom slot's position still
// exercises the real drag/drop logic instead of bypassing it.
function stubSwapSlotRects(frame: HTMLElement) {
  const top = frame.querySelector('[data-role="top"]') as HTMLElement;
  const bottom = frame.querySelector('[data-role="bottom"]') as HTMLElement;
  const rectFor = (x: number, y: number) => ({
    left: x, right: x + 74, top: y, bottom: y + 60,
    width: 74, height: 60, x, y, toJSON: () => ({}),
  }) as DOMRect;
  if (top) top.getBoundingClientRect = () => rectFor(0, 0);
  if (bottom) bottom.getBoundingClientRect = () => rectFor(0, 200);
}

// Drags the top slot down onto the bottom slot's stubbed rect and releases there.
function dragTopToBottom(frame: HTMLElement) {
  const topSlot = frame.querySelector('[data-role="top"]') as HTMLElement;
  stubSwapSlotRects(frame);
  pointerdown(topSlot, 0, 0);
  pointerup(frame, 1, 201);
}

beforeEach(() => {
  document.documentElement.innerHTML = '<head></head><body></body>';
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: () => {}, fillRect: () => {}, fillStyle: '',
  } as unknown as CanvasRenderingContext2D);
});

describe('static constraints', () => {
  it('never renders raw LaTeX (\\frac) as text', () => {
    expect(html).not.toContain('\\frac{');
  });

  it('is fully offline — no CDN, fetch, or remote font/asset URLs', () => {
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    expect(html).not.toMatch(/\bfetch\(/);
    expect(html).not.toMatch(/cdn\./i);
  });

  it('dropdown order is pa -> hi -> en', () => {
    const optionOrder = Array.from(html.matchAll(/<option value="(\w+)">/g)).map((m) => m[1]);
    expect(optionOrder).toEqual(['pa', 'hi', 'en']);
  });

  it('reuses mountSwapSlots verbatim and does NOT include mountFlipSort (#1 only, per USER-DECISIONS)', () => {
    expect(html).toContain('function mountSwapSlots(el, config)');
    expect(html).not.toContain('function mountFlipSort');
    expect(html).not.toContain('deck-card');
  });

  it('does not classify results as proper/improper/whole in the swap engine (removed per user direction)', () => {
    expect(html).not.toContain('cat-btn');
    expect(html).not.toContain('catLabels');
  });

  it('keeps the Q6 MCQ and Q7 True/False answer key exact', () => {
    // Q6(i): reciprocal of 3/4 is (b) 4/3 — the correct option must be marked correct:true
    const mcqMatch = html.match(/key: 'b', num: 4, den: 3, correct: true/);
    expect(mcqMatch).toBeTruthy();
    // Q7 answers: (i) True, (ii) False
    expect(html).toContain('mountTrueFalse(true)');
    expect(html).toContain('mountTrueFalse(false)');
  });

  it('renders the Q6 MCQ fraction options as real stacked fraction SVGs, not slash text', () => {
    expect(html).not.toMatch(/mcq_a|mcq_b/);
    expect(html).toMatch(/opt\.num !== undefined/);
  });

  it('does not duplicate the True/False question text inside the interaction panel', () => {
    // mountTrueFalse must not build its own question card — the statement is
    // shown once, via narration, set by the caller before mountTrueFalse runs.
    const fnMatch = html.match(/function mountTrueFalse\(correctIsTrue\) \{([\s\S]*?)\n\}/);
    expect(fnMatch).toBeTruthy();
    expect(fnMatch![1]).not.toMatch(/t\(questionKey\)|t\('tf1_q'\)|t\('tf2_q'\)/);
  });
});

describe('beat walkthrough', () => {
  it('walks all 18 beats to the End screen with 0 runtime errors', () => {
    const { errors } = loadPage();
    const $btnNext = () => document.getElementById('btn-next') as HTMLButtonElement;
    const $counter = () => document.getElementById('beat-counter')!;
    const $langSel = document.getElementById('lang-sel') as HTMLSelectElement;
    $langSel.value = 'en';
    $langSel.dispatchEvent(new Event('change', { bubbles: true }));

    expect($counter().textContent).toBe('1 of 18');

    // b1: static intro, Continue enabled immediately.
    expect($btnNext().disabled).toBe(false);
    click($btnNext());

    // b2-b9: faded rounds — 8 fraction items via swap_slots. Each solves the
    // instant the drag completes (no classification step), and the stage
    // glows the result (real bug found in review: independent rounds used to
    // never update the stage at all — covered by the assertion below too).
    for (let i = 0; i < 8; i++) {
      expect($counter().textContent).toBe((i + 2) + ' of 18');
      expect($btnNext().disabled).toBe(true);
      const topSlot = document.querySelector('.swap-slot[data-role="top"]') as HTMLElement;
      const frame = topSlot.closest('.swap-frame') as HTMLElement;
      dragTopToBottom(frame);
      expect($btnNext().disabled).toBe(false);
      expect(document.querySelectorAll('.stage-content .frac-glow').length).toBeGreaterThan(0);
      click($btnNext());
    }

    // b10-b14: independent rounds — 5 items (2 fractions, 2 whole numbers, 1 fraction).
    for (let i = 0; i < 5; i++) {
      expect($counter().textContent).toBe((i + 10) + ' of 18');
      expect($btnNext().disabled).toBe(true);
      const denGate = document.querySelector('.swap-den-gate') as HTMLElement | null;
      if (denGate) click(denGate); // whole-number /1 gate, if present
      const topSlot = document.querySelector('.swap-slot[data-role="top"]') as HTMLElement;
      const frame = topSlot.closest('.swap-frame') as HTMLElement;
      dragTopToBottom(frame);
      expect($btnNext().disabled).toBe(false);
      // Regression check for the review-flagged bug: the stage must reflect
      // the solved reciprocal, not sit frozen on the starting item.
      expect(document.querySelectorAll('.stage-content .frac-glow').length).toBeGreaterThan(0);
      click($btnNext());
    }

    // b15: Q6-style MCQ — reciprocal of 3/4 is (b) 4/3. Options a/b are now
    // real fraction SVGs (no textContent), so select by structure, not text.
    expect($counter().textContent).toBe('15 of 18');
    expect($btnNext().disabled).toBe(true);
    const mcqButtons = Array.from(document.querySelectorAll('.mcq-wrap .btn-mcq'));
    const fractionMcqButtons = mcqButtons.filter((b) => b.querySelector('.frac-svg'));
    expect(fractionMcqButtons.length).toBe(2);
    function mcqFractionText(btn: Element) {
      return Array.from(btn.querySelectorAll('text')).map((t) => t.textContent).join('/');
    }
    const wrongMcq = fractionMcqButtons.find((b) => mcqFractionText(b) === '3/4')!;
    click(wrongMcq);
    expect($btnNext().disabled).toBe(true);
    const correctMcq = fractionMcqButtons.find((b) => mcqFractionText(b) === '4/3')!;
    click(correctMcq);
    expect($btnNext().disabled).toBe(false);
    click($btnNext());

    // b16: Q7(i) True/False — reciprocal of proper fraction is improper -> True.
    expect($counter().textContent).toBe('16 of 18');
    expect($btnNext().disabled).toBe(true);
    const tfButtons16 = Array.from(document.querySelectorAll('.btn-mcq'));
    const falseBtn16 = tfButtons16.find((b) => b.textContent === 'False')!;
    click(falseBtn16);
    expect($btnNext().disabled).toBe(true);
    const trueBtn16 = tfButtons16.find((b) => b.textContent === 'True')!;
    click(trueBtn16);
    expect($btnNext().disabled).toBe(false);
    click($btnNext());

    // b17: Q7(ii) True/False — reciprocal of whole number is always whole -> False.
    expect($counter().textContent).toBe('17 of 18');
    expect($btnNext().disabled).toBe(true);
    const tfButtons17 = Array.from(document.querySelectorAll('.btn-mcq'));
    const trueBtn17 = tfButtons17.find((b) => b.textContent === 'True')!;
    click(trueBtn17);
    expect($btnNext().disabled).toBe(true);
    const falseBtn17 = tfButtons17.find((b) => b.textContent === 'False')!;
    click(falseBtn17);
    expect($btnNext().disabled).toBe(false);
    click($btnNext());

    // b18: recap + Finish.
    expect($counter().textContent).toBe('18 of 18');
    expect($btnNext().textContent).toBe('Finish');
    expect($btnNext().disabled).toBe(false);
    click($btnNext());
    expect(document.querySelector('.end-screen')).toBeTruthy();

    expect(errors).toEqual([]);
  });

  it('language switch en -> hi -> pa -> en changes visible narration text', () => {
    loadPage();
    const $narration = () => document.getElementById('narration')!;
    const $langSel = document.getElementById('lang-sel') as HTMLSelectElement;

    const paText = $narration().textContent;
    $langSel.value = 'hi';
    $langSel.dispatchEvent(new Event('change', { bubbles: true }));
    const hiText = $narration().textContent;
    expect(hiText).not.toBe(paText);

    $langSel.value = 'en';
    $langSel.dispatchEvent(new Event('change', { bubbles: true }));
    const enText = $narration().textContent;
    expect(enText).not.toBe(hiText);

    $langSel.value = 'pa';
    $langSel.dispatchEvent(new Event('change', { bubbles: true }));
    expect($narration().textContent).toBe(paText);
  });
});
