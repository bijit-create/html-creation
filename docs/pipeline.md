# Pipeline

## Engine 1: Extract

Purpose: convert a book/PDF/topic into source-grounded facts.

Artifact: `input.extraction.json`

Must contain:

- concept statement
- examples and exercises
- `question_forms[]`
- `book_vocabulary[]`
- `book_representations[]`
- `book_sequence[]`
- cited evidence

Extraction does not choose how to teach. It only carries what the book proves.

## Engine 2: Design

Purpose: make the pedagogy decision before HTML authoring.

Artifacts:

- `concept_argument.json`
- `design_research_brief.json`
- `approach_decision.json`
- `<topic>.learning_design.json`

Design answers:

- What is the hidden mathematical structure?
- Which representation makes it visible?
- Which misconceptions are targeted?
- What must the learner physically do?
- How many HTML files are justified?
- What book-near variants prove success?

The approach decision is a human checkpoint because this is where real judgment happens.

## Engine 3: Build

Purpose: realize the reviewed design into offline HTML.

Artifacts:

- per-lesson HTML
- walkthrough tests
- QA reports
- review gates

Build must verify:

- offline output
- no remote assets
- every screen traces to ER ids
- manipulatives trace to MR ids
- vocabulary appears only after experience
- success items follow book question forms
- misconception repairs are reachable

Build may improve implementation, but not silently change the teaching design.
