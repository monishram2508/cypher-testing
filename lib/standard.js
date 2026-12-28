// Column names and schema layout of huggingface.co/datasets/neo4j/text2cypher-2025v1
const COLUMNS = ["question", "schema", "cypher", "data_source", "instance_id", "database_reference_alias"];

function schemaText(schema) {
  const { labels, patterns, propertyTypes, relationshipProperties } = schema;
  if (!propertyTypes || !relationshipProperties) {
    throw new Error("The saved schema has no property types. Run any eval with the database connected to refresh schema-cache.json.");
  }
  const nodeLines = labels.flatMap((label) => [
    `- **${label}**`,
    ...Object.entries(propertyTypes[label] || {}).map(([key, type]) => `  - \`${key}\`: ${type}`)
  ]);
  const relLines = Object.entries(relationshipProperties).flatMap(([type, props]) => [
    `- **${type}**`,
    ...Object.entries(props).map(([key, valueType]) => `  - \`${key}: ${valueType}\``)
  ]);
  const patternLines = patterns.map(([start, type, end]) => `(:${start})-[:${type}]->(:${end})`);
  return ["Node properties:", ...nodeLines, "Relationship properties:", ...relLines, "The relationships:", ...patternLines].join("\n");
}

const toStandard = (gold, { schema, database, round }) => ({
  question: gold.question,
  schema,
  cypher: gold.cypher,
  data_source: `${database}_${round}`,
  instance_id: `${database}_${gold.id}`,
  database_reference_alias: database
});

module.exports = { COLUMNS, schemaText, toStandard };
