const fs = require("fs");
const path = require("path");

const HERE = __dirname;
const ROUND = process.argv[2] === "first" ? "first" : "hard";
const RESULTS = path.join(HERE, ROUND === "hard" ? "results/hard" : "results");
const GOLD = path.join(HERE, ROUND === "hard" ? "gold-hard.jsonl" : "gold.jsonl");
const OUT = path.join(RESULTS, "analysis.json");
const AGGREGATES = /\b(count|sum|avg|min|max|collect)\s*\(/i;

const KINDS = [
  ["no_query", "No query produced"],
  ["sql_habit", "Wrote SQL instead of Cypher"],
  ["misplaced_where", "Put WHERE straight after UNWIND or somewhere else Cypher forbids"],
  ["lost_variable", "Used a variable that was no longer available"],
  ["outdated_syntax", "Used old Cypher that Neo4j has removed"],
  ["type_error", "Gave a function the wrong kind of value"],
  ["exec_error", "Other syntax error or failed query"],
  ["hallucinated_schema", "Used labels, relationships or properties that do not exist"],
  ["wrong_direction", "Followed a relationship the wrong way"],
  ["wrong_endpoint", "Connected node types the relationship never connects"],
  ["wrong_property", "Used a property from a different node type"],
  ["missed_aggregation", "Missed a count or other aggregation"],
  ["empty_result", "Returned nothing"],
  ["wrong_values", "Right rows, wrong numbers"],
  ["extra_rows", "Right answers plus extra ones"],
  ["missing_rows", "Some right answers missing"],
  ["partial", "Some right rows, some wrong"],
  ["wrong", "Returned the wrong answers"]
];
const SQL_WORDS = /\bSELECT\b|\bNOT\s+IN\b|\bHAVING\b|\bOVER\s*\(|\bJOIN\b|\bFROM\s+\w+/i;

function errorKind(error, cypher) {
  if (SQL_WORDS.test(stripStrings(cypher))) return "sql_habit";
  if (/^Invalid input 'WHERE'/.test(error)) return "misplaced_where";
  if (/Variable `.*` not defined|not possible to access variables declared before/.test(error)) return "lost_variable";
  if (/no longer (supported|be used)|Unknown function|semantics of using colon/.test(error)) return "outdated_syntax";
  if (/^Type mismatch/.test(error)) return "type_error";
  return "exec_error";
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === "\"" && text[i + 1] === "\"") { cell += "\""; i += 1; }
      else if (c === "\"") quoted = false;
      else cell += c;
    } else if (c === "\"") quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const truthy = (v) => v === "true" || v === "1";
const stripStrings = (cypher) => cypher.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "\"\"");

function nodeParts(inner) {
  const m = /^\s*`?(\w*)`?\s*(?::\s*`?(\w+)`?)?/.exec(inner);
  return { variable: m ? m[1] : "", label: m ? m[2] || "" : "" };
}

