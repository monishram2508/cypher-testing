// Cypher -> English -> Cypher. Every model describes each reference query as an English question, then every
// model turns every question back into Cypher, and the rows are compared with the reference query's rows.
// The "human" row starts from the original question instead, to show how well each model does without a round trip.
// Answers are saved as they arrive. Running the same command again only repeats the calls that failed.
const fs = require("fs");
const path = require("path");
const { runRead } = require("./lib/db");
const { ask, checkLogin } = require("./lib/providers");
const { score } = require("./lib/score");
const { buildPrompt, buildDescribePrompt } = require("./lib/prompts");
const { ROOT, pickRound, parseArgs, loadEnv, mapPool, loadJson, loadGold, pickModels, openRound } = require("./lib/setup");

const OUT = path.join(ROOT, "results/roundtrip");
const HUMAN = "human";

// Only names no one would write in ordinary English: start_year, playsFor, WROTE. "Player" and "name" are plain words.
const isCodeName = (word) => /_|[a-z][A-Z]|^[A-Z]+$/.test(word);
const leaks = (text, { labels, relationshipTypes, propertyKeys }) =>
  [...labels, ...relationshipTypes, ...propertyKeys].filter((word) => isCodeName(word) && new RegExp(`\\b${word}\\b`).test(text));

const keyOf = ({ step, describer, rewriter = "", qid }) => [step, describer, rewriter, qid].join("|");
const latest = (rows) => new Map(rows.filter((r) => !r.gen_error).map((r) => [keyOf(r), r]));
const readRows = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

const grid = (rows, { describers, rewriters, qidsOf }) => describers.flatMap((describer) => rewriters.map((rewriter) => {
  const qids = new Set(qidsOf(describer));
  const mine = rows.filter((r) => r.step === "rewrite" && r.describer === describer && r.rewriter === rewriter && qids.has(r.qid));
  return { describer, rewriter, n: qids.size, correct: mine.filter((r) => r.answer_match).length, exact: mine.filter((r) => r.exact_match).length };
}));

function printGrid(title, cells, rewriters) {
  const width = 24;
  console.log(`\n${title}\n${"described by".padEnd(width)}${rewriters.map((r) => r.padEnd(width)).join("")}`);
  for (const describer of new Set(cells.map((c) => c.describer))) {
    const mine = cells.filter((c) => c.describer === describer);
    console.log(describer.padEnd(width) + mine.map((c) => (c.n ? `${c.correct}/${c.n} ${((100 * c.correct) / c.n).toFixed(1)}%` : "-").padEnd(width)).join(""));
  }
}

async function describe(m, g, { defaults, prompt, schema }) {
  const gen = await ask(m, defaults, prompt, g.cypher);
  const question = gen.raw.replace(/^[\s\S]*<\/think>/i, "").trim();
  return {
    step: "describe", describer: m.id, qid: g.id, question, leaks: leaks(question, schema),
    gen_error: gen.error || (question ? "" : "empty answer"), usd: gen.usd ?? 0
  };
}

async function rewrite(m, item, { defaults, prompt, db, answers }) {
  const gen = await ask(m, defaults, prompt, item.question);
  const row = { step: "rewrite", describer: item.describer, rewriter: m.id, qid: item.qid, cypher: gen.cypher, gen_error: gen.error, usd: gen.usd ?? 0 };
  if (!gen.ok) return row;
  const out = await runRead(db, gen.cypher);
  const { answer_match, exact_match } = out.ok ? score(answers.get(item.qid), out.records) : { answer_match: false, exact_match: false };
  return { ...row, exec_error: out.error, answer_match, exact_match };
}

async function referenceAnswers(db, gold) {
  const answers = new Map();
  for (const g of gold) {
    const r = await runRead(db, g.cypher);
    if (!r.ok) throw new Error(`reference query ${g.id} failed: ${r.error}`);
    answers.set(g.id, r.records);
  }
  return answers;
}

