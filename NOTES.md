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

## 2026-12-07, round 2

Prof. Kamal's feedback on round 1: the scores are too close, make the questions
a little harder, and do not use only Groq models.

- **Questions.** 40 new hard questions (`gold-hard.jsonl`), eight types, five
  each. None names a relationship to follow. Written before any model was run
  on them; none dropped or reworded afterwards.
- **Answer key.** Every answer recomputed in Python from an export of the graph
  (`tools/check_gold.py`). All 40 agree with the Cypher.
- **Models.** Eight, from Anthropic, Google, OpenAI, IBM and Alibaba. Six run
  through Kaggle's model service, two through Groq. Kaggle lists DeepSeek R1
  and Qwen3-Next but returned "not found" for both. The larger GPT and Gemini
  models are not callable with a local token.
- **Marking.** New strict metric, `answer_match`: all values right, no missing
  and no extra rows. The round 1 metric ignored numbers and extra rows.
  Re-marking round 1's neutral and structured answers strictly changes at most
  one answer per run (q19), so round 1 was close because it was easy.
- **Prompts.** Neutral and structured only. Both now explain how the archive
  stores years and keywords. The app prompt is left out because it forbids
  returning counts.
- **Database access** is now over HTTPS, so campus Wi-Fi works.

Results (percent correct, average over runs):

| Model | Neutral | Structured | Runs |
|---|---|---|---|
| claude-sonnet-5 | 92.5% | 98.3% | 3 |
| gemini-3-flash | 82.5% | 78.3% | 3 |
| gpt-oss-120b | 70% | 70.8% | 3 |
| gemini-3.1-flash-lite | 55% | 72.5% | 3 |
| gpt-oss-20b | 22.5% | 35% | 1 |
| gpt-5.4-nano | 19.2% | 35% | 3 |
| qwen3.8-27b | 22.5% | 30% | 1 |
| granite-4.0-h-small | 0% | 0% | 1 |

- The structured prompt cut layout mistakes (wrong property, direction or
  endpoint, invented names) from 86 to 7 over all models. It helps the weaker
  models most, apart from granite. It does little for
  gpt-oss-120b and gemini-3-flash, whose mistakes are grammar, not schema.
- **One grammar slip.** gemini-3-flash and gpt-oss-120b write `WHERE` straight
  after `UNWIND`, which Cypher forbids. `repair.js` inserts `WITH *` into the
  saved queries: 31 of 32 gpt-oss-120b answers become correct (70% to 83%); 25 of 25 gemini-3-flash answers become correct (80% to 91%).
- granite-4.0-h-small writes SQL and thinks out loud. Trying every query
  fragment in its 40 neutral-prompt answers, 2 contained something that runs
  and none was correct.

Corrections made during the round, applied to every model:

- The safety guard refused `apoc.path`, which only reads. Allowed it and re-ran
  the saved queries: 2 claude-sonnet-5 answers became correct. Old files are
  in `results/hard/discarded/`.
- The failure sorter took fields of temporary maps (`row.cnt`) for invented
  properties. Fixed, with a test.

Caveats:

- One small database. 40 questions, so gaps under about 15 points between two
  models may be chance.
