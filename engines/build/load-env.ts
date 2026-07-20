/**
 * Loads .env / .env.local into process.env as a side effect of import — must be the FIRST
 * import in any coordinator entry point (run.ts, build-html.ts, local-dashboard.ts).
 *
 * Why this has to be its own module: ES module imports are all evaluated, depth-first in
 * source order, before the importing file's own top-level code runs. An entry point that
 * calls loadDotEnv() at the bottom of its own file — after a static `import { X } from
 * './build-experiences.ts'` at the top — still loses the race, because that import already
 * dragged in agents-claude/client.ts (which reads process.env.CLAUDE_CODE_USE_BEDROCK at
 * module-load time to pick CLAUDE_MODEL) before loadDotEnv() ever executes. Importing this
 * module first, with no other imports ahead of it, guarantees the env vars are set before
 * any other module's top-level code — including client.ts's model resolution — runs.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

function loadDotEnv(): void {
  // .env.local is processed FIRST, on purpose. Combined with the first-wins
  // guard below, this makes .env.local override .env — the universal
  // convention (personal/local overrides, committed defaults). The previous
  // order (.env first) meant a value in .env could never be overridden by
  // .env.local, silently ignoring a developer's local key.
  const roots = [
    path.resolve(import.meta.dirname, '..', '..', '.env.local'),
    path.resolve(import.meta.dirname, '..', '..', '.env'),
  ];
  for (const envPath of roots) {
    if (!fs.existsSync(envPath)) continue;
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      // Allow empty values (KEY=) to be set; only the key must be present, and
      // an already-defined process.env value (real env, or an earlier file)
      // still wins.
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  }
}

loadDotEnv();

