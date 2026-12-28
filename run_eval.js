#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const {
  runRead
} = require("./lib/db");
const {
  ask,
  checkLogin,
  discover
} = require("./lib/providers");
const {
  score
} = require("./lib/score");
const {
  PROMPTS,
  buildPrompt
} = require("./lib/prompts");
const {
  schemaText,
  toStandard
} = require("./lib/standard");
const {
  pickRound,
  parseArgs,
  loadEnv,
  mapPool,
  loadJson,
  loadGold,
  pickModels,
  openRound
} = require("./lib/setup");
const HERE = __dirname;
const csvCell = v => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const toCsv = (rows, cols) => [cols.join(","), ...rows.map(r => cols.map(c => csvCell(r[c])).join(","))].join("\n") + "\n";
function pct(n, d) {
  return d === 0 ? "—" : (100 * n / d).toFixed(1) + "%";
}
function summarise(rows, models, gold) {
  const byDiff = [...new Set(gold.map(g => g.difficulty || "unknown"))];
  return models.map(m => {
    const mine = rows.filter(r => r.model === m.id);
    const n = mine.length;
    const s = {
      model: m.id,
      provider: m.provider,
      n,
      correct: mine.filter(r => r.answer_match === true).length,
      exact: mine.filter(r => r.exact_match === true).length,
      entity: mine.filter(r => r.entity_match === true).length,
      complete: mine.filter(r => r.entity_complete === true).length,
      gen_errors: mine.filter(r => r.gen_error).length,
      exec_errors: mine.filter(r => r.exec_error).length,
      blocked: mine.filter(r => r.blocked_write).length,
      mean_latency_ms: n ? Math.round(mine.reduce((a, r) => a + (Number(r.gen_latency_ms) || 0), 0) / n) : 0,
      mean_jaccard: n ? (mine.reduce((a, r) => a + (Number(r.entity_jaccard) || 0), 0) / n).toFixed(3) : "0",
      mean_recall: n ? (mine.reduce((a, r) => a + (Number(r.entity_recall) || 0), 0) / n).toFixed(3) : "0"
    };
    s.correct_pct = pct(s.correct, n);
    s.exact_pct = pct(s.exact, n);
    s.entity_pct = pct(s.entity, n);
    s.complete_pct = pct(s.complete, n);
    byDiff.forEach(d => {
      const sub = mine.filter(r => r.difficulty === d);
      s[`exact_${d}`] = pct(sub.filter(r => r.exact_match === true).length, sub.length);
      s[`complete_${d}`] = pct(sub.filter(r => r.entity_complete === true).length, sub.length);
    });
    return s;
  });
}
function printTable(summary) {
  const cols = [["model", 26], ["n", 3], ["correct_pct", 11], ["exact_pct", 9], ["gen_errors", 10], ["exec_errors", 11], ["blocked", 7], ["mean_latency_ms", 15]];
  const head = cols.map(([c, w]) => c.padEnd(w)).join(" ");
  console.log("\n" + head);
  console.log("-".repeat(head.length));
  summary.forEach(s => console.log(cols.map(([c, w]) => String(s[c]).padEnd(w)).join(" ")));
}
async function main() {
  const args = parseArgs(process.argv);
  const roundName = args.opts.round || "hard";
  const round = pickRound(roundName);
  const envFile = loadEnv(round);
  if (args.flags.has("discover")) {
    console.log("Callable models right now:\n");
    const d = await discover();
    Object.entries(d).forEach(([prov, list]) => {
      console.log(`  ${prov}`);
      list.forEach(m => console.log(`      ${m}`));
      console.log("");
    });
    console.log("Copy the ones you want into models.json.");
    return;
  }
  console.log(envFile ? `config: ${envFile}` : "config: no .env found, using process environment");
  const RESULTS = path.join(HERE, round.results);
  const gold = loadGold(round.gold, args.opts.limit);
  if (args.flags.has("export-standard")) {
    const schema = schemaText(loadJson(round.schema));
    const rows = loadGold(round.gold).map(g => toStandard(g, { schema, database: round.database, round: roundName }));
    const file = path.join(HERE, "standard", `${round.database}-${roundName}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join("\n") + "\n");
    console.log(`${rows.length} questions written to ${path.relative(process.cwd(), file)}`);
    return;
  }
  const cfg = loadJson("models.json");
  const promptName = args.opts.prompt || "plain";
  if (!PROMPTS[promptName]) {
    throw new Error(`Unknown prompt profile "${promptName}". Available: ${Object.keys(PROMPTS).join(", ")}`);
  }
  const models = pickModels(cfg, args.opts.models);
  const validateOnly = args.flags.has("validate-gold");
  if (!validateOnly && !models.length) {
    throw new Error("No models enabled. Edit models.json, or run --discover to see what is callable.");
  }
  if (!validateOnly) models.forEach(checkLogin);
  let driver = null;
  let schema;
  const dryRun = args.flags.has("dry-run");
  if (!dryRun) {
    try {
      ({ db: driver, schema } = await openRound(roundName));
      console.log("connected to Neo4j");
    } catch (err) {
      console.error("\n" + err.message + "\n");
      process.exit(2);
    }
  }
  if (validateOnly) {
    console.log(`\nvalidating ${gold.length} gold queries\n`);
    let bad = 0;
    for (const g of gold) {
      const r = await runRead(driver, g.cypher);
      const expected = g.expected_rows;
      const mismatch = expected !== undefined && r.ok && r.records.length !== expected;
      if (!r.ok || mismatch) bad++;
      const status = !r.ok ? "ERROR " : mismatch ? "ROWS? " : "ok    ";
      const detail = !r.ok ? r.error : mismatch ? `${r.records.length} rows, gold says ${expected}` : `${r.records.length} rows`;
      console.log(`  ${status} ${g.id}  ${String(g.difficulty).padEnd(6)} ${detail}`);
    }
    console.log(bad ? `\n${bad} of ${gold.length} gold queries need attention.` : `\nAll ${gold.length} gold queries run and match their expected row counts.`);
    await driver.close();
    process.exit(bad ? 1 : 0);
  }
  const schemaCache = path.join(HERE, round.schema);
  if (driver) {
    if (round.database === "archive") fs.writeFileSync(schemaCache, JSON.stringify({
      at: new Date().toISOString(),
      ...schema
    }, null, 2));
  } else if (fs.existsSync(schemaCache)) {
    schema = loadJson(schemaCache);
    console.log(`schema: from ${round.schema} — database not connected`);
  } else {
    schema = {
      labels: [],
      relationshipTypes: [],
      propertyKeys: []
    };
    console.log("schema: EMPTY — no database and no cache, so the prompt has no schema to work from");
  }
  const systemPrompt = buildPrompt(promptName, schema, round);
  console.log(`prompt profile: ${promptName}`);
  console.log(`gold questions: ${gold.length}`);
  console.log(`models: ${models.map(m => m.id).join(", ")}\n`);
  const goldResults = {};
  if (!dryRun) {
    for (const g of gold) {
      goldResults[g.id] = await runRead(driver, g.cypher);
      if (!goldResults[g.id].ok) {
        console.warn(`  warning: gold ${g.id} failed to run — ${goldResults[g.id].error}`);
      }
    }
  }
  const defaults = cfg.defaults || {};
  const rows = [];
  for (const m of models) {
    process.stdout.write(`${m.id}\n`);
    const answered = await mapPool(gold, m.concurrency ?? defaults.concurrency ?? 1, async g => {
      const gen = await ask(m, defaults, systemPrompt, g.question);
      const row = {
        model: m.id,
        provider: m.provider,
        model_name: m.model,
        qid: g.id,
        difficulty: g.difficulty || "",
        category: g.category || "",
        question: g.question,
        gold_cypher: g.cypher,
        generated_cypher: gen.cypher,
        gen_error: gen.ok ? "" : gen.error,
        gen_latency_ms: gen.ms,
        gen_tokens: gen.tokens ?? "",
        gen_usd: gen.usd ?? "",
        exec_error: "",
        blocked_write: false,
        answer_match: "",
        exact_match: "",
        entity_match: "",
        entity_complete: "",
        entity_recall: "",
        entity_jaccard: "",
        gold_rows: "",
        gen_rows: "",
        gold_exec_ms: "",
        gen_exec_ms: ""
      };
      if (!dryRun && gen.ok && gen.cypher) {
        const gr = goldResults[g.id];
        const cr = await runRead(driver, gen.cypher);
        row.blocked_write = cr.blocked === true;
        row.exec_error = cr.ok ? "" : cr.error;
        row.gen_exec_ms = cr.ms;
        row.gold_exec_ms = gr.ms;
        if (gr.ok && cr.ok) {
          const s = score(gr.records, cr.records);
          Object.assign(row, s);
        } else {
          row.answer_match = false;
          row.exact_match = false;
          row.entity_match = false;
          row.entity_complete = false;
          row.entity_recall = 0;
          row.entity_jaccard = 0;
          row.gold_rows = gr.ok ? gr.records.length : "";
          row.gen_rows = cr.ok ? cr.records.length : "";
        }
      } else if (gen.ok && !gen.cypher) {
        row.gen_error = "model returned no parseable Cypher";
      }
      const mark = row.answer_match === true ? "=" : row.gen_error ? "E" : row.blocked_write ? "W" : row.exec_error ? "!" : "x";
      process.stdout.write(mark);
      return row;
    });
    rows.push(...answered);
    process.stdout.write("\n");
  }
  if (driver) await driver.close();
  fs.mkdirSync(RESULTS, {
    recursive: true
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19) + (args.opts.tag ? `-${args.opts.tag}` : "");
  const detailCols = ["model", "provider", "model_name", "qid", "difficulty", "category", "answer_match", "row_diff", "exact_match", "entity_match", "entity_complete", "entity_recall", "entity_jaccard", "gold_rows", "gen_rows", "gen_error", "exec_error", "blocked_write", "gen_latency_ms", "gen_tokens", "gen_usd", "gold_exec_ms", "gen_exec_ms", "question", "gold_cypher", "generated_cypher"];
  const detailFile = path.join(RESULTS, `results-${stamp}.csv`);
  fs.writeFileSync(detailFile, toCsv(rows, detailCols));
  const summary = summarise(rows, models, gold);
  const sumCols = Object.keys(summary[0] || {
    model: ""
  });
  const sumFile = path.join(RESULTS, `summary-${stamp}.csv`);
  fs.writeFileSync(sumFile, toCsv(summary, sumCols));
  fs.writeFileSync(path.join(RESULTS, `run-${stamp}.json`), JSON.stringify({
    at: new Date().toISOString(),
    promptProfile: promptName,
    round: roundName,
    systemPrompt,
    dryRun,
    goldCount: gold.length,
    models: models.map(m => m.id),
    schema,
    summary
  }, null, 2));
  printTable(summary);
  console.log(`\nper-query : ${path.relative(process.cwd(), detailFile)}`);
  console.log(`summary   : ${path.relative(process.cwd(), sumFile)}`);
  console.log("\nlegend:  = correct   x wrong   ! query errored   E generation failed   W blocked as a write");
}
main().catch(err => {
  console.error("\n" + (err && err.message ? err.message : err) + "\n");
  process.exit(1);
});
