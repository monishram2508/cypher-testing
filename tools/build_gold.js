const Y = (v) => `CASE WHEN ${v}.year =~ '\\\\d{4}.*' THEN toInteger(left(${v}.year, 4)) END`.replace(/\\\\\\\\/g, "\\\\");
const KW = (v) => `[k IN coalesce(${v}.keywords, []) | toLower(trim(k))]`;
const q = [];
const add = (category, question, cypher) => q.push({ id: `h${String(q.length + 1).padStart(2, "0")}`, difficulty: "hard", category, question, cypher: cypher.replace(/\s+/g, " ").trim() });

add("all-or-none", "Which authors with at least two works have a known publication year for every one of their works? Return the author name.",
 `MATCH (a:Author)-[:WROTE]->(w:Work) WITH a, count(w) AS n, count(${Y("w")}) AS dated WHERE n >= 2 AND dated = n RETURN a.name AS name`);
add("all-or-none", "Which magazines published at least one work in the 1990s but nothing before 1980? Return the magazine name.",
 `MATCH (w:Work)-[:PUBLISHED_IN]->(m:Magazine) WITH m, collect(${Y("w")}) AS ys WHERE any(y IN ys WHERE y >= 1990 AND y < 2000) AND none(y IN ys WHERE y < 1980) RETURN m.name AS name`);
add("all-or-none", "Which authors with at least one work have had every one of their works published in a magazine? Return the author name.",
 `MATCH (a:Author)-[:WROTE]->(w:Work) WITH a, count(w) AS n, sum(CASE WHEN EXISTS { (w)-[:PUBLISHED_IN]->(:Magazine) } THEN 1 ELSE 0 END) AS p WHERE n = p RETURN a.name AS name`);
add("all-or-none", "Which genres contain no work by any author who writes in Telugu? Include genres that have no works at all. Return the genre name.",
 `MATCH (g:Genre) WHERE NOT EXISTS { (g)<-[:HAS_GENRE]-(:Work)<-[:WROTE]-(:Author)-[:USES_LANGUAGE]->(:Language {name: "Telugu"}) } RETURN g.name AS name`);
add("all-or-none", "Which authors who write in Telugu have at least one work with a genre but have never been published in a magazine? Return the author name.",
 `MATCH (a:Author)-[:USES_LANGUAGE]->(:Language {name: "Telugu"}) WHERE EXISTS { (a)-[:WROTE]->(:Work)-[:HAS_GENRE]->(:Genre) } AND NOT EXISTS { (a)-[:WROTE]->(:Work)-[:PUBLISHED_IN]->(:Magazine) } RETURN a.name AS name`);

add("vs-average", "Which authors have written more than three times as many works as the average author? Average over all authors in the archive. Return the author name and the number of works.",
 `MATCH (a:Author) WITH a, COUNT { (a)-[:WROTE]->(:Work) } AS n WITH collect({name: a.name, n: n}) AS rows, avg(n) AS mean UNWIND rows AS r WITH r, mean WHERE r.n > 3 * mean RETURN r.name AS name, r.n AS works`);
add("vs-average", "Which magazines published more works than the average magazine did? Return the magazine name and the number of works.",
 `MATCH (m:Magazine) WITH m, COUNT { (:Work)-[:PUBLISHED_IN]->(m) } AS n WITH collect({name: m.name, n: n}) AS rows, avg(n) AS mean UNWIND rows AS r WITH r, mean WHERE r.n > mean RETURN r.name AS name, r.n AS works`);
add("vs-average", "What percentage of all works in the archive were written by an author who writes in Urdu? Return a number from 0 to 100, rounded to one decimal place.",
 `MATCH (w:Work) WITH count(w) AS total, sum(CASE WHEN EXISTS { (w)<-[:WROTE]-(:Author)-[:USES_LANGUAGE]->(:Language {name: "Urdu"}) } THEN 1 ELSE 0 END) AS urdu RETURN round(100.0 * urdu / total, 1) AS pct`);
