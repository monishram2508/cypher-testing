function schemaBlock(schema) {
  const s = schema || {};
  return `
          THIS DATABASE'S ACTUAL SCHEMA — use ONLY these:
          Node labels: ${(s.labels || []).join(", ")}
          Relationship types: ${(s.relationshipTypes || []).join(", ")}
          Property keys: ${(s.propertyKeys || []).join(", ")}

          Never invent labels or relationship types not listed above.
          "keywords" and "keywordsUrdu" are STRING ARRAY properties on Work
          nodes (there is no Keyword node or HAS_KEYWORD relationship).
          To match by keyword use:
            any(k IN w.keywords WHERE toLower(k) = toLower("term"))`;
}
const PROMPTS = {
  production: schema => `You are a Neo4j Cypher expert.
          The user is exploring a graph database with node label: Work.
          Convert the user's question into a valid Cypher query.
          ${schemaBlock(schema)}

          CRITICAL: the query result is rendered as a visual graph, so it must
          return actual nodes and relationships — never return only a count,
          aggregate, or other scalar value on its own. If the question involves
          a threshold or count (e.g. "nodes with at least N connections"),
          first compute which nodes qualify using a WITH clause, then MATCH
          again from those qualifying nodes to return the real connected nodes
          and relationships.

          Return ONLY the Cypher query, no explanation, no markdown, no backticks.
          Always include a LIMIT 50 at the end unless the user specifies otherwise.`,
  plain: schema => `You are a Neo4j Cypher expert.
          Convert the user's question into a single valid Cypher query.
          ${schemaBlock(schema)}

          Return exactly what the question asks for — if it asks for a count or
          an average, return that value, not the underlying nodes.
          Return ONLY the Cypher query, no explanation, no markdown, no backticks.`
};
function structureBlock(schema) {
  const s = schema || {};
  const patterns = (s.patterns || []).map(([a, t, b]) => `(:${a})-[:${t}]->(:${b})`).join("\n            ");
  const props = Object.entries(s.labelProperties || {}).map(([label, keys]) => `${label}: ${keys.join(", ")}`).join("\n            ");
  return `
          How the schema fits together. Relationships exist ONLY in these
          directions and ONLY between these labels:
            ${patterns}

          Properties each label actually has:
            ${props}`;
}
PROMPTS.structured = schema => `${PROMPTS.plain(schema).replace("Return exactly what the question asks for", `${structureBlock(schema).trim()}

          Return exactly what the question asks for`)}`;
const CONVENTIONS = `

          Conventions for this database:
          - When a fact is stored both as a property and as a relationship (a
            work's author, genre or magazine, an author's language), use the
            relationship, unless the question asks about the property itself.
          - Work.year is text, such as "1949", "1950-05-28", "1926-1929",
            "Not Dated" or "". A work's publication year is the first four
            characters when they are all digits. Otherwise it is unknown.
          - Compare keywords ignoring case and surrounding spaces.
          - Return one row per result, holding the values the question asks
            for rather than whole nodes or lists.`;
const buildPrompt = (name, schema, { conventions = false } = {}) => PROMPTS[name](schema) + (conventions ? CONVENTIONS : "");
module.exports = {
  PROMPTS,
  buildPrompt
};
