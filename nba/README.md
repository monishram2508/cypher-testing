# NBA schema versions

Six databases hold the same NBA facts and are asked the same 257 CypherBench
questions. Only the layout changes. A score difference between them therefore
points to the schema, not to the data or the questions.

| Version | Labels | Relationship types | Nodes | Queries that change | What it tests |
|---|---|---|---|---|---|
| `original` | 7 | 7 | 4,327 | 0 | CypherBench's own schema, the baseline |
| `middle-nodes` | 11 | 11 | 18,155 | 178 | Longer paths |
| `property-nodes` | 12 | 12 | 8,429 | 15 | A bigger schema that most questions do not need |
| `merged-labels` | 3 | 7 | 4,327 | 174 | Vague labels, clear relationship names |
| `vague-links` | 3 | 3 | 4,327 | 174 | Vague labels and vague relationship names: the model must filter on `type` |
| `combined` | 16 | 16 | 22,257 | 183 | The most complex: `middle-nodes` plus `property-nodes` |

CypherBench has 270 questions for this graph, and every rewritten query returns
the published answer: 270 of 270 in all six versions. Check it again with
`node tools/nba.js check`. 13 of the 270 are then left out (see below).

## Running models on a version

One version is loaded at a time, and a run stops if the database holds a
different one.

```bash
node tools/nba.js load combined
npm run eval -- --round combined --models gpt-oss-120b --prompt structured
npm run analyze -- combined
```

Results go to `results/nba/<version>/`. The first run is described in
`../NOTES.md` (2026-12-28). `node tools/respell.js combined` shows how many wrong
answers only misspell a name.

## What each version changes

**`middle-nodes`**: four direct links get a node in the middle, which holds the
years and shirt numbers.

```mermaid
graph LR
  P1[Player] -- playsFor --> T1[Team]
  P2[Player] -- hasStint --> S[Stint] -- withTeam --> T2[Team]
```

| Original | Becomes |
|---|---|
| `playsFor` | `hasStint` → `Stint` → `withTeam` |
| `draftedBy` | `hasDraftPick` → `DraftPick` → `madeBy` |
| `receivesAward` | `hasAwardWin` → `AwardWin` → `ofAward` |
| `hasHomeVenue` | `hasTenancy` → `Tenancy` → `atVenue` |

**`property-nodes`**: properties that name a person, place or organisation become
nodes. Team: `coachedBy` → `Coach`, `ownedBy` → `Owner`. Player: `citizenOf` →
`Country`, `attended` → `School`, `bornIn` → `Place`.

**`merged-labels`**: `Venue`, `Division`, `Position`, `Award` and `Conference`
become one label, `Entity`, with the old label kept in `type`.

**`vague-links`**: `merged-labels`, plus one name, `relatedTo`, for the five
relationships that lead to an `Entity`: `hasHomeVenue`, `partOfDivision`,
`playsPosition`, `receivesAward` and `partOfConference`.

**`combined`**: `middle-nodes` and `property-nodes` together.

## The same fact in different layouts

```cypher
// Robert Reid's teams
(:Player {name: 'Robert Reid'})-[:playsFor]->(:Team)                          // original
(:Player {name: 'Robert Reid'})-[:hasStint]->(:Stint)-[:withTeam]->(:Team)    // middle-nodes, combined

// A team's head coach
(t:Team) RETURN t.head_coach                                                  // original
(:Team)-[:coachedBy]->(:Coach)                                                // property-nodes, combined

// Teams in the Southeast Division
(:Team)-[:partOfDivision]->(:Division {name: 'Southeast Division'})           // original
(:Team)-[:partOfDivision]->(:Entity {type: 'Division', name: 'Southeast Division'})  // merged-labels
(:Team)-[:relatedTo]->(:Entity {type: 'Division', name: 'Southeast Division'})       // vague-links
```

## The 13 questions left out

- n026, n029, n058, n069, n070, n103, n188, n191, n246 and n267 return a list,
  such as a team's owners. Once owners are nodes, a model naturally returns one
  row each, and the scorer marks that wrong.
- n017, n097 and n152 depend on missing data. n017 and n097 ask for teams or
  players "not" linked to something, and the published answers silently drop
  those with nothing recorded. For n017 that is the Atlanta Hawks, who have no
  recorded owner. n152 asks for the owners of the Milwaukee Bucks, who have none
  either.

## What the prompts say

The same as for the archive, minus its text about keywords, plus:

- **Structured prompt:** which relationship holds which property. Without it, the
  years would only be visible in the versions with middle nodes.
- **Samples prompt:** the structured prompt plus the first three values of each
  text property, alphabetically, so a model can see that a position is written
  `point forward`, not "Point Forward". `node tools/nba.js check` saves them in the schema files.
- **`merged-labels` and `vague-links`, all prompts:** the possible `type` values.
- **All versions, all prompts:** something is current when it has a start year
  and no end year, and without a start year its dates are unknown.

## Limits

- `property-nodes` changes only 15 of the 257 queries. Read
  it as a test of whether extra schema distracts a model.
- `merged-labels` is a mild test. Only 10 of its 174 changed queries give another
  answer without the `type` filter, because the relationship names stay clear. In
  `vague-links` it is 76 of 174.
- n244 asks for the youngest teammate of Billy Donovan, and the published answer is a
  player without a birth date: Cypher sorts missing values first when it sorts
  downwards. A model that skips missing dates is marked wrong there.
- 8,525 of the 10,223 `playsFor` links have no start year. The 16 questions
  that use years (8 name a year, 8 ask about current links) cover only the links
  that have a start year.
- Queries written for the original schema fail on 180 of the 183 changed questions
  in `combined`, always with wrong rows and never an error. The other three ask
  "either A or B", and the unchanged half already covers the answer.
- CypherBench has been public since December 2024, so models may have seen the
  original schema. The changed versions are new, which could widen the gap.

Files: `<version>.jsonl` holds the 257 questions and rewritten queries,
`<version>-schema.json` the schema read from the running database. Source:
[CypherBench](https://github.com/megagonlabs/cypherbench), Apache 2.0.
