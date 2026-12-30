// For both CypherBench graphs, NBA and company. A round is a graph in one version: "combined", "company-middle-nodes".
// node tools/nba.js load <round>   start a local Neo4j holding that version
// node tools/nba.js check [round]  load each version, compare all answers with CypherBench's, save the questions to ask in nba/ or company/
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { connect, runRead, fetchSchema } = require("../lib/db");
const { score } = require("../lib/score");
const { ROOT, ROUNDS } = require("../lib/setup");
const { applyGraph, applyCypher } = require("../lib/schemas");

const DATA = path.join(ROOT, "data/cypherbench");
const ENV_FILE = path.join(ROOT, ".env.nba");
const CONTAINER = "cypher-nba";
const IMAGE = "neo4j:5.26-community";
const SERVER = "http://localhost:7474";
const START_TIMEOUT_MS = 90000;
const BATCH = 5000;
const PARALLEL = 8;
// notAsked: checked but never asked. The first line returns a list, which a model answering one row per item would fail.
// The others depend on missing data. Six company questions want the latest date or year, and Cypher sorts missing values
// first, so the published answer is any row without one.
// casts: JSON has no dates, and JavaScript writes 198.0 as 198
const GRAPHS = {
  nba: {
    id: "n",
    notAsked: new Set(["n026", "n029", "n058", "n069", "n070", "n103", "n188", "n191", "n246", "n267",
      "n017", "n097", "n152"]),
    casts: { Player: { date_of_birth: "date", date_of_death: "date", height_cm: "toFloat", mass_kg: "toFloat" } }
  },
  company: {
    id: "c",
    notAsked: new Set(["c007", "c073",
      "c003", "c129", "c246", "c035", "c130", "c188", "c191", "c224", "c259"]),
    casts: { Person: { date_of_birth: "date", date_of_death: "date" } }
  }
};

const readJson = (file) => {
  const full = path.join(DATA, file);
  if (!fs.existsSync(full)) throw new Error(`Missing ${full}. The README's "CypherBench graphs" section has the download command.`);
  return JSON.parse(fs.readFileSync(full, "utf8"));
};
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function write(auth, statement, parameters = {}) {
  const res = await fetch(`${SERVER}/db/neo4j/query/v2`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: auth },
    body: JSON.stringify({ statement, parameters })
  });
  const body = await res.json();
  if (body.errors?.length) throw new Error(`load failed: ${body.errors[0].message}`);
  return body.data.values;
}

// A new container each time: Neo4j keeps listing deleted property names, which would leak into the prompts.
async function startEmpty() {
  const password = crypto.randomBytes(12).toString("hex");
  const auth = `Basic ${Buffer.from(`neo4j:${password}`).toString("base64")}`;
  execFileSync("docker", ["rm", "-f", "-v", CONTAINER], { stdio: "ignore" });
  execFileSync("docker", [
    "run", "-d", "--name", CONTAINER, "--memory", "1500m", "--cpus", "4", "-p", "127.0.0.1:7474:7474", "-p", "127.0.0.1:7687:7687", "-e", "NEO4J_AUTH",
    "-e", "NEO4J_server_memory_heap_max__size=700m", "-e", "NEO4J_server_memory_pagecache_size=256m", IMAGE
  ], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, NEO4J_AUTH: `neo4j/${password}` } });
  fs.writeFileSync(ENV_FILE, `ARCHIVE_NEO4J_URI=${SERVER}\nARCHIVE_NEO4J_USERNAME=neo4j\nARCHIVE_NEO4J_PASSWORD=${password}\nARCHIVE_NEO4J_DATABASE=neo4j\n`, { mode: 0o600 });
  const deadline = Date.now() + START_TIMEOUT_MS;
  let last = "";
  while (Date.now() < deadline) {
    try {
      await write(auth, "RETURN 1");
      return { auth, password };
    } catch (err) {
      last = err.message;
      await sleep(500);
    }
  }
  throw new Error(`Neo4j did not start in ${START_TIMEOUT_MS / 1000}s (${last}). See: docker logs ${CONTAINER}`);
}

async function createNodes(auth, nodes, allCasts) {
  const ids = new Map();
  for (const label of new Set(nodes.map((n) => n.label))) {
    const casts = Object.entries(allCasts[label] || {}).map(([key, fn]) => ` SET n.${key} = ${fn}(row.props.${key})`).join("");
    for (const rows of chunks(nodes.filter((n) => n.label === label), BATCH)) {
      const made = await write(auth, `UNWIND $rows AS row CREATE (n:${label}) SET n = row.props${casts} RETURN row.id, elementId(n)`, { rows });
      made.forEach(([id, elementId]) => ids.set(id, elementId));
    }
  }
  return ids;
}

async function createRels(auth, rels, ids) {
  let linked = 0;
  for (const type of new Set(rels.map((r) => r.type))) {
    for (const part of chunks(rels.filter((r) => r.type === type), BATCH)) {
      const rows = part.map((r) => ({ a: ids.get(r.a), b: ids.get(r.b), props: r.props }));
      const [[n]] = await write(auth, `UNWIND $rows AS row MATCH (a) WHERE elementId(a) = row.a MATCH (b) WHERE elementId(b) = row.b CREATE (a)-[r:${type}]->(b) SET r = row.props RETURN count(r)`, { rows });
      linked += n;
    }
  }
  return linked;
}

