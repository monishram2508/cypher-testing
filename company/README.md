# Company graph

A second CypherBench graph, to test whether the layout findings from the
[NBA graph](../nba/README.md) hold elsewhere. It has companies, their founders,
CEOs, board members, countries and industries.

| Round | Labels | Relationship types | Nodes | Relationships | Queries that change |
|---|---|---|---|---|---|
| `company-original` | 4 | 6 | 581,306 | 299,581 | 0 |
| `company-middle-nodes` | 6 | 8 | 589,694 | 307,969 | 192 |

Both rounds ask the same 336 questions. The two relationships that hold years get
a node in the middle, which then holds the years:

| Original | Becomes |
|---|---|
| `hasCEO` | `hasCeoTerm` → `CeoTerm` → `servedBy` |
| `hasBoardMember` | `hasBoardSeat` → `BoardSeat` → `heldBy` |

144 questions need no extra step, 144 need one and 48 need two. The first group
is a comparison inside the same database: only the prompt changes for it.

```bash
node tools/nba.js load company-original     # about 45 seconds
npm run eval -- --round company-original --models gpt-oss-120b --prompt plain
npm run analyze -- company-original
```

## Why this graph

- Its CEO and board links have a start and an end year, like `playsFor` in the
  NBA graph. A middle node is a natural design for such a link. The smaller
  `flight_accident` and `fictional_character` graphs have no link with
  properties, so a middle node there would be artificial.
- `politics` fits too, but its file (695 MB) is larger than Node.js can read as
  one text.

## The 11 questions left out

CypherBench has 347 questions for this graph.

- c007 and c073 return a list, as in the NBA graph.
- c003, c129 and c246 ask for people "not" from a place, and the published
  answers silently drop everyone whose place is not recorded.
- c035, c130, c188, c191, c224 and c259 ask for the youngest person or the newest
  company. Cypher sorts missing values first when it sorts downwards, so the
  published answer is any row without a date. Two of them give another row here.

`node tools/nba.js check company-original` compares all 347: 345 match the
published answers in both versions. The two that do not are c035 and c224.

## Limits

- It is over 100 times larger than the NBA graph, but the models only see the
  schema, so size mostly affects how long a query takes. With 20 at once, the
  slowest reference query took 6 seconds. The limit is 20.
- Queries written for the original layout fail on 181 of the 192 changed questions
  in `company-middle-nodes`, always with wrong rows and never an error. The other
  11 ask "either A or B", and the unchanged half already covers the answer.
- Only the two versions that test extra steps exist. The other NBA versions were
  not built.
- `c296` stores its company as "Teva- Pharmaceutical Industries Ltd.", with a
  stray hyphen that the question does not have.

Source: [CypherBench](https://github.com/megagonlabs/cypherbench), Apache 2.0.
