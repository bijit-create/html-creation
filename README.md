# Lesson Engine

Standalone three-engine pipeline for producing offline, interactive math lesson HTML from textbook-grounded content.

The pipeline is intentionally split into three engines:

1. **Extract**: read the textbook/PDF and produce factual curriculum evidence.
2. **Design**: make the pedagogical decisions: concept argument, representation choice, lesson boundaries, success evidence.
3. **Build**: realize the reviewed design as self-contained HTML and verify it against policy.

This repo is carved out of `HTML-TOOL` so it can be published independently without the legacy S0-S6 harness, Vite app, or batch-output history.

## Current Status

This is a standalone extraction scaffold plus copied implementation modules. The package is build-clean (`npm run typecheck`) and includes the curated reciprocals reference tests. The remaining work in [docs/migration-checklist.md](docs/migration-checklist.md) is about product hardening, sample coverage, and publishing polish.

The important repo boundary is already established:

```text
lesson-engine/
  contracts/          Versioned handoff schemas between engines
  engines/
    extraction/       Textbook/PDF extraction
    design/           Pedagogical design notebook engine
    build/            Policy-governed HTML authoring from design
  shared/             Claude client, checkpoints, correction/cost utilities
  manipulatives/      Reusable manipulative authoring assets
  references/         Golden few-shot lesson references
  runs/               Runtime output, not source
```

## Pipeline

```mermaid
flowchart LR
  A[Textbook/PDF + topic] --> B[Engine 1: Extract]
  B --> C[input.extraction.json]
  C --> D[Engine 2: Design]
  D --> E[approach_decision.json]
  E --> F[design.learning_design.json]
  C --> G[Engine 3: Build]
  F --> G
  G --> H[offline HTML + QA report]
```

## Engine Contracts

The handoffs are owned by `contracts/`:

- `extraction-types.ts`: book evidence, question forms, vocabulary, representations, sequence.
- `pedagogy-decision-types.ts`: concept argument, design research brief, approach decision.
- `design-types.ts`: final design notebook consumed by the build engine.
- `medium-constants.md`: fixed delivery assumptions every engine must stamp.

The main rule: **Build does not invent pedagogy**. It realizes and verifies decisions made in Design.

## Environment

Copy `.env.example` to `.env.local` and set whichever Claude mode you use:

```text
ANTHROPIC_API_KEY=
CLAUDE_CODE_USE_BEDROCK=1
AWS_BEARER_TOKEN_BEDROCK=
AWS_REGION=us-east-1
GEMINI_API_KEY=
```

Gemini is only needed for paths that still use Gemini TTS/image/design support.

## Commands

```bash
npm install
npm run typecheck
npm test
```

Build-from-design entrypoint, once imports are finalized:

```bash
npm run build:from-design -- --run runs/<topic-run>
```

Extraction and design CLIs are kept under their engine folders while the repo split is completed.

## Non-Negotiables

- Generated lessons must run fully offline.
- No CDN tags, runtime `fetch`, remote fonts, or remote assets.
- Human review gates stay between judgment-heavy stages.
- Every success item must trace to extracted book question forms.
- Every visible screen/build move must trace back to design evidence, ER ids, or MR ids.
