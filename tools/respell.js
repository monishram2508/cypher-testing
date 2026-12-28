#!/usr/bin/env node
// How many wrong NBA answers only guess how a name is stored ("Power Forward" for 'power forward')?
// Gives such names the reference spelling, runs the saved queries again and re-marks them. Calls no model.
const fs = require("fs");
const path = require("path");
const { runRead } = require("../lib/db");
const { answerMatches } = require("../lib/score");
const { ROOT, pickRound, loadEnv, openRound, mapPool } = require("../lib/setup");
const { parseCsv } = require("../analyze");

const STRING = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;
const plain = (s) => s.toLowerCase().replace(/^the /, "").replace(/ (division|conference|award)$/, "").replace(/[^a-z0-9]/g, "");

function respell(cypher, reference) {
  const stored = new Map([...reference.matchAll(STRING)].map((m) => [plain(m[1] ?? m[2]), m[0]]));
  return cypher.replace(STRING, (text, a, b) => {
    const right = stored.get(plain(a ?? b));
    return right && right.slice(1, -1) !== (a ?? b) ? right : text;
  });
}

async function main() {
  const version = process.argv[2] || "original";
  const round = pickRound(version);
  loadEnv(round);
  const { db } = await openRound(version);
  const dir = path.join(ROOT, round.results);
  const table = {};
  for (const file of fs.readdirSync(dir).filter((f) => /^results-.*\.csv$/.test(f))) {
    const rows = parseCsv(fs.readFileSync(path.join(dir, file), "utf8"));
    const correct = rows.filter((r) => r.answer_match === "true").length;
    const misspelt = rows.filter((r) => r.answer_match !== "true" && respell(r.generated_cypher, r.gold_cypher) !== r.generated_cypher);
    const fixed = (await mapPool(misspelt, 5, async (r) => {
      const [gold, gen] = [await runRead(db, r.gold_cypher), await runRead(db, respell(r.generated_cypher, r.gold_cypher))];
      return gold.ok && gen.ok && answerMatches(gold.records, gen.records);
    })).filter(Boolean).length;
    const pct = (n) => `${(100 * n / rows.length).toFixed(1)}%`;
    table[file.slice(28, -4)] = { "as run": pct(correct), wrong: rows.length - correct, misspelt: misspelt.length, "then correct": fixed, respelt: pct(correct + fixed) };
  }
  await db.close();
  console.table(table);
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });

module.exports = { respell };
