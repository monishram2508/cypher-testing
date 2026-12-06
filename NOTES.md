# Research log

## Question

How accurately do language models translate plain-English questions into
Cypher, and why do the weaker ones fail? Proposed by Prof. Kamalakar
Karlapalem, 31 July 2026.

## Method

- Execution accuracy: run each generated query and compare its rows with a
  hand-checked reference query. Text similarity is not used.
- Two prompt styles: `production` (the archive app's prompt, which includes
  the live schema and asks for whole nodes so results can be drawn as a
  graph) and `plain` (a neutral prompt).
- Failure kinds to label: syntax errors, hallucinated schema (labels,
  relationship types or properties that do not exist), wrong relationship
  direction, missed filter or aggregation.
- Models through Groq. Open models, if needed, on Kaggle notebooks. No local
  models.

## 2026-12-06

- Moved out of the website repo into this one.
- All 20 gold queries validated against the archive graph (AuraDB copy).
- First run discarded (kept in `results/discarded/`): 10 of 120 answers hit
  Groq's tokens-per-minute limit and 6 gpt-oss answers stopped before
  writing a query. Fixed by retrying on HTTP 429 after the wait Groq asks for,
  and raising `max_tokens` from 600 to 2000 so the reasoning models can finish.
  A trial of 5 questions on gpt-oss-20b then had no generation errors.
- Full runs: 3 Groq models (gpt-oss-120b, gpt-oss-20b, qwen3.8-27b) x 2
  prompts x 20 questions.
- Results (correct = found every result the reference found):

  | Model | App prompt | Neutral | Structured |
  |---|---|---|---|
  | gpt-oss-120b | 80% | 80% | 100% |
  | qwen3.8-27b | 65% | 75% | 100% |
  | gpt-oss-20b | 55% | 55% | 90% |

- Most wrong answers under the app and neutral prompts were not syntax
  errors. Models attached real relationships to the wrong node type (for
  example `(:Work)-[:USES_LANGUAGE]->(:Language)`, when only Authors use a
  language) or read a property from the wrong node type (`l.language`,
  `g.genre`, `m.magazine`; those keys exist, but only on Work). The schema
  block lists labels, relationship types and property keys separately and
  never says which go together.
- Added the `structured` prompt: the neutral prompt plus the relationship
  patterns and each label's properties, fetched from the database. It fixed
  most of those errors. Gains over the neutral prompt: +20, +25 and +35
  points, largest for the smallest model.
- Added two failure kinds to the sorter for these cases (`wrong_endpoint`,
  `wrong_property`), checked against the patterns fetched from the database.
- Scoring fix: the reference's text columns all counted as things to find,
  including `year` in q10, so models returning whole Work nodes lost credit
  for a correct answer. Now only `title`, `name` and `author` columns count
  when present. Re-scored all runs with `rescore.js`; each run changed by one
  answer (q10). Old CSVs are in `results/discarded/scoring-v1/`.
- Second scoring fix (q20 asks for title and author): when the reference has
  an `author` column, a returned Work node's `author` property now counts.
  Only q20 changed (4 answers). Earlier CSVs are in `scoring-v2/` and
  `scoring-v3/`. The sorter also now catches properties written inside node
  brackets, e.g. `(l:Language {language: "Urdu"})`.
- Caveats: 20 questions written by us; one run per model; several questions
  name the relationship to use, which makes them easier; the structured
  prompt's patterns come from the same database being tested.

## Next, before 12 Dec

- Grow the question set to about 50, without naming relationships in the
  question text.
- Add a sample of Neo4j's public text2cypher-2025v1 benchmark.
- Repeat each run three times to measure variation.
- Open models through a Kaggle notebook if Prof. Kamal wants them.
