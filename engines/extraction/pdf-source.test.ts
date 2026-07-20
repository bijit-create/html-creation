import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { describe, it, expect, afterEach } from 'vitest';
import { parsePageRange, loadAndSlicePdf, MAX_PDF_PAGES } from './pdf-source.ts';

async function makeSyntheticPdf(pageCount: number): Promise<string> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage([200, 200]);
  const bytes = await doc.save();
  const p = path.join(os.tmpdir(), `pdf-source-test-${pageCount}-${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(p, bytes);
  return p;
}

describe('parsePageRange', () => {
  it('parses a valid range', () => {
    expect(parsePageRange('42-47')).toEqual({ start: 42, end: 47 });
  });

  it('tolerates surrounding whitespace', () => {
    expect(parsePageRange(' 1 - 5 ')).toEqual({ start: 1, end: 5 });
  });

  it('throws on malformed input', () => {
    expect(() => parsePageRange('page 42')).toThrow();
    expect(() => parsePageRange('42')).toThrow();
    expect(() => parsePageRange('42,47')).toThrow();
  });

  it('throws on a reversed range', () => {
    expect(() => parsePageRange('47-42')).toThrow();
  });

  it('throws on a zero or negative start', () => {
    expect(() => parsePageRange('0-5')).toThrow();
  });
});

describe('loadAndSlicePdf', () => {
  const tmpFiles: string[] = [];
  afterEach(() => { for (const f of tmpFiles) fs.rmSync(f, { force: true }); tmpFiles.length = 0; });

  it('slices exactly the requested page range from a small synthetic PDF', async () => {
    const p = await makeSyntheticPdf(5);
    tmpFiles.push(p);
    const slice = await loadAndSlicePdf(p, '2-4');
    expect(slice.pageCount).toBe(3);
  });

  it('uses the whole document when no range is given and it is within the page ceiling', async () => {
    const p = await makeSyntheticPdf(50);
    tmpFiles.push(p);
    const slice = await loadAndSlicePdf(p);
    expect(slice.pageCount).toBe(50);
  });

  it('throws — never silently truncates — when the PDF exceeds the page ceiling with no range given', async () => {
    const p = await makeSyntheticPdf(MAX_PDF_PAGES + 50);
    tmpFiles.push(p);
    await expect(loadAndSlicePdf(p)).rejects.toThrow(/page range/i);
  });

  it('throws when a supplied page range exceeds the document\'s actual page count', async () => {
    const p = await makeSyntheticPdf(5);
    tmpFiles.push(p);
    await expect(loadAndSlicePdf(p, '2-10')).rejects.toThrow(/exceeds/i);
  });

  it('produces a deterministic content hash for identical bytes', async () => {
    const p = await makeSyntheticPdf(3);
    tmpFiles.push(p);
    const a = await loadAndSlicePdf(p);
    const b = await loadAndSlicePdf(p);
    expect(a.contentHash).toBe(b.contentHash);
  });

  it('produces a different content hash for a different document', async () => {
    const p1 = await makeSyntheticPdf(3);
    const p2 = await makeSyntheticPdf(4);
    tmpFiles.push(p1, p2);
    const a = await loadAndSlicePdf(p1);
    const b = await loadAndSlicePdf(p2);
    expect(a.contentHash).not.toBe(b.contentHash);
  });
});
