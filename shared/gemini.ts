import { GoogleGenAI } from '@google/genai';
import { recordGeminiUsage } from './cost-tracker.ts';

export type GeminiClient = GoogleGenAI;

let _client: GeminiClient | null = null;

export function getGeminiClient(): GeminiClient {
  if (_client) return _client;
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) throw new Error('GEMINI_API_KEY environment variable is not set');
  _client = new GoogleGenAI({ apiKey });
  return _client;
}

export const MODELS = {
  flash: 'gemini-3.1-pro-preview',        // structured JSON, translation, narration (promoted from flash to pro)
  tts: 'gemini-2.5-flash-preview-tts',    // audio synthesis
  image: 'gemini-3-pro-image',            // sprite sheet generation
} as const;

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

/**
 * Find the index of the closing bracket that matches the opening bracket at
 * `start`, tracking string literals so braces inside strings don't throw off
 * the depth count. Returns -1 if no match is found.
 */
function findMatchingBracket(raw: string, start: number, openChar: string, closeChar: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) { escaped = false; }
      else if (ch === '\\') { escaped = true; }
      else if (ch === '"') { inString = false; }
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Robustly extract JSON from a model response that may include markdown fences, prose, or trailing garbage. */
function extractJson<T>(raw: string): T {
  // Try direct parse first
  try { return JSON.parse(raw) as T; } catch { /* fall through */ }

  // Find first { or [ and its matching close bracket, ignoring anything after
  // (Gemini's JSON mode occasionally appends stray trailing characters, e.g. an extra `}`).
  const firstBrace = raw.indexOf('{');
  const firstBracket = raw.indexOf('[');
  let start = -1;
  let openChar = '';
  let closeChar = '';
  if (firstBrace >= 0 && (firstBracket < 0 || firstBrace < firstBracket)) {
    start = firstBrace; openChar = '{'; closeChar = '}';
  } else if (firstBracket >= 0) {
    start = firstBracket; openChar = '['; closeChar = ']';
  }

  if (start >= 0) {
    const end = findMatchingBracket(raw, start, openChar, closeChar);
    if (end > start) {
      try { return JSON.parse(raw.slice(start, end + 1)) as T; } catch { /* fall through */ }
    }
  }

  throw new Error(`Could not extract valid JSON from model response (${raw.length} chars):\n${raw.slice(0, 400)}`);
}

const DEFAULT_MAX_OUTPUT_TOKENS = 16384;
// Gemini's own documented ceiling for this model family — escalating past
// this would just fail the same way, so this is where we stop retrying and
// tell the caller the request itself needs to be split smaller instead.
const MAX_OUTPUT_TOKENS_CEILING = 65536;

/**
 * Generate and parse structured JSON. Retries up to 5 times with exponential
 * backoff.
 *
 * A parse failure caused by hitting the token budget (finishReason ===
 * 'MAX_TOKENS') is a DIFFERENT failure mode from genuinely malformed JSON —
 * retrying at the same budget fails the same way every time, since the model
 * is cut off at the same point regardless of what it was about to write.
 * Confirmed against a real run: 4 straight retries of one trilingual,
 * multi-shape visual_action beat all failed identically at
 * maxOutputTokens=16384, burning real API cost on retries that could never
 * have succeeded. So on MAX_TOKENS, the budget itself grows each retry
 * (doubling, capped at MAX_OUTPUT_TOKENS_CEILING) instead of just waiting
 * and repeating the identical request.
 */
