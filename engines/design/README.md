# Design Engine — extraction → learning-design notebook

A **standalone** engine. In: a textbook **extraction JSON** (the kind produced upstream for
Fraction Multiplication, Fraction Division). Out: a **learning-design notebook** — structured
`learning_design.json` (source of truth) + a readable `.md` render.

It replaces the old fixed **2/3/4/5 file-count rule** with a **pedagogy-first derivation**: read the
concept's own structure out of the extraction, build the sequence of irreducible learning events it
demands, then read off how many HTMLs that implies — bounded by the chunking economics (one concept =
one ~30–40 min lesson = **2–3 HTMLs, at most 4–5**). The count is an *output* of the design, never an
input. The three-engine rationale is summarized in `../../docs/pipeline.md`.

## Run

```bash
# needs GEMINI_API_KEY
npm run design -- engines/design/samples/fraction-division.extraction.json --verbose

# or into a chosen out dir, with designer feedback folded in as a new fact:
npm run design -- path/to/extraction.json out/ --feedback "HTML-2 is overloaded; split the mixed-number case out"
```

Writes `<name>.learning_design.json` and `<name>.design.md`.

## How it works (four steps)

| Step | File | What it does |
|---|---|---|
| 1. Forcing questions | `forcing-questions.ts` | Derives a **learning-event graph** from NAMED extraction fields. Each question has a decision rule tied to a field, not to interpretation (distinct `what_breaks_if_removed` → distinct event; prereq-in-set → forced order; `why_this_risk_exists` mentions prior-math → dedicated confrontation; identical `learner_actions_required` → one event, not one-per-case). |
| 2. Adversarial critic | `critic.ts` | Attacks the graph's **traces, not vibes** — every attack must cite a field. Drops/merges/splits events; escalates genuine load-questions instead of silently deciding them. |
| 3. Packing | `packing.ts` | Groups events → HTMLs within the **2–5 envelope**. Concept opens, procedure builds, application lands. Resolves the escalated load-judgments. |
| 4. Author notebook | `notebook.ts` | Writes the designer-facing notebook in plain prose. **Language rules enforced**: concept stated as definitions/conditional rules (never story), no arc/drama language, math claims carry their condition. Also renders the `.md`. |

`engine.ts` chains them; `cli.ts` is the entry point.

## The anti-uniformity guarantee

No step makes a free choice. A different concept has different field contents, so it produces a
different graph and a different shape. The sharpest demonstration is **Fraction Division**: its own
extraction *instructs* "four separate practice lanes" in `design_implications`. A count-first or
field-literal planner builds four uniform case-HTMLs. This engine **refuses** — it cross-checks that
instruction against `learner_actions_required` (all four cases run the *identical* action) and collapses
the four lanes into **one method with a variation set**, spending a whole HTML instead on the *meaning*
(measurement division + the conditional size rule) the textbook gives only half a figure to.

## Contracts

- **Input:** `extraction-types.ts` (`Extraction`) — permissive, tolerant of OCR noise.
- **Output:** `design-types.ts`:
  - `LearningDesignNotebook` — designer-facing (prerequisite / objective / concept+procedure strands /
    misconceptions / HTMLs / why-this-split). This is what a human reviews and what the `.md` renders.
  - `LearningEventGraph` — engine-internal trace (events + critic challenge log + packing), carried on
    `notebook._graph` for feedback re-derivation, **not rendered** to the designer.

## Structural gates (fail fast, before/without burning API on bad output)

- graph: every event cites a field; ids unique; prereqs resolve; **no cycles**.
- packing: **2–5 HTMLs**; every event packed exactly once; **prereq order preserved**; lesson has an
  `opens` and a `lands`.
- notebook: strands non-empty; HTML count matches packing; **banned story/drama phrasings rejected**.

## Folding into the pipeline later

Built standalone but with the extraction-in / notebook-out contracts the pipeline needs. Wiring into
S2.5 (`m2b-design.ts`, deleting the 2/3/4/5 rule) and the CP1.5 review UI is a later step, not a
rewrite — see the plan doc's §5–6.

## Offline

Build-time only. A Gemini call + JSON/MD files. Touches no lesson HTML, adds no CDN/script/font, makes
no runtime `fetch`. The offline contract lives downstream in the engine and is untouched.