add("vs-average", "What is the median number of works per magazine, counting all magazines?",
 `MATCH (m:Magazine) WITH COUNT { (:Work)-[:PUBLISHED_IN]->(m) } AS n RETURN percentileCont(n, 0.5) AS median`);
add("vs-average", "What share of the works published in magazines appeared in the three magazines with the most works? Return a percentage from 0 to 100, rounded to one decimal place.",
 `MATCH (m:Magazine) WITH COUNT { (:Work)-[:PUBLISHED_IN]->(m) } AS n ORDER BY n DESC WITH collect(n) AS ns RETURN round(100.0 * reduce(s = 0, x IN ns[0..3] | s + x) / reduce(s = 0, x IN ns | s + x), 1) AS pct`);

add("top-per-group", "For each magazine with at least three works, which author has the most works in it? If authors tie, return all of them. Return the magazine name, the author name and that author's number of works in the magazine.",
 `MATCH (m:Magazine) WHERE COUNT { (:Work)-[:PUBLISHED_IN]->(m) } >= 3 MATCH (a:Author)-[:WROTE]->(w:Work)-[:PUBLISHED_IN]->(m) WITH m, a, count(DISTINCT w) AS n WITH m, collect({name: a.name, n: n}) AS rows, max(n) AS best UNWIND rows AS r WITH m, r, best WHERE r.n = best RETURN m.name AS magazine, r.name AS author, r.n AS works`);
add("top-per-group", "For each genre, which work has the earliest known publication year? If works tie, return all of them. Leave out genres with no dated work. Return the genre name, the work title and the year.",
 `MATCH (w:Work)-[:HAS_GENRE]->(g:Genre) WITH g, w, ${Y("w")} AS y WHERE y IS NOT NULL WITH g, min(y) AS first, collect({t: w.title, y: y}) AS rows UNWIND rows AS r WITH g, first, r WHERE r.y = first RETURN g.name AS genre, r.t AS title, first AS year`);
add("top-per-group", "For each author published in at least two different magazines, in which magazine did they appear in the earliest year? If magazines tie on that year, return all of them. Return the author name, the magazine name and the year.",
 `MATCH (a:Author)-[:WROTE]->(w:Work)-[:PUBLISHED_IN]->(m:Magazine) WITH a, m, min(${Y("w")}) AS y WITH a, count(m) AS mags, min(y) AS first, collect({m: m.name, y: y}) AS rows WHERE mags >= 2 UNWIND rows AS r WITH a, first, r WHERE r.y = first RETURN a.name AS author, r.m AS magazine, first AS year`);
add("top-per-group", "Which decade has the most works with a known publication year? Return the first year of the decade (for example 1960) and the number of works.",
 `MATCH (w:Work) WITH ${Y("w")} AS y WHERE y IS NOT NULL WITH y / 10 * 10 AS decade, count(*) AS n ORDER BY n DESC LIMIT 1 RETURN decade, n AS works`);
add("top-per-group", "Among authors who have been published in a magazine, who has the second-highest total number of works in the archive? If authors tie for second, return all of them. Return the author name and the total.",
 `MATCH (a:Author) WHERE EXISTS { (a)-[:WROTE]->(:Work)-[:PUBLISHED_IN]->(:Magazine) } WITH a, COUNT { (a)-[:WROTE]->(:Work) } AS n WITH collect({name: a.name, n: n}) AS rows, collect(DISTINCT n) AS ns WITH rows, apoc.coll.sort(ns)[-2] AS second UNWIND rows AS r WITH r, second WHERE r.n = second RETURN r.name AS name, r.n AS works`);

add("several-counts", "For each author who has been published in at least one magazine, return the author name, their total number of works, the number of different magazines they appeared in, and the number of different genres across all their works.",
 `MATCH (a:Author)-[:WROTE]->(w:Work) OPTIONAL MATCH (w)-[:PUBLISHED_IN]->(m:Magazine) OPTIONAL MATCH (w)-[:HAS_GENRE]->(g:Genre) WITH a, count(DISTINCT w) AS works, count(DISTINCT m) AS mags, count(DISTINCT g) AS genres WHERE mags > 0 RETURN a.name AS name, works, mags, genres`);
