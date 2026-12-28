// Each version changes one design choice of CypherBench's NBA graph and keeps every fact,
// so the published answers stay correct for all of them.
const MIDDLE_NODES = {
  playsFor: { from: "hasStint", label: "Stint", to: "withTeam" },
  draftedBy: { from: "hasDraftPick", label: "DraftPick", to: "madeBy" },
  receivesAward: { from: "hasAwardWin", label: "AwardWin", to: "ofAward" },
  hasHomeVenue: { from: "hasTenancy", label: "Tenancy", to: "atVenue" }
};
const PROPERTY_NODES = {
  head_coach: { type: "coachedBy", label: "Coach" },
  owners: { type: "ownedBy", label: "Owner", list: true },
  country_of_citizenship: { type: "citizenOf", label: "Country", list: true },
  schools_attended: { type: "attended", label: "School", list: true },
  place_of_birth: { type: "bornIn", label: "Place" }
};
const MERGED_LABELS = ["Venue", "Division", "Position", "Award", "Conference"];

const middleNodes = {
  graph: ({ nodes, rels }) => {
    const links = rels.map((rel, i) => ({ rel, id: `middle-${i}`, middle: MIDDLE_NODES[rel.type] }));
    return {
      nodes: [...nodes, ...links.filter((l) => l.middle).map(({ rel, id, middle }) => ({ id, label: middle.label, props: rel.props }))],
      rels: links.flatMap(({ rel, id, middle }) => (middle
        ? [{ a: rel.a, type: middle.from, b: id, props: {} }, { a: id, type: middle.to, b: rel.b, props: {} }]
        : [rel]))
    };
  },
  cypher: (query) => query
    .replace(/<-\[(\w+):(\w+)\]-/g, (all, name, type) => {
      const m = MIDDLE_NODES[type];
      return m ? `<-[:${m.to}]-(${name}:${m.label})<-[:${m.from}]-` : all;
    })
    .replace(/-\[(\w+):(\w+)\]->/g, (all, name, type) => {
      const m = MIDDLE_NODES[type];
      return m ? `-[:${m.from}]->(${name}:${m.label})-[:${m.to}]->` : all;
    })
};

const propertyNodes = {
  graph: ({ nodes, rels }) => {
    const links = nodes.flatMap((n) => Object.entries(n.props)
      .filter(([key]) => PROPERTY_NODES[key])
      .flatMap(([key, value]) => [value].flat().map((name) => ({ a: n.id, ...PROPERTY_NODES[key], name, b: `${PROPERTY_NODES[key].label}-${name}` }))));
    const added = new Map(links.map((l) => [l.b, { id: l.b, label: l.label, props: { name: l.name } }]));
    const kept = nodes.map((n) => ({ ...n, props: Object.fromEntries(Object.entries(n.props).filter(([key]) => !PROPERTY_NODES[key])) }));
    return { nodes: [...kept, ...added.values()], rels: [...rels, ...links.map(({ a, type, b }) => ({ a, type, b, props: {} }))] };
  },
  // nullIf keeps a missing list missing, as in the original, instead of turning it into an empty one
  cypher: (query) => query.replace(/\b(\w+)\.(\w+)\b/g, (all, name, key) => {
    const p = Object.hasOwn(PROPERTY_NODES, key) && PROPERTY_NODES[key];
    if (!p) return all;
    const values = `COLLECT { MATCH (${name})-[:${p.type}]->(x:${p.label}) RETURN x.name }`;
    return p.list ? `nullIf(${values}, [])` : `head(${values})`;
  })
};

const mergedLabels = {
  graph: ({ nodes, rels }) => ({
    nodes: nodes.map((n) => (MERGED_LABELS.includes(n.label) ? { ...n, label: "Entity", props: { type: n.label, ...n.props } } : n)),
    rels
  }),
  cypher: (query) => query.replace(
    new RegExp(`\\((\\w+):(${MERGED_LABELS.join("|")})(\\)| \\{)`, "g"),
    (all, name, label, end) => `(${name}:Entity {type: '${label}'${end === ")" ? "})" : ", "}`
  )
};

const VERSIONS = {
  original: [],
  "middle-nodes": [middleNodes],
  "property-nodes": [propertyNodes],
  "merged-labels": [mergedLabels],
  combined: [middleNodes, propertyNodes]
};
const applyGraph = (version, graph) => VERSIONS[version].reduce((g, change) => change.graph(g), graph);
const applyCypher = (version, query) => VERSIONS[version].reduce((q, change) => change.cypher(q), query);

module.exports = { VERSIONS, MERGED_LABELS, applyGraph, applyCypher };
