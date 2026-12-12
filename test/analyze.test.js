const test = require("node:test");
const assert = require("node:assert/strict");
const { classify, unknownSchema, directedTriples, misplacedProperties, buildSchema, parseCsv } = require("../analyze");

const schema = {
  labels: new Set(["Author", "Work", "Magazine"]),
  rels: new Set(["WROTE", "PUBLISHED_IN"]),
  props: new Set(["name", "title", "year"])
};
const expected = new Set(["Author|WROTE|Work", "Work|PUBLISHED_IN|Magazine"]);
const row = (generated, extra = {}) => ({ gen_error: "", exec_error: "", generated_cypher: generated, gold_cypher: "MATCH (a:Author)-[:WROTE]->(w:Work) RETURN w.title", gen_rows: "3", gold_rows: "3", entity_recall: "0", ...extra });

test("made-up labels, relationships and properties are caught, strings are ignored", () => {
  assert.deepEqual(unknownSchema('MATCH (a:Writer)-[:AUTHORED]->(w:Work {titel: "x:y"}) WHERE w.title = "a.b:c" RETURN w.yr, toLower(a.name)', schema),
    ["label :Writer", "relationship :AUTHORED", "property .yr", "property .titel"]);
  assert.deepEqual(unknownSchema("MATCH (a:Author) WITH collect({n: a.name}) AS list UNWIND list AS item RETURN item.n", schema), []);
  assert.deepEqual(unknownSchema("MATCH (a:Author)-[r:WROTE|PUBLISHED_IN*1..2]->(w) RETURN count(w), date.truncate('year', date())", schema), []);
});

test("direction follows arrows and variables bound earlier", () => {
  assert.deepEqual(directedTriples("MATCH (w:Work)<-[:WROTE]-(a:Author) RETURN w"), [["Author", "WROTE", "Work"]]);
  assert.deepEqual(directedTriples("MATCH (a:Author), (w:Work) MATCH (w)-[:WROTE]->(a) RETURN a"), [["Work", "WROTE", "Author"]]);
  assert.deepEqual(directedTriples("MATCH (a:Author)-[:WROTE]-(w:Work) RETURN a"), []);
});

test("each wrong answer gets the first kind that fits", () => {
  assert.equal(classify(row("", { gen_error: "HTTP 429" }), schema, expected).kind, "no_query");
  assert.equal(classify(row("MATCH (a RETURN a", { exec_error: "Invalid input" }), schema, expected).kind, "exec_error");
  assert.equal(classify(row("MATCH (a:Writer) RETURN a"), schema, expected).kind, "hallucinated_schema");
  assert.equal(classify(row("MATCH (w:Work)-[:WROTE]->(a:Author) RETURN w.title"), schema, expected).kind, "wrong_direction");
  assert.equal(classify(row("MATCH (w:Work) RETURN w.title", { gold_cypher: "MATCH (w:Work) RETURN count(w)" }), schema, expected).kind, "missed_aggregation");
  assert.equal(classify(row("MATCH (w:Work) RETURN w.title", { gen_rows: "0" }), schema, expected).kind, "empty_result");
  assert.equal(classify(row("MATCH (w:Work) RETURN w.title", { entity_recall: "0.5" }), schema, expected).kind, "partial");
  assert.equal(classify(row("MATCH (w:Work) RETURN w.title"), schema, expected).kind, "wrong");
});

test("with the real schema, wrong endpoints and misplaced properties are told apart", () => {
  const real = buildSchema({
    labels: ["Author", "Work", "Language"], relationshipTypes: ["WROTE", "USES_LANGUAGE"], propertyKeys: ["name", "title", "language"],
    patterns: [["Author", "WROTE", "Work"], ["Author", "USES_LANGUAGE", "Language"]],
    labelProperties: { Author: ["name"], Work: ["title", "language"], Language: ["name"] }
  });
  const known = new Set(["Author|WROTE|Work", "Author|USES_LANGUAGE|Language"]);
  const endpoint = classify(row("MATCH (a:Author)-[:WROTE]->(w:Work)-[:USES_LANGUAGE]->(l:Language) RETURN a"), real, known);
  assert.equal(endpoint.kind, "wrong_endpoint");
  assert.match(endpoint.detail, /\(Work\)-\[:USES_LANGUAGE\]->\(Language\)/);
  assert.equal(classify(row("MATCH (a:Author)-[:USES_LANGUAGE]->(l:Language) WHERE l.language = 'Urdu' RETURN a"), real, known).kind, "wrong_property");
  assert.deepEqual(misplacedProperties("MATCH (w:Work) WHERE w.language = 'Urdu' RETURN w.title", real), []);
  assert.deepEqual(misplacedProperties("MATCH (a:Author)-[:USES_LANGUAGE]->(l:Language {language: 'Urdu'}) RETURN a.name", real), ["Language.language"]);
  assert.equal(classify(row("MATCH (l:Language)<-[:USES_LANGUAGE]-(a:Author) RETURN a"), real, known).kind, "wrong");
});

test("queries that fail to run are sorted by the kind of error", () => {
  const kind = (cypher, exec_error) => classify(row(cypher, { exec_error }), schema, expected).kind;
  assert.equal(kind("SELECT name FROM Author", "Invalid input 'SELECT'"), "sql_habit");
  assert.equal(kind("UNWIND list AS x WHERE x.n > 1 RETURN x", "Invalid input 'WHERE': expected 'ORDER BY'"), "misplaced_where");
  assert.equal(kind("MATCH (a:Author) WITH count(a) AS n RETURN a", "Variable `a` not defined"), "lost_variable");
  assert.equal(kind("MATCH (a:Author) WHERE exists(a.name) RETURN a", "The property existence syntax is no longer supported"), "outdated_syntax");
  assert.equal(kind("RETURN toInteger([1])", "Type mismatch: expected String"), "type_error");
});

test("CSV cells keep commas, quotes and newlines", () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","say ""hi""\nthere"\n'), [{ a: "x, y", b: 'say "hi"\nthere' }]);
});

test("only title, name and author columns count as things to find in the reference", () => {
  const { score } = require("../lib/score");
  const node = (props) => ({ labels: ["Work"], properties: props, identity: 1, elementId: "1" });
  const gold = [{ title: "Mohini", year: "1929" }, { title: "Zohra", year: "1930" }];
  const nodes = [{ w: node({ title: "Mohini", year: "1929" }) }, { w: node({ title: "Zohra", year: "1930" }) }];
  assert.equal(score(gold, nodes).entity_complete, true);
  assert.equal(score(gold, [{ w: node({ title: "Mohini" }) }]).entity_complete, false);
  assert.equal(score([{ title: "Mohini", author: "Sughra Humayun Mirza" }], nodes).entity_complete, false);
  assert.equal(score([{ title: "Mohini", author: "Sughra Humayun Mirza" }], [{ w: node({ title: "Mohini", author: "Sughra Humayun Mirza" }) }]).entity_complete, true);
  assert.equal(score([{ workA: "Mohini", workB: "Zohra" }], [{ a: "Mohini" }]).entity_complete, false);
  assert.equal(score([{ name: "Sughra Humayun Mirza" }], [{ w: node({ title: "Mohini", author: "Sughra Humayun Mirza" }) }]).entity_complete, false);
});
