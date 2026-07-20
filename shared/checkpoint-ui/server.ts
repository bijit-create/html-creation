/**
 * Hosts a checkpoint-ui/render.ts page for one human review, and turns the
 * reviewer's action into a CheckpointDecision. Replaces the old bare
 * "open this JSON file, press Enter" flow (generator/harness/checkpoint.ts)
 * for every checkpoint that has a rendered view — see .claude/skills/
 * checkpoint-review/SKILL.md for when a new checkpoint needs one.
 *
 * Three paths, in order of preference:
 *   1. autoApprove (--yes / CI runs) — write the page to disk for the record,
 *      approve immediately. No server, no browser.
 *   2. Interactive TTY — start a local server, open the reviewer's browser to
 *      it, and race two ways to proceed: clicking Approve/Abort in the page,
 *      or pressing Enter/typing "abort" in the terminal (for a reviewer
 *      without local browser access, e.g. over SSH). Whichever resolves
 *      first wins; the other is torn down.
 *   3. Non-TTY, non-auto (piped/CI without --yes) — same .gate-file poll the
 *      original checkpoint.ts used, just pointed at the rendered HTML.
 */
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { exec } from 'node:child_process';

export interface CheckpointAnnotation {
  target_id: string;
  target_label: string;
  comment: string;
}

export interface CheckpointDecision {
  approved: boolean;
  notes?: string;
  /** Present only for checkpoints whose form posts an extra decision field (e.g. a radio-selected candidate id). */
  fields?: Record<string, string>;
  /** Targeted, per-element feedback from the page's 💬 annotation UI (checkpoint-ui/render.ts's annoTarget()). */
  annotations?: CheckpointAnnotation[];
}

export interface RichCheckpointOptions {
  label: string;
  /** Full standalone page HTML from checkpoint-ui/render.ts. */
  html: string;
  /** Where to save the rendered page — always written, interactive or not. */
  outputPath: string;
  autoApprove: boolean;
  /** Extra static files served verbatim from this same origin/server, keyed by
   *  URL path (e.g. "/lesson.html" -> lesson HTML). Lets a page embed an
   *  <iframe> of a sibling file same-origin, so client-side script can reach
   *  into iframe.contentDocument — the exact wall HANDOVER-drag-engine-and-
   *  glow.md hit with file:// and worked around with a local HTTP server;
   *  runRichCheckpoint already serves over http://127.0.0.1, so this is free. */
  extraFiles?: Record<string, string>;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"`
    : `xdg-open "${url}"`;
  // Best-effort — a headless/sandboxed shell with no GUI will fail here
  // silently, which is fine: the terminal Enter fallback and the saved
  // HTML file on disk both still work.
  exec(cmd, () => { /* ignore */ });
}

export async function runRichCheckpoint(opts: RichCheckpointOptions): Promise<CheckpointDecision> {
  fs.mkdirSync(path.dirname(opts.outputPath), { recursive: true });
  fs.writeFileSync(opts.outputPath, opts.html, 'utf8');

  const bar = '─'.repeat(66);
  console.log('\n' + bar);
  console.log(`⚠️  HUMAN CHECKPOINT  ·  ${opts.label}`);
  console.log(`   Rendered review page : ${opts.outputPath}`);
  console.log(bar);

  if (opts.autoApprove) {
    console.log('   --yes flag set — auto-approved.\n');
    return { approved: true };
  }

  return new Promise<CheckpointDecision>((resolve, reject) => {
    let settled = false;
    let rl: readline.Interface | undefined;

    const finish = (decision: CheckpointDecision | null, err?: Error) => {
      if (settled) return;
      settled = true;
      server.close();
      if (rl) rl.close();
      if (err) reject(err);
      else resolve(decision!);
    };

    const server = http.createServer((req, res) => {
      if (req.method === 'GET') {
        const reqPath = (req.url ?? '/').split('?')[0];
        const extra = opts.extraFiles?.[reqPath];
        if (extra !== undefined) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(extra);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(opts.html);
        return;
      }
      if (req.method === 'POST' && req.url === '/submit') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          const params = new URLSearchParams(body);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body style="font-family:sans-serif;padding:2rem;color:#1a1a2e">Recorded — you can close this tab and return to the terminal.</body></html>');
          const action = params.get('action');
          const notes = params.get('notes') || undefined;

          let annotations: CheckpointAnnotation[] | undefined;
          const annotationsRaw = params.get('annotations');
          if (annotationsRaw) {
            try {
              const parsed = JSON.parse(annotationsRaw);
              if (Array.isArray(parsed) && parsed.length > 0) annotations = parsed as CheckpointAnnotation[];
            } catch {
              // Malformed client-side JSON should never crash a checkpoint —
              // fall through with no annotations rather than reject the review.
            }
          }

          const fields: Record<string, string> = {};
          for (const [k, v] of params.entries()) {
            if (k !== 'action' && k !== 'notes' && k !== 'annotations') fields[k] = v;
          }
          if (action === 'abort') {
            finish(null, new Error(`Aborted at checkpoint: ${opts.label}${notes ? ` — ${notes}` : ''}`));
          } else {
            finish({ approved: true, notes, annotations, fields: Object.keys(fields).length ? fields : undefined });
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    server.listen(0, '127.0.0.1', async () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/`;

      if (!process.stdin.isTTY) {
        const gatePath = opts.outputPath + '.gate';
        fs.writeFileSync(gatePath, JSON.stringify({ checkpoint: opts.label, page: opts.outputPath, url }, null, 2), 'utf8');
        console.log(`\n   ⚠  Non-TTY: open ${url} (or ${opts.outputPath}) in a browser to review.`);
        console.log(`   Submit via the web UI, or delete ${gatePath} to auto-approve. Press Ctrl+C to abort.\n`);
        
        while (fs.existsSync(gatePath)) {
          if (settled) return;
          await sleep(2000);
        }
        if (!settled) {
          console.log('   Gate cleared — continuing.\n');
          finish({ approved: true });
        }
      } else {
        console.log(`   Opening browser: ${url}`);
        console.log('   (Or press Enter in this terminal to approve without the browser, or type "abort" + Enter)\n');
        openBrowser(url);

        rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.question('', answer => {
          if (answer.trim().toLowerCase() === 'abort') {
            finish(null, new Error(`Aborted at checkpoint: ${opts.label}`));
          } else {
            finish({ approved: true });
          }
        });
      }
    });
  });
}
