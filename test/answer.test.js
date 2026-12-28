const test = require("node:test");
const assert = require("node:assert/strict");
const { answerMatches, rowDiff } = require("../lib/score");
const { extractCypher } = require("../lib/providers");

const node = (properties) => ({ elementId: "1", labels: ["Author"], properties });
const gold = [{ name: "Chalam", works: 4 }, { name: "Dasarathi", works: 2 }];

test("column names, column order, row order, letter case and extra columns do not matter", () => {
  assert.equal(answerMatches(gold, [{ total: 2, author: "dasarathi", id: "x" }, { total: 4, author: "Chalam ", id: "y" }]), true);
  assert.equal(answerMatches(gold, [{ a: node({ name: "Chalam", bio: "b" }), n: 4 }, { a: node({ name: "Dasarathi" }), n: 2 }]), true);
  assert.equal(answerMatches([{ year: 1949 }], [{ y: "1949" }]), true);
});

test("wrong numbers, missing rows, extra rows and empty results all fail", () => {
  assert.equal(answerMatches(gold, [{ name: "Chalam", works: 4 }, { name: "Dasarathi", works: 3 }]), false);
  assert.equal(answerMatches(gold, [{ name: "Chalam", works: 2 }, { name: "Dasarathi", works: 4 }]), false);
  assert.equal(answerMatches(gold, gold.slice(0, 1)), false);
  assert.equal(answerMatches(gold, [...gold, { name: "Volga", works: 2 }]), false);
  assert.equal(answerMatches(gold, []), false);
  assert.equal(answerMatches([{ pct: 55.9 }], [{ pct: 55.88 }]), false);
});

test("two reference columns cannot both be read from one returned column", () => {
  assert.equal(answerMatches([{ works: 2, authors: 2 }], [{ works: 2 }]), false);
  assert.equal(answerMatches([{ works: 2, authors: 2 }], [{ works: 2, authors: 2 }]), true);
});

test("a wrong answer is described by how its rows differ", () => {
  assert.equal(rowDiff(gold, [{ name: "Chalam", works: 9 }, { name: "Dasarathi", works: 2 }]), "wrong_values");
  assert.equal(rowDiff(gold, [...gold, { name: "Volga", works: 2 }]), "extra_rows");
  assert.equal(rowDiff(gold, gold.slice(0, 1)), "missing_rows");
  assert.equal(rowDiff(gold, [gold[0], { name: "Volga", works: 2 }]), "mixed_rows");
  assert.equal(rowDiff(gold, [{ name: "Volga", works: 2 }]), "wrong");
  assert.equal(rowDiff([{ pct: 55.9 }], [{ pct: 12 }]), "wrong_values");
  assert.equal(rowDiff(gold, []), "no_rows");
});

test("the query is found after thinking text and prose", () => {
  assert.equal(extractCypher("<think>match with care</think>\nMATCH (n) RETURN n;"), "MATCH (n) RETURN n");
  assert.equal(extractCypher("I will start with authors.\nMATCH (n) RETURN n"), "MATCH (n) RETURN n");
  assert.equal(extractCypher("Sure:\n```cypher\nMATCH (n) RETURN n\n```\nDone"), "MATCH (n) RETURN n");
});

test("respelling changes only names that are the reference's own, written differently", () => {
  const { respell } = require("../tools/respell");
  const reference = "MATCH (:Division {name: 'Atlantic Division'})--(:Position {name: 'power forward'}) RETURN 1";
  assert.equal(respell('MATCH (:Division {name: "Atlantic"})--(:Position {name: "Power Forward"}) RETURN 1', reference), reference);
  const other = "MATCH (:Position {name: 'center'})--(:Division {name: 'Atlantic Division'}) RETURN 'x'";
  assert.equal(respell(other, reference), other);
});

test("the repair only adds WITH * between UNWIND and WHERE", () => {
  const { repairUnwind } = require("../repair");
  assert.equal(repairUnwind("UNWIND rows AS r\nWHERE r.n > 1\nRETURN r"), "UNWIND rows AS r\nWITH *\nWHERE r.n > 1\nRETURN r");
  const valid = "UNWIND rows AS r WITH r WHERE r.n > 1 RETURN r";
  assert.equal(repairUnwind(valid), valid);
});