function schemaWords(cypher) {
  const text = stripStrings(cypher);
  const labels = [...text.matchAll(/\(\s*`?\w*`?\s*((?::\s*`?\w+`?\s*)+)/g)]
    .flatMap((m) => m[1].split(":").map((x) => x.replace(/[`\s]/g, "")).filter(Boolean));
  const rels = [...text.matchAll(/\[\s*`?\w*`?\s*:\s*([`\w|:\s]+?)\s*(?:\*[\d.]*)?\s*(?:\{|\])/g)]
    .flatMap((m) => m[1].split(/[|:]/).map((x) => x.replace(/[`\s]/g, "")).filter(Boolean));
  const nodes = labelMap(text);
  const props = [...text.matchAll(/\b([A-Za-z_]\w*)\.([A-Za-z_]\w*)\b(?!\s*\()/g)]
    .filter((m) => nodes.has(m[1]))
    .map((m) => m[2]);
  const mapKeys = [...text.matchAll(/\(\s*`?\w*`?\s*(?::\s*`?\w+`?\s*)+\{([^{}]*)\}/g)]
    .flatMap((m) => [...m[1].matchAll(/([A-Za-z_]\w*)\s*:/g)].map((k) => k[1]));
  return { labels, rels, props: [...props, ...mapKeys] };
}

function unknownSchema(cypher, schema) {
  const words = schemaWords(cypher);
  const unknown = [
    ...words.labels.filter((x) => !schema.labels.has(x)).map((x) => `label :${x}`),
    ...words.rels.filter((x) => !schema.rels.has(x)).map((x) => `relationship :${x}`),
    ...words.props.filter((x) => !schema.props.has(x)).map((x) => `property .${x}`)
  ];
  return [...new Set(unknown)];
}

function labelMap(text) {
  const labelOf = new Map();
  for (const m of text.matchAll(/\(\s*`?(\w+)`?\s*:\s*`?(\w+)`?/g)) labelOf.set(m[1], m[2]);
  return labelOf;
}

function misplacedProperties(cypher, schema) {
  if (!schema.labelProps) return [];
  const text = stripStrings(cypher);
  const labelOf = labelMap(text);
  const found = [...text.matchAll(/\b([A-Za-z_]\w*)\.([A-Za-z_]\w*)\b(?!\s*\()/g)]
    .map((m) => [labelOf.get(m[1]), m[2]])
    .concat([...text.matchAll(/\(\s*`?\w*`?\s*:\s*`?(\w+)`?\s*\{([^{}]*)\}/g)]
      .flatMap((m) => [...m[2].matchAll(/([A-Za-z_]\w*)\s*:/g)].map((k) => [m[1], k[1]])))
    .filter(([label, prop]) => label && schema.labelProps[label] && !schema.labelProps[label].has(prop) && schema.props.has(prop))
    .map(([label, prop]) => `${label}.${prop}`);
  return [...new Set(found)];
}

function directedTriples(cypher) {
  const text = stripStrings(cypher);
  const labelOf = labelMap(text);
  const resolve = ({ variable, label }) => label || labelOf.get(variable) || "";
  const triples = [];
  const re = /\(([^()]*)\)\s*(<?)-\s*\[([^\]]*)\]\s*-(>?)\s*(?=\(([^()]*)\))/g;
  for (const m of text.matchAll(re)) {
    const type = (/:\s*`?(\w+)/.exec(m[3]) || [])[1];
    if (!type || (m[2] && m[4]) || (!m[2] && !m[4])) continue;
    const left = resolve(nodeParts(m[1]));
    const right = resolve(nodeParts(m[5]));
    if (!left || !right) continue;
    triples.push(m[2] ? [right, type, left] : [left, type, right]);
  }
  return triples;
}

function classify(row, schema, expected) {
  if (row.gen_error || !row.generated_cypher) return { kind: "no_query", detail: row.gen_error || "empty answer" };
  if (row.exec_error) return { kind: errorKind(row.exec_error, row.generated_cypher), detail: row.exec_error.slice(0, 160) };
  const unknown = unknownSchema(row.generated_cypher, schema);
  if (unknown.length) return { kind: "hallucinated_schema", detail: unknown.join(", ") };
  const triples = directedTriples(row.generated_cypher).filter(([a, t, b]) => !expected.has(`${a}|${t}|${b}`));
  const reversed = triples.filter(([a, t, b]) => expected.has(`${b}|${t}|${a}`));
  if (reversed.length) return { kind: "wrong_direction", detail: reversed.map(([a, t, b]) => `(${a})-[:${t}]->(${b})`).join(", ") };
  if (schema.patternsKnown && triples.length) return { kind: "wrong_endpoint", detail: triples.map(([a, t, b]) => `(${a})-[:${t}]->(${b}) does not exist`).join(", ") };
  const misplaced = misplacedProperties(row.generated_cypher, schema);
  if (misplaced.length) return { kind: "wrong_property", detail: `${misplaced.join(", ")} is not a property of that node type` };
  if (AGGREGATES.test(row.gold_cypher) && !AGGREGATES.test(row.generated_cypher)) return { kind: "missed_aggregation", detail: "" };
  if (Number(row.gen_rows) === 0) return { kind: "empty_result", detail: `gold has ${row.gold_rows} rows` };
  if (row.row_diff) return { kind: row.row_diff === "mixed_rows" ? "partial" : row.row_diff, detail: `returned ${row.gen_rows} rows, the reference has ${row.gold_rows}` };
  if (Number(row.entity_recall) > 0) return { kind: "partial", detail: `found ${Math.round(Number(row.entity_recall) * 100)}% of the right answers` };
  return { kind: "wrong", detail: "" };
}

function loadRuns() {
  return fs.readdirSync(RESULTS)
    .filter((f) => /^run-.*\.json$/.test(f))
    .sort()
    .map((f) => {
      const stamp = f.slice(4, -5);
      const run = JSON.parse(fs.readFileSync(path.join(RESULTS, f), "utf8"));
      const csv = path.join(RESULTS, `results-${stamp}.csv`);
      return fs.existsSync(csv) && !run.dryRun ? { stamp, run, rows: parseCsv(fs.readFileSync(csv, "utf8")) } : null;
    })
    .filter(Boolean);
}

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);

function buildSchema(source) {
  const labelProps = source.labelProperties && Object.keys(source.labelProperties).length
    ? Object.fromEntries(Object.entries(source.labelProperties).map(([l, keys]) => [l, new Set(keys)]))
    : null;
  return {
    labels: new Set(source.labels),
    rels: new Set(source.relationshipTypes),
    props: new Set(source.propertyKeys),
    patternsKnown: Boolean(source.patterns && source.patterns.length),
    labelProps
  };
}

function main() {
  const runs = loadRuns();
  if (!runs.length) throw new Error("No completed runs in results/.");
  const schemaSource = [...runs].reverse().map((r) => r.run.schema).find((s) => s && s.patterns && s.patterns.length) || runs[runs.length - 1].run.schema;
  const schema = buildSchema(schemaSource);
  const gold = fs.readFileSync(GOLD, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const expected = schema.patternsKnown
    ? new Set(schemaSource.patterns.map((t) => t.join("|")))
    : new Set(gold.flatMap((g) => directedTriples(g.cypher)).map((t) => t.join("|")));

  const rows = runs.flatMap((r) => r.rows.map((row) => ({ ...row, prompt: r.run.promptProfile, stamp: r.stamp })));
  const correct = (row) => !row.gen_error && !row.exec_error && truthy(row.answer_match ?? row.entity_complete);
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.model}|${row.prompt}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const summary = [...groups.entries()].map(([key, list]) => {
    const [model, prompt] = key.split("|");
    const runPcts = [...new Set(list.map((r) => r.stamp))].map((stamp) => {
      const mine = list.filter((r) => r.stamp === stamp);
      return pct(mine.filter(correct).length, mine.length);
    });
    const byCategory = Object.fromEntries([...new Set(gold.map((g) => g.category))].map((d) => {
      const sub = list.filter((r) => r.category === d);
      return [d, { n: sub.length, correct: sub.filter(correct).length, pct: pct(sub.filter(correct).length, sub.length) }];
    }));
    return {
      model, prompt, n: list.length,
      correct: list.filter(correct).length,
      correctPct: pct(list.filter(correct).length, list.length),
      exact: list.filter((r) => truthy(r.exact_match)).length,
      exactPct: pct(list.filter((r) => truthy(r.exact_match)).length, list.length),
      noQuery: list.filter((r) => r.gen_error).length,
      execErrors: list.filter((r) => r.exec_error).length,
      meanLatencyMs: Math.round(list.reduce((s, r) => s + Number(r.gen_latency_ms || 0), 0) / list.length),
      usd: list.reduce((t, r) => t + Number(r.gen_usd || 0), 0),
      runs: runPcts.length, runPcts, byCategory
    };
  }).sort((a, b) => a.prompt.localeCompare(b.prompt) || b.correctPct - a.correctPct);

  const failures = rows.filter((r) => !correct(r)).map((r) => ({
    model: r.model, prompt: r.prompt, qid: r.qid, difficulty: r.difficulty, category: r.category,
    question: r.question, gold: r.gold_cypher, generated: r.generated_cypher,
    goldRows: Number(r.gold_rows), genRows: Number(r.gen_rows), recall: Number(r.entity_recall),
    ...classify(r, schema, expected)
  }));
  const failureCounts = Object.fromEntries(KINDS.map(([k]) => [k, failures.filter((f) => f.kind === k).length]));
  const failureByModel = [...groups.keys()].map((key) => {
    const [model, prompt] = key.split("|");
    const mine = failures.filter((f) => f.model === model && f.prompt === prompt);
    return { model, prompt, ...Object.fromEntries(KINDS.map(([k]) => [k, mine.filter((f) => f.kind === k).length])) };
  });

  const perQuestion = gold.map((g) => ({
    qid: g.id, difficulty: g.difficulty, category: g.category, question: g.question,
    results: Object.fromEntries([...groups.keys()].map((key) => {
      const mine = groups.get(key).filter((r) => r.qid === g.id);
      return [key, mine.length ? mine.filter(correct).length / mine.length : null];
    }))
  }));

  const analysis = {
    at: new Date().toISOString(),
    round: ROUND,
    goldCount: gold.length,
    kinds: Object.fromEntries(KINDS),
    summary, failureCounts, failureByModel, perQuestion, failures
  };
  fs.writeFileSync(OUT, JSON.stringify(analysis, null, 2));

  console.log(`\nround: ${ROUND}\n`);
  console.log("prompt      model                  correct   exact   no query  failed to run");
  for (const s of summary) {
    console.log(`${s.prompt.padEnd(11)} ${s.model.padEnd(22)} ${`${s.correct}/${s.n}`.padEnd(5)} ${String(s.correctPct).padStart(5)}%  ${String(s.exactPct).padStart(5)}%  ${String(s.noQuery).padStart(8)}  ${String(s.execErrors).padStart(13)}`);
  }
  console.log("\nwhy answers were wrong (all models and prompts)");
  for (const [k, label] of KINDS) console.log(`  ${String(failureCounts[k]).padStart(3)}  ${label}`);
  console.log(`\nwritten: ${path.relative(HERE, OUT)}`);
}

if (require.main === module) main();

module.exports = { classify, unknownSchema, directedTriples, misplacedProperties, buildSchema, parseCsv };
