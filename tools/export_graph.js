const fs=require("fs");const R=require("path").join(__dirname,"..")+"/";
fs.readFileSync(R+".env","utf8").split("\n").forEach(l=>{const m=l.match(/^\s*([A-Z_0-9]+)\s*=\s*(.*)$/);if(m)process.env[m[1]]=m[2].trim().replace(/^["']|["']$/g,"")});
const {connect,runRead}=require(R+"lib/db");
(async()=>{const d=await connect({uri:process.env.ARCHIVE_NEO4J_URI,username:process.env.ARCHIVE_NEO4J_USERNAME,password:process.env.ARCHIVE_NEO4J_PASSWORD});
const n=await runRead(d,"MATCH (n) RETURN elementId(n) AS id, labels(n)[0] AS label, n.name AS name, n.title AS title, n.year AS year, n.keywords AS keywords, n.author AS author, n.genre AS genre, n.magazine AS magazine, n.type AS type");
const r=await runRead(d,"MATCH (a)-[r]->(b) RETURN elementId(a) AS a, type(r) AS t, elementId(b) AS b");
const gold={};for(const l of fs.readFileSync(R+"gold-hard.jsonl","utf8").trim().split("\n")){const g=JSON.parse(l);gold[g.id]=(await runRead(d,g.cypher)).records.map(x=>Object.values(x.toObject()))}
fs.writeFileSync(process.argv[2],JSON.stringify({n:n.records.map(x=>x.toObject()),r:r.records.map(x=>x.toObject()),gold}))})()
