const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { ROUNDS, loadGold, loadJson, checkVersion } = require("../lib/setup");
const { buildPrompt, buildDescribePrompt } = require("../lib/prompts");
const { VERSIONS } = require("../lib/schemas");

const ROOT = path.join(__dirname, "..");
const nba = (version) => [loadJson(ROUNDS[version].schema), ROUNDS[version]];

test("the archive prompts are still exactly the ones used in round 2", () => {
  const dir = path.join(ROOT, "results/hard");
  const runs = fs.readdirSync(dir).filter((f) => /^run-/.test(f)).map((f) => loadJson(`results/hard/${f}`));
  assert.ok(runs.length >= 36);
  runs.forEach((r) => assert.equal(buildPrompt(r.promptProfile, r.schema, ROUNDS.hard), r.systemPrompt));
});

test("the NBA prompts are still exactly the ones used in the saved runs", () => {
  for (const version of ["original", "combined", "merged-labels", "vague-links", "middle-nodes"]) {
    const { results } = ROUNDS[version];
    const runs = fs.readdirSync(path.join(ROOT, results)).filter((f) => /^run-/.test(f)).map((f) => loadJson(`${results}/${f}`));
    assert.ok(runs.length >= 3);
    runs.forEach((r) => assert.equal(buildPrompt(r.promptProfile, r.schema, ROUNDS[version]), r.systemPrompt));
  }
});

test("the samples prompt shows how names are written and needs saved values", () => {
  assert.match(buildPrompt("samples", ...nba("original")), /Position, name: "center", /);
  assert.match(buildPrompt("samples", ...nba("merged-labels")), /Entity with type Position, name: "center", /);
  assert.throws(() => buildPrompt("samples", loadJson(ROUNDS.hard.schema), ROUNDS.hard), /sample values/);
});

test("the no-schema prompt gives no name of the schema away, and is the same for every NBA version", () => {
  const prompts = Object.keys(VERSIONS).map((version) => {
    const [schema, round] = nba(version);
    const prompt = buildPrompt("no-schema", schema, round);
    for (const word of [...schema.labels, ...schema.relationshipTypes, ...schema.propertyKeys]) {
      assert.doesNotMatch(prompt, new RegExp(`\\b${word}\\b`), word);
    }
    return prompt;
  });
  assert.equal(new Set(prompts).size, 1);
});

test("the NBA prompts carry nothing about the archive", () => {
  for (const version of Object.keys(VERSIONS)) {
    for (const name of ["plain", "structured", "samples"]) {
      assert.doesNotMatch(buildPrompt(name, ...nba(version)), /keyword|Work\b|magazine|genre/i);
    }
  }
  assert.throws(() => buildPrompt("production", ...nba("original")), /archive/);
});

test("the structured prompt says where the years are, on a link or on a middle node", () => {
  assert.match(buildPrompt("structured", ...nba("original")), /playsFor: end_year, sport_number, start_year/);
  assert.match(buildPrompt("structured", ...nba("middle-nodes")), /Stint: end_year, sport_number, start_year/);
  assert.doesNotMatch(buildPrompt("structured", ...nba("middle-nodes")), /relationship type actually has/);
});

test("both prompts list the type values once labels are merged, and only then", () => {
  for (const name of ["plain", "structured"]) {
    assert.match(buildPrompt(name, ...nba("merged-labels")), /"type".*Venue, Division, Position, Award, Conference/);
    assert.doesNotMatch(buildPrompt(name, ...nba("original")), /"type"/);
  }
});

test("every NBA version asks the same 257 questions", () => {
  const ids = Object.keys(VERSIONS).map((v) => loadGold(ROUNDS[v].gold).map((q) => `${q.id} ${q.question}`));
  assert.equal(ids[0].length, 257);
  ids.forEach((list) => assert.deepEqual(list, ids[0]));
});

test("both company versions ask the same 336 questions, and none wants a latest value that can be missing", () => {
  const [original, middle] = ["company-original", "company-middle-nodes"].map((r) => loadGold(ROUNDS[r].gold));
  assert.equal(original.length, 336);
  assert.deepEqual(middle.map((q) => `${q.id} ${q.question}`), original.map((q) => `${q.id} ${q.question}`));
  original.forEach((q) => assert.doesNotMatch(q.cypher, /DESC\s+LIMIT/i, q.id));
});

test("the company prompts use the NBA wording and name nothing from the NBA graph or the archive", () => {
  for (const name of ["company-original", "company-middle-nodes"]) {
    for (const prompt of ["plain", "structured", "samples"]) {
      const text = buildPrompt(prompt, loadJson(ROUNDS[name].schema), ROUNDS[name]);
      assert.doesNotMatch(text, /Player|Team|playsFor|keyword|magazine/i);
      assert.match(text, /current when it has a start_year and no end_year/);
    }
  }
  assert.match(buildPrompt("structured", loadJson(ROUNDS["company-middle-nodes"].schema), ROUNDS["company-middle-nodes"]), /CeoTerm: end_year, start_year/);
});

test("a database holding another version is refused", () => {
  const [combined] = nba("combined");
  assert.doesNotThrow(() => checkVersion("combined", combined));
  assert.throws(() => checkVersion("original", combined), /tools\/nba\.js load original/);
});

test("the describing prompt shows the layout and asks for nothing but the question", () => {
  const prompt = buildDescribePrompt(...nba("original"));
  assert.match(prompt, /\(:Player\)-\[:playsFor\]->\(:Team\)/);
  assert.match(prompt, /ONLY the question/);
  assert.match(prompt, /current when it has a start_year and no end_year/);
  assert.doesNotMatch(buildDescribePrompt(loadJson(ROUNDS.hard.schema), ROUNDS.hard), /start_year/);
});