add("several-counts", "For each language, return its name, the number of authors who write in it, the number of works by those authors, and the number of different magazines those works appeared in.",
 `MATCH (l:Language) OPTIONAL MATCH (l)<-[:USES_LANGUAGE]-(a:Author) OPTIONAL MATCH (a)-[:WROTE]->(w:Work) OPTIONAL MATCH (w)-[:PUBLISHED_IN]->(m:Magazine) RETURN l.name AS name, count(DISTINCT a) AS authors, count(DISTINCT w) AS works, count(DISTINCT m) AS mags`);
add("several-counts", "For each magazine, return its name, the number of works published in it, and how many of those works have no linked author.",
 `MATCH (w:Work)-[:PUBLISHED_IN]->(m:Magazine) RETURN m.name AS name, count(w) AS works, sum(CASE WHEN EXISTS { (:Author)-[:WROTE]->(w) } THEN 0 ELSE 1 END) AS orphans`);
add("several-counts", "Genres have a type, such as Fiction. For each type, return the type, the number of genres of that type (including genres with no works), and the number of works in those genres.",
 `MATCH (g:Genre) OPTIONAL MATCH (w:Work)-[:HAS_GENRE]->(g) RETURN g.type AS type, count(DISTINCT g) AS genres, count(DISTINCT w) AS works`);
add("several-counts", "For each author who writes in Urdu, return the author name, their number of works, and the number of different keywords across those works.",
 `MATCH (a:Author)-[:USES_LANGUAGE]->(:Language {name: "Urdu"}) MATCH (a)-[:WROTE]->(w:Work) UNWIND (CASE WHEN size(coalesce(w.keywords, [])) = 0 THEN [null] ELSE w.keywords END) AS k RETURN a.name AS name, count(DISTINCT w) AS works, count(DISTINCT toLower(trim(k))) AS keywords`);

add("network", "Which authors never appeared in the same magazine as Achanta Sarada Devi, but did appear in the same magazine as some other author who shared a magazine with Achanta Sarada Devi? Return the author name.",
 `MATCH (s:Author {name: "Achanta Sarada Devi"})-[:WROTE]->(:Work)-[:PUBLISHED_IN]->(:Magazine)<-[:PUBLISHED_IN]-(:Work)<-[:WROTE]-(b:Author) WHERE b <> s WITH s, collect(DISTINCT b) AS direct UNWIND direct AS b MATCH (b)-[:WROTE]->(:Work)-[:PUBLISHED_IN]->(:Magazine)<-[:PUBLISHED_IN]-(:Work)<-[:WROTE]-(c:Author) WHERE c <> s AND NOT c IN direct RETURN DISTINCT c.name AS name`);
add("network", "Using only authorship and magazine-publication links, how many relationships long is the shortest path between the authors Dvivedula Vishalakshi and Achanta Sarada Devi?",
 `MATCH p = shortestPath((a:Author {name: "Dvivedula Vishalakshi"})-[:WROTE|PUBLISHED_IN*]-(b:Author {name: "Achanta Sarada Devi"})) RETURN length(p) AS hops`);
add("network", "Which pairs of magazines have at least two authors in common? Return each pair once, with the alphabetically first magazine name first, and the number of shared authors.",
 `MATCH (m:Magazine)<-[:PUBLISHED_IN]-(:Work)<-[:WROTE]-(a:Author)-[:WROTE]->(:Work)-[:PUBLISHED_IN]->(n:Magazine) WHERE m.name < n.name WITH m, n, count(DISTINCT a) AS shared WHERE shared >= 2 RETURN m.name AS first, n.name AS second, shared`);
