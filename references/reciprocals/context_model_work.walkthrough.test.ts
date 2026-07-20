// @vitest-environment jsdom
// Phase B verification: walk every beat of context_model_work.html end to end,
// trigger each interaction, confirm each beat only auto-advances after
// resolution, and reach the End screen with 0 runtime errors. Also checks the
// static offline/LaTeX/lang-switch constraints from the plan's verification section.
// Classification (proper/improper/whole naming) was removed per user
// direction — the swap/flip engines now solve as soon as the flip completes.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const FILE_PATH = join(__dirname, 'context_model_work.html');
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
    expect(html).not.toMatch(/@font-face[\s\S]*?url\(\s*['"]?https?:/i);
  });

  it('dropdown order is pa -> hi -> en', () => {
    const optionOrder = Array.from(html.matchAll(/<option value="(\w+)">/g)).map((m) => m[1]);
    expect(optionOrder).toEqual(['pa', 'hi', 'en']);
  });

  it('every loc key set is identical across pa/hi/en (no missing strings)', () => {
    const scriptMatch = html.match(/const loc = (\{[\s\S]*?\n\};)/);
    expect(scriptMatch).toBeTruthy();
    // eslint-disable-next-line no-eval
    const loc = (0, eval)('(' + scriptMatch![1].slice(0, -1) + ')');
    const enKeys = Object.keys(loc.en).sort();
    expect(Object.keys(loc.hi).sort()).toEqual(enKeys);
    expect(Object.keys(loc.pa).sort()).toEqual(enKeys);
  });

  it('keeps the verbatim definition, rule, and NOTE wording (en)', () => {
    expect(html).toContain('Reciprocal of a fraction is a fraction obtained by interchanging the places of numerator and denominator.');
    expect(html).toContain('Reciprocal of a fraction is also called multiplicative inverse of the fraction.');
  });

  it('does not classify results as proper/improper/whole (removed per user direction)', () => {
    expect(html).not.toMatch(/top-heavy fraction/i);
    expect(html).not.toMatch(/normal fraction/i);
    expect(html).not.toContain('cat-btn');
    expect(html).not.toContain('bins-row');
    expect(html).not.toMatch(/1\s*[<>]\s*2/);
  });
});

describe('beat walkthrough', () => {
  it('walks all 12 beats to the End screen with 0 runtime errors', () => {
    vi.useFakeTimers();
    try {
      const { errors } = loadPage();
      const $counter = () => document.getElementById('beat-counter')!;
      // No Continue button in this experience — beats auto-advance on a timer
      // once solved/read. Advance by just past each beat's own delay (never by
      // the sum of two delays), otherwise advanceTimersByTime would also fire
      // the next beat's freshly-scheduled timer within the same call and skip
      // a beat.
      const advanceStatic = () => vi.advanceTimersByTime(3300); // static-reveal beats (scheduleAdvance(3200))
      const advanceSolved = () => vi.advanceTimersByTime(1500); // solved/interaction beats (scheduleAdvance(1400))
      const advanceEnd = () => vi.advanceTimersByTime(4100); // recap beat (scheduleAdvance(4000))

      // Lesson defaults to Punjabi (dropdown order pa->hi->en); switch to English
      // for readable assertions below — this also exercises the lang switch.
      const $langSel = document.getElementById('lang-sel') as HTMLSelectElement;
      $langSel.value = 'en';
      $langSel.dispatchEvent(new Event('change', { bubbles: true }));

      expect($counter().textContent).toBe('1 of 12');

      // b1: static reveal, auto-advances after a read pause.
      advanceStatic();
      expect($counter().textContent).toBe('2 of 12');

      // b2: flip_sort card (3/7). Tap flips; Next advances the deck, then auto-advances the beat.
      const card2 = document.querySelector('.deck-card') as HTMLElement;
      click(card2); // flip 3/7 -> 7/3
      const next2 = document.querySelector('.deck-next-btn') as HTMLButtonElement;
      expect(next2.disabled).toBe(false);
      click(next2);
      advanceSolved();
      expect($counter().textContent).toBe('3 of 12');

      // b3: static reveal of 3/7 x 7/3 = 1, auto-advances.
      advanceStatic();
      expect($counter().textContent).toBe('4 of 12');

      // b4: NOTE box, auto-advances.
      advanceStatic();
      expect($counter().textContent).toBe('5 of 12');

      // b5: flip_sort deck of one (4/5). Auto-advances once the deck is done.
      const card5 = document.querySelector('.deck-card') as HTMLElement;
      click(card5); // 4/5 -> 5/4
      const next5 = document.querySelector('.deck-next-btn') as HTMLButtonElement;
      click(next5);
      advanceSolved();
      expect($counter().textContent).toBe('6 of 12');

      // b6: swap_slots drag for 2/5 -> 5/2. Solves immediately on flip, then auto-advances.
      const topSlot6 = document.querySelector('.swap-slot[data-role="top"]') as HTMLElement;
      const frame6 = topSlot6.closest('.swap-frame') as HTMLElement;
      dragTopToBottom(frame6);
      advanceSolved();
      expect($counter().textContent).toBe('7 of 12');

      // b7: whole number 3 -> tap the /1 gate, then auto-advances.
      const denGate7 = document.querySelector('.swap-den-gate') as HTMLElement;
      click(denGate7);
      advanceSolved();
      expect($counter().textContent).toBe('8 of 12');

      // b8: flip 3/1 -> 1/3 via drag. Solves immediately, then auto-advances.
      const topSlot8 = document.querySelector('.swap-slot[data-role="top"]') as HTMLElement;
      const frame8 = topSlot8.closest('.swap-frame') as HTMLElement;
      dragTopToBottom(frame8);
      advanceSolved();
      expect($counter().textContent).toBe('9 of 12');

      // b9: choose_reason MCQ. Wrong answers shake; correct one auto-advances.
      const mcqButtons = Array.from(document.querySelectorAll('.btn-mcq'));
      const wrongBtn = mcqButtons.find((b) => b.textContent === "A whole number's flip is still a whole number.")!;
      click(wrongBtn);
      expect(document.querySelector('.reason-feedback')!.classList.contains('hidden')).toBe(false);
      expect($counter().textContent).toBe('9 of 12');
      // b9_correct renders as rich text — a real inline fraction SVG for "1/3",
      // not the word "by" or a slash — so match on the surrounding prose only.
      const correctBtn = mcqButtons.find((b) => (b.textContent || '').includes('is one part out of three — less than a whole.'))!;
      click(correctBtn);
      advanceSolved();
      expect($counter().textContent).toBe('10 of 12');

      // b10: single mention of the top-heavy case, static reveal, auto-advances.
      advanceStatic();
      expect($counter().textContent).toBe('11 of 12');

      // b11: swap_slots for 5/9 -> 9/5. Solves immediately, then auto-advances.
      const topSlot11 = document.querySelector('.swap-slot[data-role="top"]') as HTMLElement;
      const frame11 = topSlot11.closest('.swap-frame') as HTMLElement;
      dragTopToBottom(frame11);
      advanceSolved();
      expect($counter().textContent).toBe('12 of 12');

      // b12: recap screen, then auto-advances to the End screen.
      advanceEnd();
      expect(document.querySelector('.end-screen')).toBeTruthy();
      expect(document.querySelector('.end-title')!.textContent).toBe('Well done!');

      expect(errors).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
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
    expect(enText).not.toBe(paText);

    $langSel.value = 'pa';
    $langSel.dispatchEvent(new Event('change', { bubbles: true }));
    expect($narration().textContent).toBe(paText);
  });
});
