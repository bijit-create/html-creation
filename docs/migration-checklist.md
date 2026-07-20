# Migration Checklist

This folder is ready to become a GitHub repo once these integration cuts are finished.

## Required Before First Public Push

- [x] Rewrite copied relative imports from `agentic-generator/generator/...` to local `lesson-engine/...`.
- [x] Move build-facing design/extraction imports to local engine paths.
- [x] Move `applyRichCheckpoint` out of the old coordinator pipeline into `shared/checkpoint-ui/rich-checkpoint.ts`.
- [x] Remove the build review dependency on pipeline-only manipulative-pick code.
- [x] Copy few-shot lesson references from ignored output folders into `references/`.
- [ ] Remove or guard any automatic `start`/browser-open call for server deployments.
- [ ] Ensure stale `.gate` files are deleted when review servers start.
- [ ] Confirm `build-from-design` supports Anthropic API, Bedrock, and Claude subscription auth.
- [x] Run `npm run typecheck`.
- [x] Run focused tests.

## Keep Out Of This Repo

- Legacy S0-S6 harness orchestration.
- Old Gemini-only maker path.
- Vite demo app.
- Generated batch outputs.
- Gitignored lesson runs except curated references.

## GitHub Release Shape

- `runs/` remains ignored.
- `.env.example` documents auth.
- README explains the three engines.
- Contracts are versioned.
- Sample extraction/design artifacts are included only when they are small and source-safe.
