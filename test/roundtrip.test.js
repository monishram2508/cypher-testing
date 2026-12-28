const test = require("node:test");
const assert = require("node:assert/strict");
const { leaks, latest, grid } = require("../roundtrip");

const schema = { labels: ["Player", "DraftPick"], relationshipTypes: ["playsFor", "WROTE", "USES_LANGUAGE"], propertyKeys: ["name", "start_year"] };

test("copied schema names are caught, ordinary words are not", () => {
  assert.deepEqual(leaks("Which players have a start_year and a playsFor link?", schema), ["playsFor", "start_year"]);
  assert.deepEqual(leaks("Which Player wrote a book, and what is their name?", schema), []);
  assert.deepEqual(leaks("Follow WROTE from each DraftPick", schema), ["DraftPick", "WROTE"]);
});

test("a retried call replaces the failed one, and failed calls count as not done", () => {
  const row = (extra) => ({ step: "rewrite", describer: "a", rewriter: "b", qid: "h01", ...extra });
  assert.equal(latest([row({ gen_error: "HTTP 429" })]).size, 0);
  const kept = latest([row({ gen_error: "HTTP 429" }), row({ gen_error: "", answer_match: true })]);
  assert.deepEqual([...kept.values()].map((r) => r.answer_match), [true]);
});

test("the grid counts matches out of every question, so a missing answer is wrong", () => {
  const rows = [
    { step: "rewrite", describer: "a", rewriter: "b", qid: "h01", answer_match: true, exact_match: false },
    { step: "rewrite", describer: "a", rewriter: "b", qid: "h02", answer_match: false, exact_match: false },
    { step: "rewrite", describer: "human", rewriter: "b", qid: "h01", answer_match: true, exact_match: true }
  ];
  assert.deepEqual(grid(rows, { describers: ["human", "a"], rewriters: ["b"], qidsOf: () => ["h01", "h02", "h03"] }), [
    { describer: "human", rewriter: "b", n: 3, correct: 1, exact: 1 },
    { describer: "a", rewriter: "b", n: 3, correct: 1, exact: 0 }
  ]);
});