function report({ done, gold, models, name, promptName, file, descriptionsBy }) {
  const rows = [...done.values()];
  const rewriters = models.map((m) => m.id);
  const describers = [HUMAN, ...rewriters];
  const ids = gold.map((g) => g.id);
  const leaking = Object.fromEntries(rewriters.map((id) => [id, descriptionsBy(id).filter((d) => d.leaks.length).map((d) => d.qid)]));
  const all = grid(rows, { describers, rewriters, qidsOf: () => ids });
  const clean = grid(rows, { describers, rewriters, qidsOf: (describer) => ids.filter((qid) => !leaking[describer]?.includes(qid)) });
  printGrid("Rows match the reference query (columns: who wrote the Cypher)", all, rewriters);
  if (Object.values(leaking).some((qids) => qids.length)) printGrid("Without the descriptions that copied names from the schema", clean, rewriters);

  const answered = rows.filter((r) => r.step === "rewrite" && describers.includes(r.describer) && rewriters.includes(r.rewriter) && ids.includes(r.qid)).length;
  const missing = ids.length * describers.length * rewriters.length - answered;
  if (missing) console.log(`\n${missing} answers are missing and counted as wrong. Run the same command again to retry them.`);
  const summary = path.join(OUT, `${name}-${promptName}-summary.json`);
  fs.writeFileSync(summary, JSON.stringify({ at: new Date().toISOString(), round: name, prompt: promptName, questions: ids.length, missing, leaking, all, clean }, null, 2));
  console.log(`\nanswers: ${path.relative(ROOT, file)}\nsummary: ${path.relative(ROOT, summary)}`);
}

async function main() {
  const { opts } = parseArgs(process.argv);
  const name = opts.round || "hard";
  const promptName = opts.prompt || "structured";
  const round = pickRound(name);
  loadEnv(round);
  const cfg = loadJson("models.json");
  const defaults = cfg.defaults || {};
  const models = pickModels(cfg, opts.models);
  const gold = loadGold(round.gold, opts.limit);
  models.forEach(checkLogin);
  const { db, schema } = await openRound(name);
  const answers = await referenceAnswers(db, gold);

  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `${name}-${promptName}.jsonl`);
  const saved = () => latest(readRows(file));
  // The login is checked before every call because Kaggle's lasts two hours. What is saved so far is kept.
  const runAll = (m, items, call) => mapPool(items, m.concurrency ?? defaults.concurrency ?? 1, async (item) => {
    checkLogin(m);
    fs.appendFileSync(file, `${JSON.stringify(await call(item))}\n`);
  });

  const before = saved();
  const describing = { defaults, schema, prompt: buildDescribePrompt(schema, round) };
  await Promise.all(models.map(async (m) => {
    const todo = gold.filter((g) => !before.has(keyOf({ step: "describe", describer: m.id, qid: g.id })));
    console.log(`${m.id}: ${todo.length} queries to describe`);
    await runAll(m, todo, (g) => describe(m, g, describing));
  }));

  const described = saved();
  const descriptionsBy = (id) => gold.map((g) => described.get(keyOf({ step: "describe", describer: id, qid: g.id }))).filter(Boolean);
  const questions = [...gold.map((g) => ({ describer: HUMAN, qid: g.id, question: g.question })), ...models.flatMap((m) => descriptionsBy(m.id))];
  const rewriting = { defaults, db, answers, prompt: buildPrompt(promptName, schema, round) };
  await Promise.all(models.map(async (m) => {
    const todo = questions.filter((q) => !described.has(keyOf({ step: "rewrite", describer: q.describer, rewriter: m.id, qid: q.qid })));
    console.log(`${m.id}: ${todo.length} questions to turn into Cypher`);
    await runAll(m, todo, (q) => rewrite(m, q, rewriting));
  }));
  report({ done: saved(), gold, models, name, promptName, file, descriptionsBy });
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });

module.exports = { leaks, latest, grid };
