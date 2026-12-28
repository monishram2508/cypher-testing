// node tools/nba.js load <version>   start a local Neo4j holding that version
// node tools/nba.js check [version]  load each version, compare all 270 answers with CypherBench's, save the 257 to ask in nba/
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { connect, runRead, fetchSchema } = require("../lib/db");
const { score } = require("../lib/score");
const { VERSIONS, applyGraph, applyCypher } = require("../lib/schemas");

const ROOT = path.join(__dirname, "..");
const DATA = path.join(ROOT, "data/cypherbench");
const OUT = path.join(ROOT, "nba");
const ENV_FILE = path.join(ROOT, ".env.nba");
const CONTAINER = "cypher-nba";
const IMAGE = "neo4j:5.26-community";
const SERVER = "http://localhost:7474";
const START_TIMEOUT_MS = 90000;
const BATCH = 5000;
const PARALLEL = 8;
// Checked but never asked. The first ten return a list, which a model answering one row per item would fail;
// the last three depend on missing data.
const NOT_ASKED = new Set(["n026", "n029", "n058", "n069", "n070", "n103", "n188", "n191", "n246", "n267", "n017", "n097", "n152"]);
// JSON has no dates, and JavaScript writes 198.0 as 198
const CASTS = { Player: { date_of_birth: "date", date_of_death: "date", height_cm: "toFloat", mass_kg: "toFloat" } };

const readJson = (file) => {
  const full = path.join(DATA, file);
  if (!fs.existsSync(full)) throw new Error(`Missing ${full}. The README's "NBA graph" section has the download command.`);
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

async function createNodes(auth, nodes) {
  const ids = new Map();
  for (const label of new Set(nodes.map((n) => n.label))) {
    const casts = Object.entries(CASTS[label] || {}).map(([key, fn]) => ` SET n.${key} = ${fn}(row.props.${key})`).join("");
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

async function load(version) {
  const raw = readJson("nba_simplekg.json");
  const { nodes, rels } = applyGraph(version, {
    nodes: raw.entities.map((e) => ({ id: e.eid, label: e.label, props: { name: e.name, ...e.properties } })),
    rels: raw.relations.map((r) => ({ a: r.subj_id, type: r.label, b: r.obj_id, props: r.properties }))
  });
  const { auth, password } = await startEmpty();
  const ids = await createNodes(auth, nodes);
  const linked = await createRels(auth, rels, ids);
  if (ids.size !== nodes.length || linked !== rels.length) {
    throw new Error(`loaded ${ids.size} of ${nodes.length} nodes and ${linked} of ${rels.length} relationships`);
  }
  console.log(`${version}: ${ids.size} nodes, ${linked} relationships`);
  return connect({ uri: SERVER, username: "neo4j", password, database: "neo4j" });
}

// The first three values of every text property, alphabetically, so that nobody picks them to suit the questions.
async function sampleValues(db) {
  const r = await runRead(db, `MATCH (n) UNWIND keys(n) AS key
    WITH labels(n)[0] + coalesce(" with type " + n.type, "") AS owner, key, CASE WHEN n[key] IS :: LIST<STRING> THEN n[key] ELSE [n[key]] END AS values
    UNWIND values AS value
    WITH DISTINCT owner, key, value WHERE key <> "type" AND value IS :: STRING ORDER BY owner, key, value
    RETURN owner, key, collect(value)[..3] AS values ORDER BY owner, key`);
  if (!r.ok) throw new Error(`sample query failed: ${r.error}`);
  return Object.fromEntries(r.records.map((x) => [`${x.get("owner")}, ${x.get("key")}`, x.get("values")]));
}

async function saveVersion(version, db, questions) {
  const schema = { ...await fetchSchema(db), samples: await sampleValues(db) };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${version}-schema.json`), JSON.stringify(schema, null, 2) + "\n");
  fs.writeFileSync(path.join(OUT, `${version}.jsonl`), questions.filter((q) => !NOT_ASKED.has(q.id)).map(({ published, ...q }) => JSON.stringify(q)).join("\n") + "\n");
  return schema;
}

async function check(version) {
  const db = await load(version);
  const questions = readJson("test.json").filter((q) => q.graph === "nba").map((q, i) => ({
    id: `n${String(i + 1).padStart(3, "0")}`,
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
      if (!same) wrong.push(`  ${q.id} ${q.question}\n     ${answers[i].error || `${answers[i].records.length} rows, published ${q.published.length}`}`);
    });
  }
  const { labels, relationshipTypes, patterns } = await saveVersion(version, db, questions);
  console.log(`  ${labels.length} labels, ${relationshipTypes.length} relationship types, ${patterns.length} patterns`);
  console.log(`  ${questions.length - wrong.length} of ${questions.length} match CypherBench's published answers`);
  wrong.forEach((line) => console.log(line));
  return wrong.length;
}

async function main() {
  const [command, version] = process.argv.slice(2);
  if (!["load", "check"].includes(command) || (command === "load" && !version) || (version && !VERSIONS[version])) {
    throw new Error(`Usage: node tools/nba.js load <version> | check [version]\nVersions: ${Object.keys(VERSIONS).join(", ")}`);
  }
  if (command === "load") {
    await load(version);
    console.log(`running at ${SERVER}, login in .env.nba. Stop it with: docker rm -f -v ${CONTAINER}`);
    return;
  }
  let wrong = 0;
  for (const v of version ? [version] : Object.keys(VERSIONS)) wrong += await check(v);
  process.exitCode = wrong ? 1 : 0;
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
