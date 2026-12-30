const test = require("node:test");
const assert = require("node:assert/strict");
const { VERSIONS, applyGraph, applyCypher } = require("../lib/schemas");

const graph = {
  nodes: [
    { id: "p", label: "Player", props: { name: "Ann", schools_attended: ["A", "B"] } },
    { id: "t", label: "Team", props: { name: "Bulls", head_coach: "Cy" } },
    { id: "a", label: "Award", props: { name: "MVP" } }
  ],
  rels: [
    { a: "p", type: "playsFor", b: "t", props: { start_year: 1990 } },
    { a: "p", type: "playsPosition", b: "a", props: {} }
  ]
};

test("the original version changes nothing", () => {
  assert.deepEqual(applyGraph("original", graph), graph);
  assert.equal(applyCypher("original", "MATCH (n:Team) RETURN n.name"), "MATCH (n:Team) RETURN n.name");
});

test("a direct link becomes a node that keeps the link's properties, in both directions", () => {
  const { nodes, rels } = applyGraph("middle-nodes", graph);
  const stint = nodes.find((n) => n.label === "Stint");
  assert.deepEqual(stint.props, { start_year: 1990 });
  assert.deepEqual(rels.map((r) => [r.a, r.type, r.b]), [["p", "hasStint", stint.id], [stint.id, "withTeam", "t"], ["p", "playsPosition", "a"]]);
  assert.equal(
    applyCypher("middle-nodes", "MATCH (n:Team)<-[r0:playsFor]-(m0:Player)-[r1:playsPosition]->(m1:Position) WHERE r0.start_year <= 1983 RETURN n.name"),
    "MATCH (n:Team)<-[:withTeam]-(r0:Stint)<-[:hasStint]-(m0:Player)-[r1:playsPosition]->(m1:Position) WHERE r0.start_year <= 1983 RETURN n.name"
  );
  assert.equal(
    applyCypher("middle-nodes", "MATCH (n:Player)-[r0:playsFor]->(m0:Team) RETURN n.name"),
    "MATCH (n:Player)-[:hasStint]->(r0:Stint)-[:withTeam]->(m0:Team) RETURN n.name"
  );
});

test("the company graph's two links with years become nodes, and its other links stay", () => {
  assert.equal(
    applyCypher("middle-nodes", "MATCH (n:Person)<-[r0:hasCEO]-(m0:Company)-[r1:hasBoardMember]->(m1:Person {name: 'Ann'}) WHERE r0.end_year IS NULL RETURN n.name"),
    "MATCH (n:Person)<-[:servedBy]-(r0:CeoTerm)<-[:hasCeoTerm]-(m0:Company)-[:hasBoardSeat]->(r1:BoardSeat)-[:heldBy]->(m1:Person {name: 'Ann'}) WHERE r0.end_year IS NULL RETURN n.name"
  );
  const founded = "MATCH (n:Company)-[r0:foundedBy]->(m0:Person) RETURN n.name";
  assert.equal(applyCypher("middle-nodes", founded), founded);
});

test("a property becomes one shared node per distinct value", () => {
  const twoTeams = { ...graph, nodes: [...graph.nodes, { id: "t2", label: "Team", props: { name: "Nets", head_coach: "Cy" } }] };
  const { nodes, rels } = applyGraph("property-nodes", twoTeams);
  assert.equal(nodes.filter((n) => n.label === "Coach").length, 1);
  assert.equal(rels.filter((r) => r.type === "coachedBy").length, 2);
  assert.equal(rels.filter((r) => r.type === "attended").length, 2);
  assert.ok(nodes.every((n) => !("head_coach" in n.props) && !("schools_attended" in n.props)));
  assert.equal(
    applyCypher("property-nodes", "MATCH (n:Team) RETURN n.name, n.head_coach"),
    "MATCH (n:Team) RETURN n.name, head(COLLECT { MATCH (n)-[:coachedBy]->(x:Coach) RETURN x.name })"
  );
});

test("merged labels keep the old label as a type, with and without a name filter", () => {
  assert.deepEqual(applyGraph("merged-labels", graph).nodes[2], { id: "a", label: "Entity", props: { type: "Award", name: "MVP" } });
  assert.equal(
    applyCypher("merged-labels", "MATCH (n:Position)<-[r0:playsPosition]-(m0:Player)-[r1:receivesAward]->(m1:Award {name: 'MVP'}) RETURN n.name"),
    "MATCH (n:Entity {type: 'Position'})<-[r0:playsPosition]-(m0:Player)-[r1:receivesAward]->(m1:Entity {type: 'Award', name: 'MVP'}) RETURN n.name"
  );
});

test("vague links share one name, keep their properties and leave the other links alone", () => {
  const withYear = { ...graph, rels: [...graph.rels, { a: "p", type: "receivesAward", b: "a", props: { year: 1999 } }] };
  assert.deepEqual(applyGraph("vague-links", withYear).rels.map((r) => [r.type, r.props]), [["playsFor", { start_year: 1990 }], ["relatedTo", {}], ["relatedTo", { year: 1999 }]]);
  assert.equal(
    applyCypher("vague-links", "MATCH (n:Team)<-[r0:playsFor]-(m0:Player)-[r1:receivesAward]->(m1:Award {name: 'MVP'}) WHERE r1.year = 1999 RETURN n.name"),
    "MATCH (n:Team)<-[r0:playsFor]-(m0:Player)-[r1:relatedTo]->(m1:Entity {type: 'Award', name: 'MVP'}) WHERE r1.year = 1999 RETURN n.name"
  );
});

test("every version leaves its input untouched", () => {
  const before = structuredClone(graph);
  Object.keys(VERSIONS).forEach((v) => applyGraph(v, graph));
  assert.deepEqual(graph, before);
});
