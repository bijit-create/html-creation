# Manipulative Library

Each subfolder here is one approved, extracted manipulative engine.

## Structure

```
manipulatives/
  <topic-slug>/
    meta.json          — what it is, which run it came from, what experience types it covers
    engine.js          — the self-contained JS class/functions extracted from the approved HTML
    preview.html       — the original approved engine-fixture.html, copied verbatim
```

## meta.json shape

```json
{
  "id": "place-value-column-fill",
  "topic": "Place Value",
  "stage_id": "place-value-face-value-and-expanded-form-of-5-digit-numbers",
  "source_run": "mrbyr1d0-inj5sd",
  "approved_at": "2026-07-08T19:03:52.884Z",
  "description": "A 5-column place-value chart where the learner places digits into columns and sees face value and place value update live.",
  "interaction_types": ["tap", "drag"],
  "experience_types": ["context_model_work", "completion_practice", "exit"],
  "scaffold_variants": {
    "guided": "Pre-filled columns, learner confirms",
    "faded": "Partial pre-fill",
    "independent": "Blank chart"
  },
  "keywords": ["place value", "face value", "expanded form", "digit", "column"],
  "class_name": "PlaceValueChart",
  "entry_function": "initPlaceValueChart"
}
```

## How to add a new entry

Run:  `npx tsx manipulatives/extract-manipulative.ts --run <run-folder-path>`

This reads the approved `checkpoints/engine-fixture.html` from the run, extracts the JS engine
block, copies the fixture as preview.html, and writes meta.json.

## How the authoring agent uses this

`author-lesson-html.ts` reads `manipulatives/index.json` (auto-generated) and injects any
matching manipulative (by keyword overlap with the current topic) into the authoring prompt as a
"reuse this JS verbatim" instruction with the path to `engine.js`.
