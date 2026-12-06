const neo4j = require("neo4j-driver");
const isNode = v => v && typeof v === "object" && v.labels !== undefined && v.properties !== undefined;
const isRel = v => v && typeof v === "object" && v.type !== undefined && v.properties !== undefined && v.start !== undefined;
const isPath = v => v && typeof v === "object" && Array.isArray(v.segments);
const round6 = n => Math.round(n * 1e6) / 1e6;
const normStr = s => String(s).replace(/\s+/g, " ").trim();
function canonValue(v) {
  if (v === null || v === undefined) return null;
  if (neo4j.isInt(v)) return v.toNumber();
  if (neo4j.isDate?.(v) || neo4j.isDateTime?.(v) || neo4j.isLocalDateTime?.(v) || neo4j.isTime?.(v) || neo4j.isLocalTime?.(v) || neo4j.isDuration?.(v)) {
    return String(v);
  }
  if (Array.isArray(v)) {
    return v.map(canonValue).map(stable).sort().map(s => JSON.parse(s));
  }
  if (isNode(v)) return {
    _n: canonProps(v.properties)
  };
  if (isRel(v)) return {
    _r: String(v.type),
    p: canonProps(v.properties)
  };
  if (isPath(v)) return {
    _p: v.segments.map(s => canonValue(s.relationship))
  };
  if (typeof v === "number") return Number.isFinite(v) ? round6(v) : String(v);
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string") return normStr(v);
  if (typeof v === "object") return canonProps(v);
  return v;
}
function canonProps(p) {
  const out = {};
  Object.keys(p || {}).sort().forEach(k => {
    out[k] = canonValue(p[k]);
  });
  return out;
}
function stable(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
}
function canonRow(record) {
  const obj = typeof record.toObject === "function" ? record.toObject() : record;
  return Object.values(obj).map(canonValue).map(stable).sort();
}
function canonResult(records) {
  return (records || []).map(r => stable(canonRow(r))).sort();
}
function multisetEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function entityKeys(records, { withAuthor = false } = {}) {
  const keys = new Set();
  const walk = v => {
    if (v === null || v === undefined) return;
    if (neo4j.isInt(v)) return;
    if (Array.isArray(v)) return v.forEach(walk);
    if (isNode(v)) {
      const p = v.properties || {};
      const id = p.title ?? p.name;
      if (id !== undefined && id !== null) keys.add(normStr(id).toLowerCase());
      if (withAuthor && p.author !== undefined && p.author !== null) keys.add(normStr(p.author).toLowerCase());
      return;
    }
    if (isRel(v) || isPath(v)) return;
    if (typeof v === "string") {
      const s = normStr(v);
      if (s) keys.add(s.toLowerCase());
      return;
    }
    if (typeof v === "object") Object.values(v).forEach(walk);
  };
  (records || []).forEach(r => {
    const obj = typeof r.toObject === "function" ? r.toObject() : r;
    Object.values(obj).forEach(walk);
  });
  return keys;
}
function jaccard(a, b) {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  a.forEach(x => {
    if (b.has(x)) inter++;
  });
  const union = a.size + b.size - inter;
  return union === 0 ? 1 : inter / union;
}
const ID_COLUMNS = new Set(["title", "name", "author"]);
function goldEntityKeys(records) {
  const rows = (records || []).map(r => typeof r.toObject === "function" ? r.toObject() : r);
  const idCols = rows.length ? Object.keys(rows[0]).filter(k => ID_COLUMNS.has(k.toLowerCase())) : [];
  if (!idCols.length) return entityKeys(rows);
  return entityKeys(rows.map(r => Object.fromEntries(idCols.map(k => [k, r[k]]))));
}
function score(goldRecords, genRecords) {
  const g = canonResult(goldRecords);
  const c = canonResult(genRecords);
  const gk = goldEntityKeys(goldRecords);
  const goldRows = (goldRecords || []).map((r) => (typeof r.toObject === "function" ? r.toObject() : r));
  const withAuthor = goldRows.length > 0 && Object.keys(goldRows[0]).some((k) => k.toLowerCase() === "author");
  const ck = entityKeys(genRecords, { withAuthor });
  const j = jaccard(gk, ck);
  let found = 0;
  gk.forEach(k => {
    if (ck.has(k)) found++;
  });
  const recall = gk.size === 0 ? ck.size === 0 ? 1 : 0 : found / gk.size;
  return {
    exact_match: multisetEqual(g, c),
    entity_match: gk.size === ck.size && j === 1,
    entity_recall: round6(recall),
    entity_complete: recall === 1,
    entity_jaccard: round6(j),
    gold_rows: g.length,
    gen_rows: c.length
  };
}
module.exports = {
  score,
  canonResult,
  canonRow,
  canonValue,
  entityKeys,
  goldEntityKeys,
  jaccard,
  stable
};
