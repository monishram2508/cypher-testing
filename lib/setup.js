// What every runner needs: the rounds, their questions, the logins and a checked database connection.
const fs = require("fs");
const path = require("path");
const { isDeepStrictEqual } = require("util");
const { connect, fetchSchema } = require("./db");
const { VERSIONS, MERGED_LABELS } = require("./schemas");

const ROOT = path.join(__dirname, "..");
const NBA_LOGIN = path.join(ROOT, ".env.nba");
// The company graph only has the two versions that test extra steps.
const GRAPHS = { nba: Object.keys(VERSIONS), company: ["original", "middle-nodes"] };
const ROUNDS = {
  first: { gold: "gold.jsonl", results: "results", conventions: false, database: "archive", schema: "schema-cache.json" },
  hard: { gold: "gold-hard.jsonl", results: "results/hard", conventions: true, database: "archive", schema: "schema-cache.json" },
  ...Object.fromEntries(Object.entries(GRAPHS).flatMap(([graph, versions]) => versions.map((v) => [graph === "nba" ? v : `${graph}-${v}`, {
    graph, version: v, gold: `${graph}/${v}.jsonl`, results: `results/${graph}/${v}`, conventions: true, database: "cypherbench", schema: `${graph}/${v}-schema.json`,
    ...(["merged-labels", "vague-links"].includes(v) ? { typeValues: MERGED_LABELS } : {})
  }])))
};

function pickRound(name) {
  if (!Object.hasOwn(ROUNDS, name)) throw new Error(`Unknown round "${name}". Available: ${Object.keys(ROUNDS).join(", ")}`);
  return ROUNDS[name];
}

function parseArgs(argv) {
  const a = { flags: new Set(), opts: {} };
  for (let i = 2; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith("--")) continue;
    const key = t.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      a.opts[key] = next;
      i++;
    } else a.flags.add(key);
  }
  return a;
}

// The first file to set a name wins, so a CypherBench round gets the local login and never the archive's.
function loadEnv(round) {
  const files = [...(round?.database === "cypherbench" ? [NBA_LOGIN] : []), process.env.EVAL_ENV_FILE || path.join(ROOT, ".env"), path.join(ROOT, ".env.kaggle")].filter((f) => fs.existsSync(f));
  files.forEach((file) => fs.readFileSync(file, "utf8").split("\n").forEach((line) => {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }));
  return files.map((f) => path.basename(f)).join(", ");
}

async function mapPool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: size }, worker));
  return out;
}

const loadJson = (file) => JSON.parse(fs.readFileSync(path.resolve(ROOT, file), "utf8"));

function loadGold(name, limit) {
  const file = path.join(ROOT, name);
  if (!fs.existsSync(file)) throw new Error(`No gold set at ${file}`);
  const rows = fs.readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter(Boolean).map((l, i) => {
    try {
      return JSON.parse(l);
    } catch (e) {
      throw new Error(`${name} line ${i + 1} is not valid JSON: ${e.message}`);
    }
  });
  const seen = new Set();
  rows.forEach((r) => {
    if (!r.id) throw new Error("every gold row needs an id");
    if (seen.has(r.id)) throw new Error(`duplicate gold id: ${r.id}`);
    seen.add(r.id);
    if (!r.question || !r.cypher) throw new Error(`gold ${r.id} is missing question or cypher`);
  });
  return limit ? rows.slice(0, Number(limit)) : rows;
}

function pickModels(cfg, names) {
  if (!names) return (cfg.models || []).filter((m) => m.enabled !== false);
  const want = new Set(names.split(",").map((s) => s.trim()));
  const models = (cfg.models || []).filter((m) => want.has(m.id));
  const missing = [...want].filter((w) => !models.some((m) => m.id === w));
  if (missing.length) throw new Error(`Not in models.json: ${missing.join(", ")}`);
  return models;
}

// Reference queries for one version return wrong rows on another, never an error, so a mix-up has to be stopped here.
function checkVersion(version, schema) {
  if (isDeepStrictEqual(schema.patterns, loadJson(ROUNDS[version].schema).patterns)) return;
  throw new Error(`The connected database does not hold the "${version}" version. Run: node tools/nba.js load ${version}`);
}

async function openRound(name) {
  const round = pickRound(name);
  if (round.database === "cypherbench" && !fs.existsSync(NBA_LOGIN)) throw new Error(`The ${round.graph} graph is not loaded. Run: node tools/nba.js load ${name}`);
  const db = await connect({
    uri: process.env.ARCHIVE_NEO4J_URI,
    username: process.env.ARCHIVE_NEO4J_USERNAME,
    password: process.env.ARCHIVE_NEO4J_PASSWORD
  });
  const schema = await fetchSchema(db);
  if (round.database !== "cypherbench") return { db, schema };
  checkVersion(name, schema);
  return { db, schema: loadJson(round.schema) };
}

module.exports = { ROOT, ROUNDS, pickRound, parseArgs, loadEnv, mapPool, loadJson, loadGold, pickModels, checkVersion, openRound };
