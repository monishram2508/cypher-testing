const fs = require("fs");
const path = require("path");
const { connect, runRead } = require("./lib/db");
const { score } = require("./lib/score");
const { parseCsv } = require("./analyze");

const HERE = __dirname;
const RESULTS = path.join(HERE, "results/hard");
const BACKUP = path.join(RESULTS, "discarded", process.argv[2] || "scoring-previous");
const METRICS = ["answer_match", "row_diff", "exact_match", "entity_match", "entity_complete", "entity_recall", "entity_jaccard", "gold_rows", "gen_rows"];

function loadEnv() {
  const file = process.env.EVAL_ENV_FILE || path.join(HERE, ".env");
  if (!fs.existsSync(file)) return;
  fs.readFileSync(file, "utf8").split("\n").forEach((line) => {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  });
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, "\"\"")}"` : s;
};

async function main() {
  loadEnv();
  const driver = await connect({
    uri: process.env.ARCHIVE_NEO4J_URI,
    username: process.env.ARCHIVE_NEO4J_USERNAME,
    password: process.env.ARCHIVE_NEO4J_PASSWORD
  });
  const goldCache = new Map();
  const goldRun = async (cypher) => {
    if (!goldCache.has(cypher)) goldCache.set(cypher, await runRead(driver, cypher));
    return goldCache.get(cypher);
  };

  fs.mkdirSync(BACKUP, { recursive: true });
  const files = fs.readdirSync(RESULTS).filter((f) => /^results-.*\.csv$/.test(f));
  for (const file of files) {
    const full = path.join(RESULTS, file);
    const text = fs.readFileSync(full, "utf8");
    const head = text.slice(0, text.indexOf("\n")).split(",");
    const cols = [...head, ...METRICS.filter((k) => !head.includes(k))];
    const rows = parseCsv(text);
    let changed = 0;
    for (const row of rows) {
      if (row.gen_error || !row.generated_cypher) continue;
      const gold = await goldRun(row.gold_cypher);
      const gen = await runRead(driver, row.generated_cypher);
      if (!gold.ok) throw new Error(`${file} ${row.qid}: ${gold.error}`);
      const before = row.answer_match;
      row.blocked_write = gen.blocked;
      row.exec_error = gen.error;
      if (gen.ok) Object.assign(row, score(gold.records, gen.records));
      if (String(row.answer_match) !== before) changed += 1;
    }
    fs.copyFileSync(full, path.join(BACKUP, file));
    fs.writeFileSync(full, [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n");
    console.log(`${file}: ${rows.length} rows, ${changed} rescored`);
  }
  await driver.close();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
