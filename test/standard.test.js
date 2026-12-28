const test = require("node:test");
const assert = require("node:assert/strict");
const { COLUMNS, schemaText, toStandard } = require("../lib/standard");
const { connect, fetchSchema } = require("../lib/db");

const schema = {
  labels: ["Author", "Work", "Tag"],
  patterns: [["Author", "WROTE", "Work"]],
  labelProperties: { Author: ["name"], Work: ["keywords", "year"] },
  propertyTypes: { Author: { name: "STRING" }, Work: { keywords: "LIST", year: "STRING" } },
  relationshipProperties: { WROTE: { since: "INTEGER" } }
};

test("the schema text follows the layout of Neo4j's public dataset", () => {
  assert.equal(schemaText(schema), [
    "Node properties:",
    "- **Author**",
    "  - `name`: STRING",
    "- **Work**",
    "  - `keywords`: LIST",
    "  - `year`: STRING",
    "- **Tag**",
    "Relationship properties:",
    "- **WROTE**",
    "  - `since: INTEGER`",
    "The relationships:",
    "(:Author)-[:WROTE]->(:Work)"
  ].join("\n"));
});

test("a schema without property types is refused rather than exported half filled", () => {
  const { propertyTypes, ...untyped } = schema;
  assert.throws(() => schemaText(untyped), /property types/);
});

test("fetchSchema reads property types in the names the public dataset uses", async (t) => {
  const table = (fields, values) => ({ data: { fields, values } });
  const answers = [
    [/type\(r\) AS owner/, table(["owner", "key", "types"], [["WROTE", "since", ["INTEGER NOT NULL"]]])],
    [/AS owner/, table(["owner", "key", "types"], [
      ["Work", "keywords", ["LIST<STRING NOT NULL> NOT NULL", "LIST<NOTHING> NOT NULL"]],
      ["Work", "year", ["STRING NOT NULL", "INTEGER NOT NULL"]],
      ["Work", "added", ["ZONED DATETIME NOT NULL"]]
    ])],
    [/AS start/, table(["start", "type", "end"], [["Author", "WROTE", "Work"]])],
    [/AS keys/, table(["label", "keys"], [["Work", ["added", "keywords", "year"]]])],
    [/^CALL/, table(["name"], [["x"]])]
  ];
  t.mock.method(globalThis, "fetch", async (_url, { body }) => {
    const { statement } = JSON.parse(body);
    return { status: 200, json: async () => answers.find(([pattern]) => pattern.test(statement))[1] };
  });
  const fetched = await fetchSchema({ url: "http://fake", auth: "none" });
  assert.deepEqual(fetched.propertyTypes, { Work: { keywords: "LIST", year: "INTEGER | STRING", added: "ZONED_DATETIME" } });
  assert.deepEqual(fetched.relationshipProperties, { WROTE: { since: "INTEGER" } });
  assert.deepEqual(fetched.labelProperties, { Work: ["added", "keywords", "year"] });
});

test("connect keeps a local http address and its port, and uses https for Aura", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ status: 200, json: async () => ({ data: { fields: ["ok"], values: [[1]] } }) }));
  const login = { username: "neo4j", password: "test", database: "neo4j" };
  const local = await connect({ uri: "http://localhost:7474", ...login });
  const aura = await connect({ uri: "neo4j+s://abc.databases.neo4j.io", ...login });
  assert.equal(local.url, "http://localhost:7474/db/neo4j/query/v2");
  assert.equal(aura.url, "https://abc.databases.neo4j.io/db/neo4j/query/v2");
});

test("a question becomes one row with exactly the public dataset's columns", () => {
  const gold = { id: "h01", question: "Who?", cypher: "MATCH (a:Author) RETURN a.name", category: "network", notes: "x" };
  const row = toStandard(gold, { schema: "S", database: "archive", round: "hard" });
  assert.deepEqual(Object.keys(row), COLUMNS);
  assert.deepEqual(row, {
    question: "Who?",
    schema: "S",
    cypher: "MATCH (a:Author) RETURN a.name",
    data_source: "archive_hard",
    instance_id: "archive_h01",
    database_reference_alias: "archive"
  });
});