- Five models ran three times, granite and the two Groq models once.
- gpt-oss-20b had a 6,000-token limit (Groq's free tier), granite 4,000, the
  others 16,000. gpt-oss-20b ran out
  on 7 of its 80 answers.
- The questions were drafted with Claude, and a Claude model is among those
  tested.

## 2026-12-26

- Both question sets can now be exported in the columns of Neo4j's public
  text2cypher-2025v1 dataset (`npm run export-standard`).
- The archive database did not resolve today (paused or deleted). The property
  types in `schema-cache.json` were therefore read from the backup of
  2026-09-14, which has every property in the December schema. The next run
  with the database connected replaces them.
- That backup gives the same number of rows as round 2 for 39 of the 40
  reference answers. h34 gives 6 instead of 5.
- CypherBench's NBA graph now runs locally in Docker, in its original schema and
  four changed ones. All 270 rewritten queries return the published answers in
  every version. No model has been run on it yet. See `nba/README.md`.

## 2026-12-28

No real model has been called yet for anything in this entry.

- **NBA questions.** 13 of the 270 are left out, so 257 are asked. The reasons
  are in `nba/README.md`. All 270 were checked again first and still match the
  published answers in all five versions.
- **NBA prompts.** The archive's text about keywords is gone. The structured
  prompt now also says which relationship holds which property, so the years
  are as visible in `original` as in `middle-nodes`. With merged labels, both
  prompts list the `type` values. Both explain what counts as current, because
  most `playsFor` links have no start year. The archive prompts are unchanged:
  a test rebuilds all 36 round 2 prompts and compares them.
- **Running models on NBA.** Each version is now a round, for example
  `--round combined`. The run stops if the database holds another version.
- **Exact match** is now shown beside our own marking in the report. It is
  stricter on 72 of the 1,440 round 2 answers and never more lenient.
  claude-sonnet-5 goes from 98.3% to 92.5% on the structured prompt.
- **Round trip.** `roundtrip.js` does Cypher -> English -> Cypher with every
  model describing and every model rewriting. Descriptions that copy schema
  names are flagged, and the original question is included for comparison.
- Both scripts were tested from start to finish against a fake local model
  server. One that always answers correctly scores 257 of 257. One that answers
  for the original schema scores 77 of 257 on `combined`.
- **Repeated in a cloud session.** All 270 answers match again in all five
  versions, and the first NBA run was rehearsed with the fake server: both
  versions, both prompts, same scores as above.

## 2026-12-28, later: first NBA run

Three models answered all 257 questions once on `original` and `combined`, with
both prompts: 3,084 calls, no failed calls, $3.05 (the estimate was $7.40).

Percent correct as run. In brackets: after giving misspelt names the database's
spelling.

| Model | Original, plain | Original, structured | Combined, plain | Combined, structured |
|---|---|---|---|---|
| claude-sonnet-5 | 73.2% (86.8%) | 72.0% (85.6%) | 53.7% (66.5%) | 70.8% (87.2%) |
| gemini-3.1-flash-lite | 69.3% (73.2%) | 72.4% (77.4%) | 54.5% (60.3%) | 77.0% (84.8%) |
| gpt-oss-120b | 75.1% (82.9%) | 76.7% (86.0%) | 46.7% (51.8%) | 76.7% (84.0%) |

- **The complex schema is only harder when it is not explained.** With schema
  lists alone, going from `original` to `combined` costs each model 15 to 28
  points. With the structured prompt no model gets clearly worse (the largest
  drop is 1.2 points, within chance).
- **Why.** On `combined`, 196 of the 373 wrong plain-prompt answers connect node
  types that are not connected, such as `(:Team)-[:hasDraftPick]->(:DraftPick)`.
  With the structured prompt there are none.
- **On the simple schema the structured prompt makes no clear difference.** No
  model changes by more than 3.1 points, within chance.
- **Name spelling hides part of the skill.** The prompts do not say how names are
  stored, so models write "Power Forward" for `power forward` or "Atlantic" for
  `Atlantic Division`. `tools/respell.js` corrects only that and marks the saved
  queries again. claude-sonnet-5 gains most, so the order of the models above
  should not be read as a ranking.

Caveats: one run per model and prompt. The respelt scores use the reference
query's spelling, so they show what is lost, not what a model would score.

## 2026-12-28, last: the same run with example names

New prompt, `--prompt samples`: the structured prompt plus up to three example
values for each text property, the first three alphabetically. Same models,
questions and graphs, one run each: 1,542 calls, no failed calls, $1.16.

| Model | Original, structured | Original, samples | Combined, structured | Combined, samples |
|---|---|---|---|---|
| claude-sonnet-5 | 72.0% | 85.6% | 70.8% | 87.9% |
| gpt-oss-120b | 76.7% | 85.2% | 76.7% | 86.4% |
| gemini-3.1-flash-lite | 72.4% | 75.1% | 77.0% | 82.9% |

- **Examples nearly remove the misspelt names.** On `original` they fall from 103
  wrong answers to 6 over the three models. The gain is clear in five of the six
  cases. gemini-3.1-flash-lite on `original` is within chance.
- **It is the writing style that helps, not the answers.** On the 205 questions
  that use none of the example names, every score still rises, by 3 to 14 points.
- **The complex schema still costs nothing** once it is explained. All three
  models score higher on it, though only gemini-3.1-flash-lite clearly so. One
  reason: it counts each player once (`DISTINCT`) in 48 of the 85 questions that
  need it on `combined`, but in 25 on `original`. There, nothing in the path
  shows that a player can join the same team twice.
- **claude-sonnet-5 and gpt-oss-120b cannot be told apart** on either graph.
- **What all three still miss on `original`** (23 questions, read one by one): 8
  merge different players who share a name (58 players share 28 names), 5 return
  owners or nicknames as a list instead of one row each, 4 count repeated awards
  or stints, 4 leave out the team or player asked about, 1 drops the sign of a
  difference and 1 gives a date instead of a year. Several of these are open to
  interpretation, so 100% is not a realistic target.

Caveat: one run per model and graph.

**Vague labels (`merged-labels`), samples prompt.** 771 calls, no failed calls,
$0.56, one run each.

| Model | Original | Merged labels |
|---|---|---|
| claude-sonnet-5 | 85.6% | 85.6% |
| gpt-oss-120b | 85.2% | 83.7% |
| gemini-3.1-flash-lite | 75.1% | 75.1% |

- **Vague labels cost nothing measurable**, but this is a mild test. Of the 174
  queries that filter on `type`, only 10 give another answer without the filter.
  Elsewhere the link already says what the node is: `playsPosition` can only lead
  to a position.
- On those 10 questions the models are right 29 times out of 30.
- gemini-3.1-flash-lite leaves the filter out of 93 of the 174 and is still right
  on 70 of them. The other two leave out 20 and 6.
- Only the samples prompt was run here. The plain prompt, where `combined` lost 15
  to 28 points, was not tried on `merged-labels`.

**Vague labels and links (`vague-links`), samples prompt.** A new, harder version:
`merged-labels` with one name, `relatedTo`, for the five relationships that lead to
an `Entity`. All 270 answers match, and 76 of the 174 changed queries now depend on
the `type` filter instead of 10. 771 calls, no failed calls, $0.59, one run each.

| Model | Original | Merged labels | Vague links |
|---|---|---|---|
| claude-sonnet-5 | 85.6% | 85.6% | 86.4% |
| gpt-oss-120b | 85.2% | 83.7% | 84.4% |
| gemini-3.1-flash-lite | 75.1% | 75.1% | 74.7% |

- **Still no measurable cost.** Every difference is within chance, also on the 76
  questions that depend on the filter alone.
- **Models filter on `type` when they have to.** They did so in 227 of the 228
  answers to those 76 questions. gemini-3.1-flash-lite, which used the filter in 81
  of 174 queries on `merged-labels`, used it in 148 here.
- **What does break is a path the prompt no longer shows.** Teams reach a conference
  only through their division, but the prompt just says that an `Entity` is related
  to an `Entity`. Both questions that need that path (n018, n150) are wrong for all
  three models here and right for all three on `original`. Over the 15 conference
  questions, correct answers fall from 43 to 35 of 45.

**The same graph with the plain prompt.** 771 calls, no failed calls, $0.82, one run
each. In brackets: after `tools/respell.js`.

| Model, plain prompt | Original | Vague links | Combined |
|---|---|---|---|
| claude-sonnet-5 | 73.2% (86.8%) | 75.1% (87.5%) | 53.7% (66.5%) |
| gpt-oss-120b | 75.1% (82.9%) | 77.0% (83.3%) | 46.7% (51.8%) |
| gemini-3.1-flash-lite | 69.3% (73.2%) | 70.4% (72.4%) | 54.5% (60.3%) |

- **Vague names cost nothing even without an explanation.** The small gains are
  within chance, and correcting misspelt names does not uncover a loss.
- **So the drop on `combined` comes from its extra steps, not from complexity in
  general.** Splitting the plain-prompt scores by how many middle nodes the
  reference query passes through:

| Plain prompt, original -> combined | No extra step (79) | One (98) | Two or more (80) |
|---|---|---|---|
| claude-sonnet-5 | 81% -> 78% | 62% -> 45% | 79% -> 40% |
| gemini-3.1-flash-lite | 90% -> 76% | 56% -> 48% | 65% -> 41% |
| gpt-oss-120b | 81% -> 77% | 64% -> 34% | 83% -> 33% |

- With the structured prompt, which shows every step, no group falls by more than 6
  points.

**Confirming the cause (`middle-nodes`), plain prompt.** This version adds only the
extra steps. Prediction, committed before the run (3ba67d0): each model scores at
least 10 points below its plain score on `original`, the loss grows with the number of
extra steps, and questions without an extra step lose less than 5 points. All three
parts held for all three models. 771 calls, no failed calls, $0.97, one run each.

| Plain prompt, original -> middle-nodes | All (257) | No extra step (79) | One (98) | Two or more (80) |
|---|---|---|---|---|
| claude-sonnet-5 | 73.2% -> 59.1% | 81% -> 85% | 62% -> 49% | 79% -> 46% |
| gemini-3.1-flash-lite | 69.3% -> 56.4% | 90% -> 87% | 56% -> 49% | 65% -> 35% |
| gpt-oss-120b | 75.1% -> 51.8% | 81% -> 82% | 64% -> 43% | 83% -> 33% |

- 190 of the 341 wrong answers connect node types that are not connected, the same
  mistake as on `combined`.
- The extra steps explain most of the loss on `combined`: 13 to 23 points of its 15 to
  28. The rest may come from the property nodes, but no single model's gap between
  the two versions is clearly beyond chance.
- For gemini-3.1-flash-lite the loss with one extra step (7 points) is within chance
  by itself. The loss with two or more is clear for every model.

What the NBA runs say together: these models cope with vague names. They fail when a
fact is stored several steps away and the prompt does not show the steps.

## 2026-12-28, evening: a weaker model and the first round trip

Predictions, committed before either run:

- **gpt-5.4-nano on `original` and `combined`, plain and structured prompt.** It scores
  below the other three in all four cases. With the plain prompt it loses at least 10
  points on `combined`. The structured prompt wins back less than half of that loss,
  because the model is weak at Cypher itself and not only short of the schema.
- **Round trip on `original`, first 40 questions, four models, samples prompt.** Every
  model writes at least as many correct queries from the AI descriptions, averaged over
  the describers, as from the original questions, because a description is made from
  the query itself. gpt-5.4-nano is the weakest describer and the weakest writer.

**The weaker model.** 1,028 calls, no failed calls, $0.18, one run each. In brackets:
after `tools/respell.js`.

| Model | Original, plain | Original, structured | Combined, plain | Combined, structured |
|---|---|---|---|---|
| gpt-5.4-nano | 57.6% (67.3%) | 58.8% (69.6%) | 31.9% (37.0%) | 56.4% (65.4%) |
| Lowest of the other three | 69.3% | 72.0% | 46.7% | 70.8% |

- **The main finding holds for a weak model too.** It loses 25.7 points on `combined`
  with the plain prompt: 72% -> 66% without an extra step, 48% -> 18% with one and
  55% -> 15% with two or more.
- **The last part of the prediction was wrong.** The structured prompt wins back 24.5 of
  the 25.7 points, not less than half. The other two parts held.
- **What stays weak is its Cypher.** On `original` with the structured prompt, 24 of its
  answers do not run because of the way they are written, against 0, 2 and 6 for the
  other three. The structured prompt fixes its layout mistakes (wrong direction,
  endpoint or property), from 28 to 5, but not these (21 to 24).

**The first round trip** (replaced by the full one on 2026-12-30, which does not confirm
that all four describe equally well or that gpt-5.4-nano writes better from descriptions).
`original`, first 40 questions, samples prompt, 960 calls, no
failed calls, $0.57. Correct queries out of 40:

| Described by | claude-sonnet-5 writes | gemini-3.1-flash-lite writes | gpt-oss-120b writes | gpt-5.4-nano writes | All (160) |
|---|---|---|---|---|---|
| Original question | 37 | 32 | 36 | 24 | 129 |
| claude-sonnet-5 | 34 | 34 | 30 | 31 | 129 |
| gemini-3.1-flash-lite | 36 | 36 | 33 | 34 | 139 |
| gpt-oss-120b | 36 | 36 | 31 | 30 | 133 |
| gpt-5.4-nano | 34 | 33 | 31 | 28 | 126 |

- **All four read Cypher about equally well.** The describers' totals are within chance of
  each other and of the original questions. No description copied a schema name.
- **Writing is what separates them.** Over all five sources gpt-5.4-nano writes 147 of 200
  correctly, claude-sonnet-5 177 and gemini-3.1-flash-lite 171, both clearly more.
  gpt-oss-120b's 161 is within chance of it.
- **claude-sonnet-5 misreads `playsFor` as "currently plays for"** in 4 of the 11 queries
  that use it without a year (n019, n021, n023, n039). Only 2 of 16 queries written from
  those four descriptions are correct, against 8 from the original questions and 11 to 13
  from the other models' descriptions. The describing prompt does not explain what counts
  as current, although the writing prompt does.
- **gpt-5.4-nano writes better from AI descriptions** (30.8 of 40 on average against 24).
  They say exactly what to return. Asked "Who is the oldest player drafted by the Miami
  Heat?", it lists every drafted player.
- **The first part of the prediction was wrong.** claude-sonnet-5 and gpt-oss-120b write
  fewer correct queries from the descriptions (35.0 against 37, within chance, and 31.3
  against 36, just beyond it). gpt-5.4-nano is last on both sides as predicted, but as a
  describer only within chance.

Caveats: 40 questions and one run, so only large gaps count. The samples prompt was used
because a description copies the exact spelling of names from the query, which the
original question does not have.

## 2026-12-30: no schema at all

A baseline for the other prompts: `--prompt no-schema` on `original`, all four models. The
model gets the question and no schema name. The convention about `start_year` and
`end_year` is left out too, because it names two properties. The prompt is the same for
every version, so one version is enough. A query that finds nothing gets 1 of the 257
questions right by accident (n265, whose answer is 0).

Predictions, committed before the run:

- Every model gets fewer than 10% right. A much higher score would mean that the names can
  be guessed or are remembered, since CypherBench is public.
- Fewer than 5% of the queries use one of the seven stored link names, such as `playsFor`.
  The usual Cypher spelling is `PLAYS_FOR`.
- The share of queries that do not run stays within 5 points of the plain prompt, because
  grammar does not depend on the schema.

1,028 calls, no failed calls, $0.66, one run each:

| Model | No schema | Plain | Do not run: no schema | Do not run: plain |
|---|---|---|---|---|
| claude-sonnet-5 | 5.1% | 73.2% | 0.0% | 0.0% |
| gemini-3.1-flash-lite | 5.4% | 69.3% | 0.8% | 1.9% |
| gpt-oss-120b | 5.4% | 75.1% | 3.5% | 4.3% |
| gpt-5.4-nano | 3.9% | 57.6% | 19.1% | 8.2% |

- **A list of names is worth 54 to 70 points.** That is far more than any later addition
  to the prompt.
- **No sign that the models remember this graph.** None of the 1,028 queries uses a stored
  link name. They write `PLAYED_FOR`, `DRAFTED_BY` and `HOME_VENUE`. This does not rule out
  that a model has seen CypherBench, only that it brings its names up by itself.
- **What they do get right is in the question.** All correct answers are among the 39
  questions that need no link: 16 different ones, such as "How many conferences are there?".
  None of the 218 questions that need a link is right. n228 is right by luck, which the
  floor above missed: the models sort two teams by a property that does not exist.
- **The first two parts of the prediction held.** The third held for three models.
  gpt-5.4-nano breaks more than twice as many queries as with the plain prompt. It puts
  several guesses into one query in 137 of 257 answers (2 with the plain prompt), and 41 of
  its 49 broken queries are among those.

Caveat: the score says how well names can be guessed, not how good a model's Cypher is. A
correct query with `PLAYS_FOR` finds nothing here.

## 2026-12-30, later: the full round trip

All 257 questions on `original`, four models, samples prompt. Two changes since the first
round trip:

- The describing prompt now has the same rule for "current" as the writing prompt. All
  descriptions are made again. The old file is in `results/roundtrip/discarded/2026-12-28/`.
- The 160 answers written from the original questions are kept, because their prompt did
  not change. That leaves 6,008 calls.

Predictions, committed before the run:

- claude-sonnet-5 adds a wrong "currently" to fewer than 10% of the queries that use
  `playsFor` without a year. It was 4 of 11.
- The best and the worst describer end up at most 5 points apart. It was 8.
- gpt-5.4-nano is the weakest writer from every source, and writes at least 5 points more
  correct queries from AI descriptions than from the original questions.

6,008 calls, no failed calls, $3.36. Percent of the 257 questions answered correctly:

| Described by | claude-sonnet-5 writes | gemini-3.1-flash-lite writes | gpt-oss-120b writes | gpt-5.4-nano writes | All |
|---|---|---|---|---|---|
| Original question | 86.4 | 75.1 | 84.0 | 72.0 | 79.4 |
| claude-sonnet-5 | 87.5 | 86.0 | 86.8 | 73.2 | 83.4 |
| gemini-3.1-flash-lite | 81.3 | 80.5 | 79.8 | 72.8 | 78.6 |
| gpt-oss-120b | 89.1 | 82.9 | 81.7 | 72.0 | 81.4 |
| gpt-5.4-nano | 82.9 | 79.8 | 76.7 | 75.5 | 78.7 |

"Beyond chance" below means that a 95% range from resampling the questions leaves out zero.

- **Little meaning is lost on the way.** Descriptions by any of the four lead to about as
  many correct queries as the original questions, or more.
- **claude-sonnet-5 is the best describer.** It is beyond chance ahead of the original
  questions (4.0 points), gemini-3.1-flash-lite (4.8) and gpt-5.4-nano (4.7), but not of
  gpt-oss-120b (1.9).
- **claude-sonnet-5 is also the best writer:** 85.4% over all five sources, against 81.8%
  for gpt-oss-120b, 80.9% for gemini-3.1-flash-lite and 73.1% for gpt-5.4-nano. Each gap is
  beyond chance except the one between the middle two.
- **gemini-3.1-flash-lite gains most from descriptions**, 7.2 points. 28 questions that it
  gets wrong from the original wording it gets right from at least three descriptions. In
  23 of them it had left out `DISTINCT`. The originals ask for "the number of awards"; the
  descriptions say "unique awards", which is what the reference query counts.
- **The wrong "currently" is gone from claude-sonnet-5's descriptions:** 0 of the 73 queries
  that use `playsFor` without a year. gemini-3.1-flash-lite makes the slip in 8 and
  gpt-5.4-nano in 5. On the first 40 questions gemini-3.1-flash-lite made it once before the
  prompt changed and twice after, so nothing shows that the change caused it.
- **A Cypher rule that the models miss.** One `MATCH` never uses the same link twice, so
  "positions of players who also play as power forwards" leaves out power forward itself
  (n098, n193). No description says so, and claude-sonnet-5 states the opposite.
- **Predictions.** The first held. The second held narrowly (4.8 points). The third is half
  right: gpt-5.4-nano is the weakest writer from every source, but gains only 1.4 points
  from descriptions, within chance. Its large gain on the first 40 questions was luck.

**A free look at luck.** The "original question" row repeats the samples run of 2026-12-28:
same prompt, questions and database. Between the two, claude-sonnet-5 changed on 6 of 257
questions (85.6% -> 86.4%), gemini-3.1-flash-lite on none (75.1% both times) and
gpt-oss-120b on 17 (85.2% -> 84.0%). So one run is within about a point of the next here.

Caveats: one run, one graph, and only the simple layout. Beating the original questions
partly shows that those are sometimes vague, not that a model writes better English.

## 2026-12-30, last: a second graph

No model was called. CypherBench's company graph is ready in two layouts,
`company-original` and `company-middle-nodes`, described in `company/README.md`. It
replaces the earlier idea of `flight_accident` or `fictional_character`: no link in those
two holds a property, so a middle node there would be artificial. Neo4j's
text2cypher-2025v1 fits less well: 2,310 of its 4,438 test questions do not name the
database they belong to.

- **336 of the 347 questions are asked.** 192 of them need another query once the CEO and
  board links have a middle node: 144 with one extra step and 48 with two.
- **A flaw in CypherBench.** Its queries for "youngest" and "newest" sort downwards, and
  Cypher then puts missing values first, so the published answer is any row without a
  date. This hits six company questions, which are left out.
- **One NBA question has the same flaw: n244.** "Who is the youngest player to have ever
  played for the same team as Billy Donovan?" has the published answer Mike Terpstra, who
  has no birth date in the data. By the data it is Jaylin Williams. claude-sonnet-5 skips
  the missing dates in every run with a schema and is marked wrong each time. One question
  is at most 0.4 points, so no finding changes and the saved scores stay as they are.
- `tools/nba.js` now loads both graphs. The NBA files and all earlier prompts are unchanged.

## Next

- Run the company graph: both layouts, plain and structured prompt, four models. That is
  5,376 calls and roughly $4. It tests whether extra steps cost as much on a second graph
  and whether the structured prompt wins it back.
- Decide whether to drop n244 from the NBA questions and mark the saved answers again.
- `property-nodes` alone with the plain prompt.
- Try telling the models the `UNWIND` rule in the prompt.
- Later: repeat runs. The samples prompt has been repeated once on `original` for three
  models (see 2026-12-30). Next would be the other prompts, then the Groq models.
