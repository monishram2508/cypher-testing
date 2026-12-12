const isNode = v => v && typeof v === "object" && v.labels !== undefined && v.properties !== undefined;
const isRel = v => v && typeof v === "object" && v.type !== undefined && v.properties !== undefined && v.labels === undefined;
const round6 = n => Math.round(n * 1e6) / 1e6;
const normStr = s => String(s).replace(/\s+/g, " ").trim();
function canonValue(v) {
  if (v === null || v === undefined) return null;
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
  if (typeof v === "number") return Number.isFinite(v) ? round6(v) : String(v);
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
    if (Array.isArray(v)) return v.forEach(walk);
    if (isNode(v)) {
      const p = v.properties || {};
      const id = p.title ?? p.name;
      if (id !== undefined && id !== null) keys.add(normStr(id).toLowerCase());
      if (withAuthor && p.author !== undefined && p.author !== null) keys.add(normStr(p.author).toLowerCase());
      return;
    }
    if (isRel(v)) return;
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
const asObjects = records => (records || []).map(r => typeof r.toObject === "function" ? r.toObject() : r);
function cell(v) {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return JSON.stringify(v.map(cell).sort());
  if (typeof v === "object") return stable(canonValue(v));
  const text = normStr(v).toLowerCase();
  return /^-?\d+(\.\d+)?$/.test(text) ? String(Math.round(Number(text) * 1e4) / 1e4) : text;
}
function flatRow(obj) {
  return Object.fromEntries(Object.entries(obj).flatMap(([key, v]) => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return [[key, cell(v)]];
    return Object.entries(isNode(v) ? v.properties : v).map(([k, inner]) => [`${key}.${k}`, cell(inner)]);
  }));
}
const distinct = values => [...new Set(values)].sort().join("\u0000");
function answerMatches(goldRecords, genRecords) {
  const gold = asObjects(goldRecords).map(flatRow);
  const gen = asObjects(genRecords).map(flatRow);
  if (!gold.length || !gen.length) return gold.length === gen.length;
  const goldCols = Object.keys(gold[0]);
  const genCols = [...new Set(gen.flatMap(Object.keys))];
  const column = (rows, c) => distinct(rows.map(r => r[c] ?? "null"));
  const tuples = (rows, cols) => distinct(rows.map(r => JSON.stringify(cols.map(c => r[c] ?? "null"))));
  const options = goldCols.map(g => genCols.filter(c => column(gen, c) === column(gold, g)));
  const target = tuples(gold, goldCols);
  const search = picked => {
    if (picked.length === goldCols.length) return tuples(gen, picked) === target;
    return options[picked.length].some(c => !picked.includes(c) && search([...picked, c]));
  };
  return search([]);
}
const isNumber = text => /^-?\d+(\.\d+)?$/.test(text) || text === "null";
const overlap = (a, b) => jaccard(new Set(a), new Set(b));
function rowDiff(goldRecords, genRecords) {
  const gold = asObjects(goldRecords).map(flatRow);
  const gen = asObjects(genRecords).map(flatRow);
  if (!gen.length) return "no_rows";
  const values = (rows, c) => rows.map(r => r[c] ?? "null");
  const genCols = [...new Set(gen.flatMap(Object.keys))];
  const textCols = Object.keys(gold[0]).filter(c => values(gold, c).some(v => !isNumber(v)));
  if (!textCols.length) return "wrong_values";
  const picked = textCols.reduce((used, g) => {
    const free = genCols.filter(c => !used.includes(c));
    const best = free.sort((a, b) => overlap(values(gen, b), values(gold, g)) - overlap(values(gen, a), values(gold, g)))[0];
    return [...used, best];
  }, []);
  const keys = (rows, cols) => new Set(rows.map(r => JSON.stringify(cols.map(c => r[c] ?? "null"))));
  const want = keys(gold, textCols);
  const got = keys(gen, picked);
  const shared = [...want].filter(k => got.has(k)).length;
  if (!shared) return "wrong";
  if (shared === want.size) return shared === got.size ? "wrong_values" : "extra_rows";
  return shared === got.size ? "missing_rows" : "mixed_rows";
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
  const matches = answerMatches(goldRecords, genRecords);
  return {
    answer_match: matches,
    row_diff: matches ? "" : rowDiff(goldRecords, genRecords),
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
  answerMatches,
  rowDiff,
  canonResult,
  canonRow,
  canonValue,
  entityKeys,
  goldEntityKeys,
  jaccard,
  stable
};
