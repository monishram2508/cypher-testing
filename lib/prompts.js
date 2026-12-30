const KEYWORDS_NOTE = `
          "keywords" and "keywordsUrdu" are STRING ARRAY properties on Work
          nodes (there is no Keyword node or HAS_KEYWORD relationship).
          To match by keyword use:
            any(k IN w.keywords WHERE toLower(k) = toLower("term"))`;
const typeNote = values => `
          The "type" property of an Entity node is one of: ${values.join(", ")}`;
function schemaBlock(schema, { database, typeValues } = {}) {
  const s = schema || {};
  return `
          THIS DATABASE'S ACTUAL SCHEMA — use ONLY these:
          Node labels: ${(s.labels || []).join(", ")}
          Relationship types: ${(s.relationshipTypes || []).join(", ")}
          Property keys: ${(s.propertyKeys || []).join(", ")}

          Never invent labels or relationship types not listed above.${database === "archive" ? KEYWORDS_NOTE : ""}${typeValues ? typeNote(typeValues) : ""}`;
}
const PROMPTS = {
  production: (schema, round) => `You are a Neo4j Cypher expert.
          The user is exploring a graph database with node label: Work.
          Convert the user's question into a valid Cypher query.
          ${schemaBlock(schema, round)}

          CRITICAL: the query result is rendered as a visual graph, so it must
          return actual nodes and relationships — never return only a count,
          aggregate, or other scalar value on its own. If the question involves
          a threshold or count (e.g. "nodes with at least N connections"),
          first compute which nodes qualify using a WITH clause, then MATCH
          again from those qualifying nodes to return the real connected nodes
          and relationships.

          Return ONLY the Cypher query, no explanation, no markdown, no backticks.
          Always include a LIMIT 50 at the end unless the user specifies otherwise.`,
  plain: (schema, round) => `You are a Neo4j Cypher expert.
          Convert the user's question into a single valid Cypher query.
          ${schemaBlock(schema, round)}

          Return exactly what the question asks for — if it asks for a count or
          an average, return that value, not the underlying nodes.
          Return ONLY the Cypher query, no explanation, no markdown, no backticks.`
};
PROMPTS["no-schema"] = (schema, round) => PROMPTS.plain(schema, round).replace(schemaBlock(schema, round).trim(), `You are not given this database's schema. Use the node labels,
          relationship types and property keys it most likely has.`);
function structureBlock(schema) {
  const s = schema || {};
  const patterns = (s.patterns || []).map(([a, t, b]) => `(:${a})-[:${t}]->(:${b})`).join("\n            ");
  const list = byOwner => byOwner.map(([owner, keys]) => `${owner}: ${keys.join(", ")}`).join("\n            ");
  const props = list(Object.entries(s.labelProperties || {}));
  const relProps = list(Object.entries(s.relationshipProperties || {}).map(([type, types]) => [type, Object.keys(types)]));
  return `
          How the schema fits together. Relationships exist ONLY in these
          directions and ONLY between these labels:
            ${patterns}

          Properties each label actually has:
            ${props}${relProps ? `

          Properties each relationship type actually has:
            ${relProps}` : ""}`;
}
PROMPTS.structured = (schema, round) => `${PROMPTS.plain(schema, round).replace("Return exactly what the question asks for", `${structureBlock(schema).trim()}

          Return exactly what the question asks for`)}`;
PROMPTS.samples = (schema, round) => PROMPTS.structured(schema, round).replace("Return exactly what the question asks for", `How text values are written, with up to three examples each:
            ${Object.entries(schema.samples).map(([owner, values]) => `${owner}: ${values.map(v => JSON.stringify(v)).join(", ")}`).join("\n            ")}

          Return exactly what the question asks for`);
const CURRENT = `
          - Something is current when it has a start_year and no end_year.
            Without a start_year, its dates are unknown.`;
const ONE_ROW_EACH = `
          - Return one row per result, holding the values the question asks
            for rather than whole nodes or lists.`;
const CONVENTIONS = {
  cypherbench: `

          Conventions for this database:${CURRENT}${ONE_ROW_EACH}`,
  archive: `

          Conventions for this database:
          - When a fact is stored both as a property and as a relationship (a
            work's author, genre or magazine, an author's language), use the
            relationship, unless the question asks about the property itself.
          - Work.year is text, such as "1949", "1950-05-28", "1926-1929",
            "Not Dated" or "". A work's publication year is the first four
            characters when they are all digits. Otherwise it is unknown.
          - Compare keywords ignoring case and surrounding spaces.${ONE_ROW_EACH}`
};
function buildPrompt(name, schema, round) {
  if (name === "production" && round.database !== "archive") throw new Error("The production prompt is the archive app's own and only fits the archive rounds.");
  if (name === "samples" && !schema.samples) throw new Error("The samples prompt needs the sample values that tools/nba.js check saves, so it only fits the CypherBench rounds.");
  // The other conventions name properties such as start_year, which would give part of the schema away.
  const conventions = name === "no-schema" ? `

          Conventions for this database:${ONE_ROW_EACH}` : CONVENTIONS[round.database];
  return PROMPTS[name](schema, round) + (round.conventions ? conventions : "");
}
const buildDescribePrompt = (schema, round) => `You are a Neo4j Cypher expert.
          The user sends a Cypher query. Write the plain-English question that
          it answers.
          ${structureBlock(schema).trim()}${round.database === "cypherbench" ? `

          Conventions for this database:${CURRENT}` : ""}

          Someone who cannot see the query must be able to get exactly the same
          rows from your question alone. Include every condition, limit and
          rounding rule, and say which values to return.
          Use everyday words. Never write code, and never copy a relationship
          type or property name from the schema.
          Return ONLY the question, no explanation.`;
module.exports = {
  PROMPTS,
  buildPrompt,
  buildDescribePrompt
};
