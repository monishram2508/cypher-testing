const fs = require("fs");
const path = require("path");
const { connect, runRead } = require("./lib/db");
const { answerMatches } = require("./lib/score");
const { parseCsv } = require("./analyze");

const RESULTS = path.join(__dirname, "results", "hard");
const repairUnwind = (cypher) => cypher.replace(/(\bUNWIND\b(?:(?!\b(?:WITH|MATCH|RETURN|UNWIND|WHERE)\b)[\s\S])+?\bAS\s+`?\w+`?)(\s+)(WHERE\b)/gi, "$1$2WITH *$2$3");

async function main() {
  fs.readFileSync(path.join(__dirname, ".env"), "utf8").split("\n").forEach((line) => {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  });
  const db = await connect({ uri: process.env.ARCHIVE_NEO4J_URI, username: process.env.ARCHIVE_NEO4J_USERNAME, password: process.env.ARCHIVE_NEO4J_PASSWORD });
  const tally = {};
  for (const file of fs.readdirSync(RESULTS).filter((f) => /^results-.*\.csv$/.test(f))) {
    for (const row of parseCsv(fs.readFileSync(path.join(RESULTS, file), "utf8"))) {
      const t = tally[row.model] ||= { answers: 0, correct: 0, repaired: 0, nowCorrect: 0 };
      t.answers += 1;
      if (row.answer_match === "true") t.correct += 1;
      const fixed = repairUnwind(row.generated_cypher);
      if (!row.exec_error || fixed === row.generated_cypher) continue;
      t.repaired += 1;
      const [gold, gen] = [await runRead(db, row.gold_cypher), await runRead(db, fixed)];
      if (gen.ok && answerMatches(gold.records, gen.records)) t.nowCorrect += 1;
    }
  }
  fs.writeFileSync(path.join(RESULTS, "repair.json"), JSON.stringify(tally, null, 2));
  console.table(tally);
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });

module.exports = { repairUnwind };