async function load(name) {
  const { graph, version } = ROUNDS[name];
  const raw = readJson(`${graph}_simplekg.json`);
  const { nodes, rels } = applyGraph(version, {
    nodes: raw.entities.map((e) => ({ id: e.eid, label: e.label, props: { name: e.name, ...e.properties } })),
    rels: raw.relations.map((r) => ({ a: r.subj_id, type: r.label, b: r.obj_id, props: r.properties }))
  });
  const { auth, password } = await startEmpty();
  const ids = await createNodes(auth, nodes, GRAPHS[graph].casts);
  const linked = await createRels(auth, rels, ids);
  if (ids.size !== nodes.length || linked !== rels.length) {
    throw new Error(`loaded ${ids.size} of ${nodes.length} nodes and ${linked} of ${rels.length} relationships`);
  }
  console.log(`${name}: ${ids.size} nodes, ${linked} relationships`);
  return connect({ uri: SERVER, username: "neo4j", password, database: "neo4j" });
}

// The first three values of every text property, alphabetically, so that nobody picks them to suit the questions.
// One property at a time, because sorting all the company graph's names together needs more memory than Neo4j gets here.
async function sampleValues(db) {
  const rows = async (cypher) => {
    const r = await runRead(db, cypher);
    if (!r.ok) throw new Error(`sample query failed: ${r.error}`);
    return r.records;
  };
  const owner = `labels(n)[0] + coalesce(" with type " + n.type, "")`;
  const samples = {};
  for (const x of await rows(`MATCH (n) UNWIND keys(n) AS key WITH DISTINCT ${owner} AS owner, key WHERE key <> "type" RETURN owner, key ORDER BY owner, key`)) {
    const [name, key] = [x.get("owner"), x.get("key")];
    const values = await rows(`MATCH (n) WHERE n.${key} IS NOT NULL AND ${owner} = "${name}"
      UNWIND CASE WHEN n.${key} IS :: LIST<STRING> THEN n.${key} ELSE [n.${key}] END AS value
      WITH DISTINCT value WHERE value IS :: STRING RETURN value ORDER BY value LIMIT 3`);
    if (values.length) samples[`${name}, ${key}`] = values.map((v) => v.get("value"));
  }
  return samples;
}

async function saveVersion(name, db, questions) {
  const round = ROUNDS[name];
  const schema = { ...await fetchSchema(db), samples: await sampleValues(db) };
  fs.mkdirSync(path.join(ROOT, round.graph), { recursive: true });
  fs.writeFileSync(path.join(ROOT, round.schema), JSON.stringify(schema, null, 2) + "\n");
  fs.writeFileSync(path.join(ROOT, round.gold), questions.filter((q) => !GRAPHS[round.graph].notAsked.has(q.id)).map(({ published, ...q }) => JSON.stringify(q)).join("\n") + "\n");
  return schema;
}

async function check(name) {
  const { graph, version } = ROUNDS[name];
  const db = await load(name);
  const questions = readJson("test.json").filter((q) => q.graph === graph).map((q, i) => ({
    id: `${GRAPHS[graph].id}${String(i + 1).padStart(3, "0")}`,
    category: q.from_template.match_category,
    question: q.nl_question,
    cypher: applyCypher(version, q.gold_cypher),
    qid: q.qid,
    published: JSON.parse(q.answer_json)
  }));
  const wrong = [];
  for (const part of chunks(questions, PARALLEL)) {
    const answers = await Promise.all(part.map((q) => runRead(db, q.cypher)));
    part.forEach((q, i) => {
      const same = answers[i].ok && score(q.published.map((row) => ({ ...row })), answers[i].records).exact_match;
      if (!same) wrong.push({ asked: !GRAPHS[graph].notAsked.has(q.id), line: `  ${q.id} ${q.question}\n     ${answers[i].error || `${answers[i].records.length} rows, published ${q.published.length}`}` });
    });
  }
  const { labels, relationshipTypes, patterns } = await saveVersion(name, db, questions);
  console.log(`  ${labels.length} labels, ${relationshipTypes.length} relationship types, ${patterns.length} patterns`);
  console.log(`  ${questions.length - wrong.length} of ${questions.length} match CypherBench's published answers`);
  wrong.forEach(({ asked, line }) => console.log(`${line}${asked ? "" : " (not asked)"}`));
  return wrong.filter((w) => w.asked).length;
}

async function main() {
  const [command, name] = process.argv.slice(2);
  const names = Object.keys(ROUNDS).filter((n) => ROUNDS[n].graph);
  if (!["load", "check"].includes(command) || (command === "load" && !name) || (name && !names.includes(name))) {
    throw new Error(`Usage: node tools/nba.js load <round> | check [round]\nRounds: ${names.join(", ")}`);
  }
  if (command === "load") {
    await load(name);
    console.log(`running at ${SERVER}, login in .env.nba. Stop it with: docker rm -f -v ${CONTAINER}`);
    return;
  }
  let wrong = 0;
  for (const n of name ? [name] : names) wrong += await check(n);
  process.exitCode = wrong ? 1 : 0;
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