add("network", "Which pairs of different authors were published in the same magazine in the same year? Return each pair once per magazine and year, with the alphabetically first author name first, then the magazine name and the year.",
 `MATCH (a:Author)-[:WROTE]->(v:Work)-[:PUBLISHED_IN]->(m:Magazine)<-[:PUBLISHED_IN]-(w:Work)<-[:WROTE]-(b:Author) WHERE a.name < b.name WITH a, b, m, ${Y("v")} AS y, ${Y("w")} AS z WHERE y = z RETURN DISTINCT a.name AS first, b.name AS second, m.name AS magazine, y AS year`);
add("network", "Two authors are linked if they appeared in the same magazine. Starting from T.V Ratnavali and following such links any number of times, how many other authors can be reached?",
 `MATCH (s:Author {name: "T.V Ratnavali"})-[:WROTE|PUBLISHED_IN*1..24]-(b:Author) WHERE b <> s RETURN count(DISTINCT b) AS reachable`);

add("time", "Which three authors have the longest span between the earliest and latest known publication year of their works? Return the author name and the span in years.",
 `MATCH (a:Author)-[:WROTE]->(w:Work) WITH a, ${Y("w")} AS y WHERE y IS NOT NULL WITH a, max(y) - min(y) AS span ORDER BY span DESC LIMIT 3 RETURN a.name AS name, span`);
add("time", "How many works with a known publication year did authors who write in Telugu produce in each decade? Return the first year of the decade and the number of works, leaving out decades with none.",
 `MATCH (:Language {name: "Telugu"})<-[:USES_LANGUAGE]-(:Author)-[:WROTE]->(w:Work) WITH DISTINCT w, ${Y("w")} AS y WHERE y IS NOT NULL RETURN y / 10 * 10 AS decade, count(w) AS works`);
add("time", "In which years did works appear in at least two different magazines? Return the year and the number of different magazines.",
 `MATCH (w:Work)-[:PUBLISHED_IN]->(m:Magazine) WITH ${Y("w")} AS y, count(DISTINCT m) AS mags WHERE y IS NOT NULL AND mags >= 2 RETURN y AS year, mags`);
add("time", "For each magazine with at least two dated works, sort its works by publication year. What is the longest gap, in years, between one work and the next? Return the magazine name and the gap.",
 `MATCH (w:Work)-[:PUBLISHED_IN]->(m:Magazine) WITH m, ${Y("w")} AS y WHERE y IS NOT NULL WITH m, y ORDER BY y WITH m, collect(y) AS ys WHERE size(ys) >= 2 UNWIND range(0, size(ys) - 2) AS i RETURN m.name AS name, max(ys[i + 1] - ys[i]) AS gap`);
add("time", "Which authors have works in two consecutive calendar years? Return the author name and the earlier year of each such pair of years.",
 `MATCH (a:Author)-[:WROTE]->(w:Work) WITH a, collect(DISTINCT ${Y("w")}) AS ys UNWIND ys AS y WITH a, ys, y WHERE (y + 1) IN ys RETURN a.name AS name, y AS year`);

add("keywords", "Leaving out 'women', 'telugu' and 'women''s writing', which keyword is used by the largest number of different authors? If keywords tie, return all of them. Return the keyword and the number of authors.".replace("''", "'"),
 `MATCH (a:Author)-[:WROTE]->(w:Work) UNWIND w.keywords AS raw WITH toLower(trim(raw)) AS k, a WHERE NOT k IN ["women", "telugu", "women's writing"] WITH k, count(DISTINCT a) AS n WITH collect({k: k, n: n}) AS rows, max(n) AS best UNWIND rows AS r WITH r, best WHERE r.n = best RETURN r.k AS keyword, r.n AS authors`);
add("keywords", "Which keywords appear on works by all of the authors who write in Urdu? Return the keyword.",
 `MATCH (a:Author)-[:USES_LANGUAGE]->(:Language {name: "Urdu"}) WITH collect(a) AS urdu UNWIND urdu AS a MATCH (a)-[:WROTE]->(w:Work) UNWIND w.keywords AS raw WITH size(urdu) AS total, toLower(trim(raw)) AS k, count(DISTINCT a) AS n WHERE n = total RETURN k AS keyword`);
