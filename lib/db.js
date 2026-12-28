const WRITE_CLAUSE = /\b(CREATE|MERGE|DELETE|DETACH\s+DELETE|SET|REMOVE|DROP|FOREACH|LOAD\s+CSV)\b/i;
const BANNED_PROC = /\b(apoc\.(?!coll\.|text\.|map\.|convert\.|agg\.|number\.|date\.|path\.)|dbms\.|db\.index\.|db\.create|db\.awaitIndex)/i;
const INFRA_RETRIES = 4;
const INFRA_RETRY_MS = 3000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isReadOnly(cypher) {
  const stripped = String(cypher)
    .replace(/\/\/[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
  if (WRITE_CLAUSE.test(stripped)) return { ok: false, reason: "contains a write clause" };
  if (BANNED_PROC.test(stripped)) return { ok: false, reason: "calls a restricted procedure" };
  return { ok: true };
}

async function connect({ uri, username, password, database }) {
  if (!uri || !username || !password) {
    throw new Error("Missing Neo4j credentials: set ARCHIVE_NEO4J_URI, ARCHIVE_NEO4J_USERNAME and ARCHIVE_NEO4J_PASSWORD in .env.");
  }
  const origin = uri.startsWith("http://") ? new URL(uri).origin : `https://${new URL(uri.replace(/^[\w+]+:/, "https:")).hostname}`;
  const db = {
    url: `${origin}/db/${encodeURIComponent(database || process.env.ARCHIVE_NEO4J_DATABASE || username)}/query/v2`,
    auth: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
    close: async () => {}
  };
  const check = await runRead(db, "RETURN 1 AS ok");
  if (!check.ok) throw new Error(`Neo4j refused the test query: ${check.error}`);
  return db;
}

const toRecords = ({ fields, values }) => values.map((row) => {
  const obj = Object.fromEntries(fields.map((f, i) => [f, row[i]]));
  return { toObject: () => obj, get: (k) => (typeof k === "number" ? row[k] : obj[k]) };
});

async function post(db, cypher, timeoutMs) {
  const res = await fetch(db.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: db.auth },
    body: JSON.stringify({ statement: cypher, accessMode: "Read" }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (res.status === 401 || res.status === 403) throw new Error("Neo4j rejected the credentials.");
  if (res.status === 429 || res.status >= 500) return { infra: `HTTP ${res.status}` };
  return { body: await res.json() };
}

async function runRead(db, cypher, timeoutMs = 20000) {
  const guard = isReadOnly(cypher);
  if (!guard.ok) return { ok: false, blocked: true, error: `refused: ${guard.reason}`, records: [], ms: 0 };
  const started = Date.now();
  const failed = (error) => ({ ok: false, blocked: false, error, records: [], ms: Date.now() - started });
  let infra = "";
  for (let attempt = 0; attempt <= INFRA_RETRIES; attempt += 1) {
    if (attempt) await sleep(INFRA_RETRY_MS * attempt);
    try {
      const r = await post(db, cypher, timeoutMs);
      if (r.infra) { infra = r.infra; continue; }
      const err = r.body.errors?.[0];
      if (err) return failed(String(err.message).split("\n")[0].slice(0, 300));
      return { ok: true, blocked: false, error: "", records: toRecords(r.body.data), ms: Date.now() - started };
    } catch (err) {
      if (err.name === "TimeoutError") return failed(`query exceeded ${timeoutMs}ms`);
      if (!(err instanceof TypeError)) throw err;
      infra = err.cause?.code || err.message;
    }
  }
  throw new Error(db.url.startsWith("http://")
    ? `Cannot reach the local Neo4j (${infra}). Start it with: node tools/nba.js load <version>`
    : `Cannot reach Neo4j over HTTPS (${infra}). If the Aura instance is paused, resume it at https://console.neo4j.io.`);
}

const simpleType = (t) => (t.startsWith("LIST") ? "LIST" : t.replace(" NOT NULL", "").replace(/ /g, "_"));

const typesByOwner = (records) => records.reduce((out, x) => ({
  ...out,
  [x.get("owner")]: { ...out[x.get("owner")], [x.get("key")]: [...new Set(x.get("types").map(simpleType))].sort().join(" | ") }
}), {});

async function fetchSchema(db) {
  const rows = async (cypher) => {
    const r = await runRead(db, cypher);
    if (!r.ok) throw new Error(`schema query failed: ${r.error}`);
    return r.records;
  };
  const first = async (proc) => (await rows(`CALL ${proc}`)).map((x) => x.get(0));
  const patterns = await rows("MATCH (a)-[r]->(b) RETURN DISTINCT labels(a)[0] AS start, type(r) AS type, labels(b)[0] AS end ORDER BY type, start, end");
  const props = await rows("MATCH (n) UNWIND labels(n) AS label UNWIND keys(n) AS key WITH label, key ORDER BY key RETURN label, collect(DISTINCT key) AS keys ORDER BY label");
  const nodeTypes = await rows("MATCH (n) UNWIND labels(n) AS owner UNWIND keys(n) AS key RETURN owner, key, collect(DISTINCT valueType(n[key])) AS types ORDER BY owner, key");
  const relTypes = await rows("MATCH ()-[r]->() UNWIND keys(r) AS key RETURN type(r) AS owner, key, collect(DISTINCT valueType(r[key])) AS types ORDER BY owner, key");
  return {
    labels: await first("db.labels()"),
    relationshipTypes: await first("db.relationshipTypes()"),
    propertyKeys: await first("db.propertyKeys()"),
    patterns: patterns.map((x) => [x.get("start"), x.get("type"), x.get("end")]),
    labelProperties: Object.fromEntries(props.map((x) => [x.get("label"), x.get("keys")])),
    propertyTypes: typesByOwner(nodeTypes),
    relationshipProperties: typesByOwner(relTypes)
  };
}

module.exports = { connect, runRead, fetchSchema, isReadOnly };