export async function generateJson<T>(
  client: GeminiClient,
  prompt: string,
  opts: { model?: string; temperature?: number; label?: string } = {}
): Promise<T> {
  const model = opts.model ?? MODELS.flash;
  const temperature = opts.temperature ?? 0.3;
  const MAX_ATTEMPTS = 5;
  let maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await client.models.generateContent({
        model,
        contents: [{ parts: [{ text: prompt }] }],
        config: { responseMimeType: 'application/json', temperature, maxOutputTokens },
      });

      if (response.usageMetadata) {
        recordGeminiUsage(opts.label ?? model, model, response.usageMetadata);
      }

      const candidate = response.candidates?.[0];
      const raw = candidate?.content?.parts?.[0]?.text ?? '';
      if (!raw) throw new Error(`Empty response from ${model} (finishReason: ${candidate?.finishReason ?? 'unknown'})`);

      try {
        return extractJson<T>(raw);
      } catch (parseErr) {
        if (candidate?.finishReason === 'MAX_TOKENS') {
          const usedBudget = maxOutputTokens;
          maxOutputTokens = Math.min(maxOutputTokens * 2, MAX_OUTPUT_TOKENS_CEILING);
          const willGrow = maxOutputTokens > usedBudget;
          throw new Error(
            `Response truncated by maxOutputTokens=${usedBudget} (finishReason: MAX_TOKENS, ${raw.length} chars received before cutoff).` +
            (willGrow
              ? ` Retrying with maxOutputTokens=${maxOutputTokens}.`
              : ` Already at the ${MAX_OUTPUT_TOKENS_CEILING}-token ceiling — this request needs to ask for less per call (e.g. split into smaller chunks), not just retry.`)
          );
        }
        throw parseErr;
      }
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) throw err;
      const msg = (err as Error).message ?? '';
      // Longer wait for network errors (fetch failed) vs rate limit (429)
      const baseMs = msg.includes('fetch failed') ? 4000 : 1500;
      const delay = baseMs * attempt;
      console.warn(`  [gemini] attempt ${attempt} failed: ${msg}. Retrying in ${delay}ms...`);
      await sleep(delay);
    }
  }
  throw new Error('generateJson: max retries exceeded');
}

/** Style instruction prefixed onto the TTS prompt per language — Gemini's TTS model reads this
 *  as spoken-delivery direction (accent/register), not narration to read aloud, the same way it
 *  reads any other natural-language instruction in the prompt. Without this, 'en' defaults to a
 *  generic US/UK-accented reading, which doesn't match the classroom register the lessons target. */
const TTS_STYLE_INSTRUCTION: Record<string, string> = {
  en: 'Say the following in a warm, natural Indian-English accent, like an Indian schoolteacher speaking to a student: ',
  hi: 'हिंदी में एक गर्मजोशी से भरे स्कूल टीचर की आवाज़ में बोलें: ',
  pa: 'ਇਸ ਨੂੰ ਇੱਕ ਨਿੱਘੇ ਸਕੂਲ ਟੀਚਰ ਦੀ ਆਵਾਜ਼ ਵਿੱਚ ਪੰਜਾਬੀ ਵਿੱਚ ਬੋਲੋ: ',
};

/** Short, natural lead-in prepended only as a late-attempt fallback for very
 *  short lines that the TTS model otherwise returns with no audio. It reads as
 *  a normal spoken cue ("Now …"), so the clip stays natural rather than silent. */
const TTS_SHORT_LEAD_IN: Record<string, string> = {
  en: 'Now, ',
  hi: 'अब, ',
  pa: 'ਹੁਣ, ',
};

/** How many times to attempt one TTS clip. Gemini's TTS model intermittently
 *  returns a response with NO audio part (no exception) — a flaky, per-call
 *  failure, not a systematic one: the same text often succeeds on a later
 *  attempt. Without retry these silently became silent clips (documented gap).
 *  Attempts are cheap relative to a silent lesson beat. */
const TTS_MAX_ATTEMPTS = 7;

