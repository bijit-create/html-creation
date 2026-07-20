/**
 * C2 — Offline Critic  (static TypeScript — no LLM)
 *
 * Verifies the generated HTML contains NO network dependencies:
 *   - No CDN <script> or <link> tags
 *   - No https:// URLs in the HTML source
 *   - No runtime fetch() calls
 *   - No @import with external URLs
 *   - No Google Fonts or similar remote font references
 *
 * Blocks on any violation — offline constraint is non-negotiable.
 */

import type { CriticVerdict, CriticFinding } from '../types.ts';

const BLOCK_PATTERNS: { pattern: RegExp; message: string }[] = [
  // Any http(s):// scheme EXCEPT the W3C SVG/XML namespace URIs (identifier
  // strings, not network requests). The negative lookahead on the hostname
  // means a broken-up literal like `'https://' + host` still trips this rule
  // (after `//` comes a quote, not `www.w3.org`) — concatenation is not an
  // escape hatch.
  { pattern: /https?:\/\/(?!www\.w3\.org\b)/i, message: 'Contains http(s):// URL' },
  // Protocol-relative URL with a real (dotted) hostname: `//cdn.example.com`,
  // `href=//x.com`, `url(//x.com)`. The dotted-host requirement means ordinary
  // `//` JS line-comments ("// set value") do NOT match; the negative
  // lookbehind on `:` avoids double-flagging the `//` inside an already-caught
  // `http://`; the w3.org lookahead keeps namespace URIs quiet.
  { pattern: /(?<!:)\/\/(?!www\.w3\.org\b)[a-z0-9-]+(?:\.[a-z0-9-]+)+/i, message: 'Contains protocol-relative URL (e.g. //cdn.example.com)' },
  { pattern: /fonts\.googleapis/i, message: 'Contains Google Fonts reference' },
  { pattern: /fonts\.gstatic/i, message: 'Contains Google Fonts static reference' },
  { pattern: /unpkg\.com/i, message: 'Contains unpkg CDN reference' },
  { pattern: /jsdelivr\.net/i, message: 'Contains jsDelivr CDN reference' },
  { pattern: /cdnjs\.cloudflare/i, message: 'Contains cdnjs CDN reference' },
  { pattern: /@import\s+url\s*\(\s*['"]?\s*(?:https?:|\/\/)/i, message: 'Contains @import url() with external URL' },
  { pattern: /fetch\s*\(/, message: 'Contains runtime fetch() call' },
  // Dynamic import of a module at runtime: `import(` with a paren. Static
  // `import x from '...'` (no paren) can't occur in a single-file inline lesson.
  // Matches the syntax, not the old dead "dynamic import from URL" phrase.
  { pattern: /\bimport\s*\(/, message: 'Contains dynamic import() call' },
  // Match the network-API identifiers themselves, not just `new X(...)` — this
  // catches new(XMLHttpRequest), window['fetch']-style aliasing targets, and
  // other indirection. These identifiers never appear in legitimate offline
  // lesson content, so a bare-identifier match is safe.
  { pattern: /\bXMLHttpRequest\b/, message: 'Contains XMLHttpRequest reference' },
  { pattern: /\bWebSocket\b/, message: 'Contains WebSocket reference' },
  { pattern: /\bEventSource\b/, message: 'Contains EventSource (SSE) reference' },
  { pattern: /\bsendBeacon\b/, message: 'Contains navigator.sendBeacon reference' },
  { pattern: /\bimportScripts\s*\(/, message: 'Contains importScripts() (worker remote load)' },
  { pattern: /integrity\s*=\s*["']/, message: 'Contains integrity= attribute (CDN subresource integrity signal)' },
];

export function criticOffline(html: string): CriticVerdict {
  const findings: CriticFinding[] = [];
  const lines = html.split('\n');

  for (const { pattern, message } of BLOCK_PATTERNS) {
    // Test the WHOLE source, not line-by-line: a URL split across lines inside a
    // template literal (or any multi-line construct) would slip past a per-line
    // scan. Once matched, locate a representative line only for the message.
    if (!pattern.test(html)) continue;
    const matchLine = lines.findIndex(l => pattern.test(l));
    const lineInfo = matchLine >= 0
      ? `line ${matchLine + 1}: ${lines[matchLine]?.slice(0, 120)}`
      : 'spans multiple lines';
    findings.push({
      severity: 'block',
      category: 'offline',
      message: `${message} (${lineInfo})`,
      suggested_fix: 'Vendor all dependencies locally; embed as data URIs or inline.',
      owning_stage: 'S5_build',
    });
  }

  const pass = !findings.some(f => f.severity === 'block');
  return { critic_id: 'c2-offline', pass, findings };
}
