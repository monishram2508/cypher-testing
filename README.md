# cypher-testing

How accurately do language models turn plain-English questions into Cypher
queries, and why do the weaker ones fail?

Language models are asked plain-English questions about a Neo4j graph of a
literary archive (works by South Asian women writers in Urdu and Telugu). Each
generated query is run on the database and its rows are compared with a checked
reference query.

Research log: `NOTES.md`. There are two rounds on the archive, and the same scripts
also run on [two CypherBench graphs](#cypherbench-graphs), NBA and company:

| Round | Questions | Marking | Results |
|---|---|---|---|
| `hard` (default) | `gold-hard.jsonl`, 40 hard questions | `answer_match`, strict | `results/hard/` |
| `first` | `gold.jsonl`, 20 questions | `entity_complete`, lenient | `results/` |

## Quick start

Needs Node 18 or later, no packages. Copy `.env.example` to `.env` and fill it
in. The database is reached over HTTPS (port 443), so campus Wi-Fi works.

Most models run through Kaggle's model service, which is free up to a daily
quota. With the Kaggle CLI (2.2.5 or later) logged in, get a two-hour token:

```bash
kaggle benchmarks init -y --env-file .env.kaggle --example-file /tmp/example_task.py
kaggle benchmarks quota
```

Then:

```bash
npm run validate-gold       # do the reference queries run?
npm run eval -- --models claude-sonnet-5 --prompt structured
npm run analyze             # merge all runs, sort the failures by kind (add -- combined for an NBA round)
npm run report              # write report/index.html
npm test
```

| Flag | Effect |
|---|---|
| `--round first` | Use the first round's questions (default: `hard`) |
| `--round combined` | Use an NBA version: `original`, `middle-nodes`, `property-nodes`, `merged-labels`, `vague-links` or `combined`, or a company version: `company-original` or `company-middle-nodes` |
| `--models a,b` | Only these ids from `models.json` |
| `--prompt plain` | Schema lists only (default) |
| `--prompt no-schema` | `plain` without the schema, as a baseline |
| `--prompt structured` | Adds which labels each relationship connects and which properties each label has |
| `--prompt samples` | `structured` plus up to three example values per text property (CypherBench graphs only) |
| `--prompt production` | The archive app's own prompt |
| `--limit 5` | First N questions only |
| `--tag name` | Added to the result file names |
| `--discover` | List models that can be called |
| `--dry-run` | Generate queries without running them |

`node rescore.js <label>` re-runs the saved queries in `results/hard/` with the
current scorer and keeps the old files in `results/hard/discarded/<label>/`.

## The hard questions

Eight types, five questions each: all or none, averages and shares, top of each
group, several counts at once, chains of links, dates and gaps, keyword
overlap, data mismatches. No question names a relationship to follow.

They are defined in `tools/build_gold.js`. To check the answer key without
Cypher, export the graph and recompute every answer in Python:

```bash
node tools/export_graph.js /tmp/graph.json && python3 tools/check_gold.py /tmp/graph.json
```

## Strict marking (`answer_match`)

A query is correct when some choice of its returned columns gives exactly the
reference rows. Column names, column order, row order, repeated rows, letter
case and extra columns do not matter. Wrong numbers, missing rows and extra
rows do. `row_diff` records how a wrong answer differs.

The report also shows `exact_match`, which is closer to the execution accuracy
other papers report. It fails an answer with an extra column or a repeated row.

## Round trip: Cypher to English and back

`npm run roundtrip` asks every model to describe each reference query as an
English question, then asks every model to turn every question back into Cypher.
A round trip works when the final query returns the reference query's rows.

```bash
npm run roundtrip -- --round hard --models claude-sonnet-5,gpt-oss-120b --limit 40
```

- It takes the same `--round`, `--models`, `--limit` and `--prompt` flags, and
  uses the structured prompt unless told otherwise.
- With M models and N questions it makes N x M x (M + 2) calls.
- The `human` row starts from the original question, so a low score there is the
  rewriting model's own weakness and not a loss in translation.
- A description that copies names such as `start_year` or `playsFor` is flagged,
  and the scores are also shown without those.
- Answers are saved one by one in `results/roundtrip/`. The same command run
  again only repeats failed calls. Delete the file to start over, for example
  after changing a prompt.

## First-round scoring

For each (model, question): generate Cypher → safety gate → execute gold and
candidate → canonicalise → compare.

### Canonicalisation

Applied identically to both sides before comparing:

- Node → its property map, element id discarded
- Relationship → `{type, properties}`
- **Arrays are sorted.** Cypher's `collect()` has no guaranteed order without an
  explicit `ORDER BY`, so positional comparison produces false negatives. The
  cost is that a question genuinely about ordering *inside a list* cannot be
  scored strictly.
- Floats rounded to 6 decimal places; strings whitespace-normalised
- **A row becomes a sorted tuple of its values.** Column names and column order
  are discarded, because `RETURN w.title AS title` and `... AS workTitle` are
  the same answer.
- **A result is a multiset of rows.** Row order is ignored; duplicate rows are
  significant.

### Three metrics, because no single one is honest here

| Metric | Asks | Fails when |
|---|---|---|
| `exact_match` | Identical multisets? | Correct answer in a different projection |
| `entity_match` | Same set of entities? | Candidate returns extra context |
| `entity_complete` | Did it find everything gold found? | Candidate genuinely missed rows |

`entity_recall` and `entity_jaccard` give the underlying numbers for partial
credit.

The third metric exists because of something the first run revealed. Asked
*"which works did Fatima Alam Ali write?"*, the model produced:

```cypher
MATCH (a:Author {name: "Fatima Alam Ali"})-[r:WROTE]->(w:Work) RETURN a, r, w LIMIT 50
```

That is correct, and it is what the production prompt **demands** — results are
rendered as a graph, so the prompt forbids bare projections. But gold returns
`w.title`, so `exact_match` fails on shape, and `entity_match` fails too because
the author node is an extra entity. Only `entity_complete` reports it as right.

**Read them together.** High completeness with low exact means the model is
correct but shaped differently. Low completeness means it is actually wrong.

### Safety

Generated Cypher runs against the real archive. Everything executes in a **read
transaction**, and any query matching write clauses (`CREATE`, `MERGE`,
`DELETE`, `SET`, `REMOVE`, `DROP`, `FOREACH`, `LOAD CSV`, writing `CALL {}`) or
restricted procedures is **refused before execution** and recorded as
`blocked_write`. String literals and comments are stripped first, so
`WHERE w.title = "DELETE ME"` is correctly allowed.

## Where "execution accuracy" is ambiguous on this schema

These are properties of the data, not harness bugs. Each one means a reasonable
person could write two different correct queries that return different rows.

1. **`year` is a string.** 121 of 162 works have one; values include `"1976"`,
   `"1944-11-05"`, `"Not Dated"`, `"Various Years"`, `"1926-1929"` and `""`.
   Only **43** are clean four-digit years. "Before 1950" has at least three
   defensible implementations. Gold pins the rule in the question text.

2. **Authorship is stored twice and the two disagree.** There is a `w.author`
   string *and* `(:Author)-[:WROTE]->(:Work)`. **16 works have the string but no
   relationship.** 2 works have two author nodes. 2 have `w.author` ≠
   `Author.name`. "Works by X" is a different set depending on the path taken.
   This is the largest ambiguity in the schema; `q20` tests it directly.

3. **Same split for genre and magazine.** 64 works carry `w.genre`, only 54 have
   `HAS_GENRE`. One disagrees outright: property `"Short Stories"` vs node
   `"Short Story"` — and both exist as separate `Genre` nodes.

4. **Genre is not a clean taxonomy**: `Short Story`, `Short Stories`,
   `Collection of Short Stories`, `Collection of Short Stories by different
   authors`, `Collection`. "How many short-story works" has no single answer.

5. **Duplicate entities.** `Mundadugu` exists as two `Work` nodes with
   conflicting years; `Chalapathi Vijayvardhanam` as two `Author` nodes.
   Questions touching them return two rows where a human expects one.

6. **The production prompt forbids what some questions ask for.** It instructs
   the model never to return a bare count or aggregate. The gold set contains
   aggregation questions by design, so those will fail under
   `--prompt production` and largely pass under `--prompt plain`. That gap is a
   real finding about the app, not a defect here. Run both and compare.

7. **`LIMIT 50` is injected by the production prompt.** Where a gold answer
   would exceed 50 rows, gold pins `LIMIT` too, or the model is penalised for
   obeying its instructions.

## The first-round questions

`gold.jsonl`, one JSON object per line:

| Field | Meaning |
|---|---|
| `id` | Stable identifier, e.g. `q07` |
| `question` | What the model is asked |
| `cypher` | Reference query |
| `difficulty` | `easy` / `medium` / `hard` |
| `category` | `single-hop` / `multi-hop` / `filter` / `aggregation` |
| `expected_rows` | Optional; `--validate-gold` checks against it |
| `notes` | Ambiguities and conventions — read before editing |

20 questions: 6 easy, 11 medium, 3 hard; 5 each of single-hop, multi-hop,
filter and aggregation.

## Output

Written to `results/`, timestamped:

- `results-<stamp>.csv` — one row per (model, question) with both queries, all
  metrics, errors and latencies
- `summary-<stamp>.csv` — execution accuracy per model
- `run-<stamp>.json` — the full run including the schema and prompt profile used

## Standard format

`npm run export-standard` writes the questions to `standard/archive-hard.jsonl`
in the same six columns as Neo4j's public
[text2cypher-2025v1](https://huggingface.co/datasets/neo4j/text2cypher-2025v1)
dataset: `question`, `schema`, `cypher`, `data_source`, `instance_id`,
`database_reference_alias`. Add `-- --round first` for the first round.

It needs no database: the schema comes from `schema-cache.json`, which every
eval run refreshes. The `gold*.jsonl` files stay the source; edit those, not the
exported copy.

## CypherBench graphs

CypherBench's NBA graph in six schema versions, described in
[nba/README.md](nba/README.md), and its company graph in two, described in
[company/README.md](company/README.md). `tools/nba.js` loads both. It needs Docker running and about 1.5 GB of
memory. Download the data once (17 MB, and 219 MB for the company graph):

```bash
B=https://huggingface.co/datasets/megagonlabs/cypherbench/resolve/main
curl -fL --create-dirs --output-dir data/cypherbench -O $B/graphs/simplekg/nba_simplekg.json -O $B/test.json
curl -fL --output-dir data/cypherbench -O $B/graphs/simplekg/company_simplekg.json   # only for the company graph
```

- `node tools/nba.js load merged-labels` starts a local Neo4j with that version
  at http://localhost:7474. The login is written to `.env.nba`.
- `node tools/nba.js check` loads each version of both graphs, compares all answers
  with the published ones and saves the questions to ask. Add a version to check only
  that one.
- `docker rm -f -v cypher-nba` stops it and frees the memory.

## Adding a model

Edit `models.json`. Kaggle and Groq both speak the OpenAI chat format, so a new
provider is one entry in `lib/providers.js`.