/** One synthesis attempt: returns a data URI, or null when the model gave no audio. */
async function generateTtsOnce(
  client: GeminiClient,
  styledText: string,
  voice: string,
): Promise<string | null> {
  const response = await client.models.generateContent({
    model: MODELS.tts,
    contents: [{ parts: [{ text: styledText }] }],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
      },
    } as any,
  });

  if (response.usageMetadata) {
    recordGeminiUsage('tts', MODELS.tts, response.usageMetadata);
  }

  const audioPart = response.candidates?.[0]?.content?.parts?.find(
    (p: any) => p.inlineData?.mimeType?.startsWith('audio/')
  ) as any;

  if (!audioPart?.inlineData?.data) return null;
  return `data:${audioPart.inlineData.mimeType};base64,${audioPart.inlineData.data}`;
}

export interface GenerateTtsOptions {
  /** Gemini prebuilt voice name. */
  voice?: string;
  /** Shared scheduler hook used to pause sibling clip workers after a 429/503. */
  beforeAttempt?: () => Promise<void>;
  /** Reports the retry delay so a bounded worker pool can share the cooldown. */
  onRateLimit?: (retryDelayMs: number) => void;
}

/** Synthesise narration audio, retrying the flaky no-audio failure. Returns a
 *  base64 data URI, or null only after every attempt failed. */
export async function generateTts(
  client: GeminiClient,
  text: string,
  langCode: string,
  options: GenerateTtsOptions = {},
): Promise<string | null> {
  const styledText = (TTS_STYLE_INSTRUCTION[langCode] ?? '') + text;
  const voice = options.voice?.trim() || 'Kore';
  // Escalating prompt shapes across attempts, each targeting a distinct no-audio
  // cause (all confirmed against gemini-2.5-flash-preview-tts):
  //   1-2 styled   — accent/register prefix (best quality when it synthesises);
  //   3-4 bare     — the prefix is a known classifier trip on instruction-shaped
  //                  or symbol-heavy lines, so drop it (accented-default > silence);
  //   5-7 padded   — ultra-short lines (e.g. Punjabi "ਗੁਣਨਫਲ ਬਣਾਓ।") reliably
  //                  return no audio; a short language-appropriate lead-in makes
  //                  them synthesise. Only short clips reach the pad; long ones
  //                  stay bare. Only clips that already failed 4× ever get here.
  const SHORT_TEXT_MAX = 24;
  const isShort = text.trim().length <= SHORT_TEXT_MAX;
  const padded = (TTS_SHORT_LEAD_IN[langCode] ?? '') + text;
  const promptFor = (attempt: number): string =>
    attempt <= 2 ? styledText : (attempt <= 4 || !isShort) ? text : padded;
  for (let attempt = 1; attempt <= TTS_MAX_ATTEMPTS; attempt++) {
    let rateLimited = false;
    const promptText = promptFor(attempt);
    try {
      await options.beforeAttempt?.();
      const uri = await generateTtsOnce(client, promptText, voice);
      if (uri) return uri;
      // No audio in the response — flaky; back off and retry.
    } catch (err) {
      const msg = (err as Error).message ?? '';
      // Rate-limit / quota / overload need SECONDS of backoff, not milliseconds —
      // the common cause of silent clips when two runs share one Gemini key.
      rateLimited = /\b429\b|rate.?limit|resource_exhausted|quota|overload|unavailable|503/i.test(msg);
      console.warn(`  [tts] attempt ${attempt}/${TTS_MAX_ATTEMPTS}${rateLimited ? ' (rate-limited)' : ''} error: ${msg}`);
    }
    // Exponential backoff: no-audio flakes recover fast; rate limits need longer.
    const base = rateLimited ? 3000 : 600;
    const cap = rateLimited ? 45000 : 6000;
    const delay = Math.min(cap, base * 2 ** (attempt - 1));
    // Report even a final-attempt 429 so sibling workers/runs don't immediately
    // stampede the same exhausted provider key after this clip gives up.
    if (rateLimited) options.onRateLimit?.(delay);
    if (attempt < TTS_MAX_ATTEMPTS) {
      await sleep(delay);
    }
  }
  console.warn(`  [tts] gave up after ${TTS_MAX_ATTEMPTS} attempts (no audio) for ${langCode}: "${text.slice(0, 40)}…"`);
  return null;
}