add("keywords", "Among pairs of works by two different authors, which pair shares the most keywords? If pairs tie, return all of them. Return both titles, with the alphabetically first title first, and the number of shared keywords.",
 `MATCH (a:Author)-[:WROTE]->(v:Work), (b:Author)-[:WROTE]->(w:Work) WHERE a <> b AND v.title < w.title AND size(v.keywords) > 0 AND size(w.keywords) > 0 WITH DISTINCT v, w WITH v, w, apoc.coll.toSet(${KW("v")}) AS kv, ${KW("w")} AS kw WITH v, w, size([k IN kv WHERE k IN kw]) AS n WITH collect({v: v.title, w: w.title, n: n}) AS rows, max(n) AS best UNWIND rows AS r WITH r, best WHERE r.n = best RETURN DISTINCT r.v AS first, r.w AS second, r.n AS shared`);
add("keywords", "Which works have the keyword 'hyderabad' but share no keyword other than 'hyderabad' with any work by a different author? Return the title.",
 `MATCH (a:Author)-[:WROTE]->(w:Work) WITH w, collect(a) AS authors, ${KW("w")} AS kw WHERE "hyderabad" IN kw AND NOT EXISTS { MATCH (b:Author)-[:WROTE]->(v:Work) WHERE NOT b IN authors AND any(k IN v.keywords WHERE toLower(trim(k)) <> "hyderabad" AND toLower(trim(k)) IN kw) } RETURN w.title AS title`);
add("keywords", "For each genre that has works, what is the average number of keywords per work? Works with no keywords count as zero. Round to one decimal place. Return the genre name and the average.",
 `MATCH (w:Work)-[:HAS_GENRE]->(g:Genre) RETURN g.name AS name, round(avg(size(coalesce(w.keywords, []))), 1) AS average`);

add("data-quality", "Which works name a magazine in their own magazine property but are not linked to any magazine? Return the title and the magazine named.",
 `MATCH (w:Work) WHERE trim(coalesce(w.magazine, "")) <> "" AND NOT EXISTS { (w)-[:PUBLISHED_IN]->(:Magazine) } RETURN w.title AS title, w.magazine AS magazine`);
add("data-quality", "Which works have a genre property that differs from the name of the genre they are linked to? Return the title, the property value and the linked genre name.",
 `MATCH (w:Work)-[:HAS_GENRE]->(g:Genre) WHERE w.genre IS NOT NULL AND w.genre <> g.name RETURN w.title AS title, w.genre AS property, g.name AS linked`);
add("data-quality", "Some works have no linked author even though their author property matches the name of an author in the archive, ignoring upper and lower case. Which works are they? Return the title and the name of the matching author.",
 `MATCH (w:Work) WHERE NOT EXISTS { (:Author)-[:WROTE]->(w) } MATCH (a:Author) WHERE toLower(trim(a.name)) = toLower(trim(w.author)) RETURN w.title AS title, a.name AS name`);
add("data-quality", "Which titles are used by more than one work? For each, return the title, the number of works with that title, and the number of different authors linked to those works.",
 `MATCH (w:Work) WITH w.title AS title, collect(w) AS ws WHERE size(ws) > 1 UNWIND ws AS w OPTIONAL MATCH (a:Author)-[:WROTE]->(w) RETURN title, count(DISTINCT w) AS works, count(DISTINCT a) AS authors`);
add("data-quality", "For each author who is not linked to any language, return the author name, their number of works, and how many of those works have a known publication year.",
 `MATCH (a:Author) WHERE NOT EXISTS { (a)-[:USES_LANGUAGE]->(:Language) } OPTIONAL MATCH (a)-[:WROTE]->(w:Work) RETURN a.name AS name, count(w) AS works, count(${Y("w")}) AS dated`);
require("fs").writeFileSync(process.argv[2] || require("path").join(__dirname, "..", "gold-hard.jsonl"), q.map((r) => JSON.stringify(r)).join("\n") + "\n");
