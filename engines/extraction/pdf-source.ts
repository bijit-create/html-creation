/**
 * PDF loading/slicing for curriculum grounding — pure, deterministic, no API
 * calls. Claude reads the PDF itself (via a native `document` content block,
 * see client.ts's generateStructuredWithDocument) rather than this file
 * extracting text; this file's only job is getting the RIGHT bytes to Claude
 * within its real limits, never silently guessing or truncating when they
 * don't fit.
 *
 * Limits confirmed live against Anthropic's docs this session: 32MB max
 * request size, 100 pages max for 200k-context models (claude-sonnet-5 is
 * one). A single-chapter PDF usually fits; a whole-book PDF usually won't —
 * so an oversized PDF with no page range throws, asking for one, rather than
 * silently sending only the first N pages (which would silently ground the
 * lesson in the wrong chapter).
 */
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import { PDFDocument } from 'pdf-lib';

export const MAX_PDF_PAGES = 100;
export const MAX_PDF_REQUEST_BYTES = 32 * 1024 * 1024;

export interface PdfSlice {
  /** Base64-encoded PDF bytes, ready for a document content block. */
  base64Data: string;
  /** Page count of the slice actually produced (not the original document). */
  pageCount: number;
  /** sha256 of the slice's raw bytes, truncated to 16 hex chars — same
   *  truncation convention as ArtifactStore.key(), though this is an
   *  independent hash used only to make the research cache key sensitive to
   *  the PDF's actual content, not its file path. */
  contentHash: string;
}

/** Parses "42-47" (1-based, inclusive). Throws on anything malformed or reversed —
 *  never guesses a range from a partial/ambiguous input. */
export function parsePageRange(pageRange: string): { start: number; end: number } {
  const match = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(pageRange);
  if (!match) {
    throw new Error(`Malformed page range "${pageRange}" — expected "start-end", e.g. "42-47".`);
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (start < 1 || end < start) {
    throw new Error(`Invalid page range "${pageRange}" — start must be >=1 and end must be >= start.`);
  }
  return { start, end };
}

/**
 * Loads a PDF from disk and, if a page range is given, slices it down to
 * exactly those pages. If no range is given:
 *   - a PDF within MAX_PDF_PAGES is used whole;
 *   - a PDF exceeding MAX_PDF_PAGES throws, asking the caller for a range —
 *     never silently sends only the first MAX_PDF_PAGES pages, which could
 *     ground the lesson in the wrong chapter without anyone noticing.
 * After slicing, the FINAL base64 payload is also checked against
 * MAX_PDF_REQUEST_BYTES — a small page count of photographed textbook pages
 * can still be large in bytes.
 */
export async function loadAndSlicePdf(pdfPath: string, pageRange?: string): Promise<PdfSlice> {
  const originalBytes = fs.readFileSync(pdfPath);
  const originalDoc = await PDFDocument.load(originalBytes);
  const originalPageCount = originalDoc.getPageCount();

  let slicedBytes: Uint8Array;
  let pageCount: number;

  if (pageRange) {
    const { start, end } = parsePageRange(pageRange);
    if (end > originalPageCount) {
      throw new Error(
        `Page range "${pageRange}" exceeds this PDF's actual page count (${originalPageCount}).`
      );
    }
    // The page ceiling applies to the SLICE too, not just the no-range branch.
    // Without this, a range like "1-400" slices 400 pages and (if under the
    // byte cap) ships them, guaranteeing an API failure after the upload is
    // already spent. Fail loudly and early instead.
    const requestedPages = end - start + 1;
    if (requestedPages > MAX_PDF_PAGES) {
      throw new Error(
        `Page range "${pageRange}" selects ${requestedPages} pages, over Claude's ${MAX_PDF_PAGES}-page ceiling ` +
        `for this model. Narrow the range to a single chapter/stage.`
      );
    }
    const indices = Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i);
    const slicedDoc = await PDFDocument.create();
    const copiedPages = await slicedDoc.copyPages(originalDoc, indices);
    for (const page of copiedPages) slicedDoc.addPage(page);
    slicedBytes = await slicedDoc.save();
    pageCount = slicedDoc.getPageCount();
  } else if (originalPageCount > MAX_PDF_PAGES) {
    throw new Error(
      `"${pdfPath}" has ${originalPageCount} pages, over Claude's ${MAX_PDF_PAGES}-page ceiling for this ` +
      `model. Supply a page range (e.g. "42-47") for the specific chapter/stage instead of sending the ` +
      `whole book — never guessed automatically, since picking the wrong pages would silently ground the ` +
      `lesson in the wrong chapter.`
    );
  } else {
    slicedBytes = originalBytes;
    pageCount = originalPageCount;
  }

  const base64Data = Buffer.from(slicedBytes).toString('base64');
  // Roughly matches the real HTTP request size, which is what Anthropic's ceiling governs.
  if (Buffer.byteLength(base64Data, 'utf8') > MAX_PDF_REQUEST_BYTES) {
    throw new Error(
      `The ${pageCount}-page slice of "${pdfPath}" is still over the ${MAX_PDF_REQUEST_BYTES / (1024 * 1024)}MB ` +
      `request-size ceiling even after slicing (likely large scanned/photographed pages) — supply a smaller ` +
      `page range.`
    );
  }

  // Hashed from the ORIGINAL bytes + page range, NOT slicedBytes. pdf-lib's
  // PDFDocument.create()/.save() stamps a live CreationDate/ModificationDate
  // (new Date()) into the output on every call — confirmed live: two slices
  // of the identical (pdfPath, pageRange) taken even ~1-2s apart produce
  // DIFFERENT sliced bytes and therefore different hashes. Two independent
  // callers slicing the same source (e.g. book-objective-extraction.agent.ts
  // and curriculum-extraction.agent.ts, now separated by a whole Claude API
  // call's worth of wall-clock time) must get the SAME contentHash for the
  // hash-consistency check in research-brief.agent.ts to mean anything —
  // hashing the deterministic inputs (source bytes + range) instead of the
  // non-deterministic output achieves that, while still correctly changing
  // when the actual source file or range changes.
  const contentHash = crypto.createHash('sha256')
    .update(originalBytes)
    .update(pageRange ?? '')
    .digest('hex')
    .slice(0, 16);
  return { base64Data, pageCount, contentHash };
}
