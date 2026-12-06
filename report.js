const fs = require("fs");
const path = require("path");

const HERE = __dirname;
const ANALYSIS = path.join(HERE, "results", "analysis.json");
const OUT_DIR = path.join(HERE, "report");
const OUT = path.join(OUT_DIR, "index.html");
const EXAMPLE_ORDER = ["wrong_endpoint", "wrong_property", "hallucinated_schema", "wrong_direction", "exec_error", "missed_aggregation", "partial", "wrong", "empty_result", "no_query"];
const EXAMPLE_COUNT = 5;
const PROMPT_ORDER = ["production", "plain", "structured"];
const PROMPT_LABELS = { production: "App prompt", plain: "Neutral prompt", structured: "Structured prompt" };
const PROMPT_SHORT = { production: "app", plain: "neutral", structured: "structured" };
const PROMPT_NOTES = {
  production: "The archive app's own prompt: the schema, plus a rule to return whole nodes so results can be drawn as a graph.",
  plain: "A neutral prompt: the same schema lists, no app-specific rules.",
  structured: "The neutral prompt plus how the schema fits together: which labels each relationship connects, in which direction, and which properties each label has."
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
const short = (model) => model.replace(/^groq\//, "");
const rank = (p) => (PROMPT_ORDER.includes(p) ? PROMPT_ORDER.indexOf(p) : PROMPT_ORDER.length);
const prompts = (a) => [...new Set(a.summary.map((s) => s.prompt))].sort((x, y) => rank(x) - rank(y));

function pickExamples(failures) {
  const picked = [];
  const seen = new Set();
  for (const kind of EXAMPLE_ORDER) {
    const pool = failures.filter((f) => f.kind === kind && !seen.has(f.qid));
    const f = pool.find((x) => x.prompt === "plain") || pool[0];
    if (!f) continue;
    picked.push(f);
    seen.add(f.qid);
    if (picked.length === EXAMPLE_COUNT) break;
  }
  return picked;
}

function summaryTable(a) {
  const ps = prompts(a);
  const models = [...new Set(a.summary.map((s) => s.model))];
  const cell = (m, p) => a.summary.find((s) => s.model === m && s.prompt === p);
  const head = ps.map((p) => `<th scope="col">${esc(PROMPT_LABELS[p] || p)}</th>`).join("");
  const body = models.map((m) => `<tr><th scope="row">${esc(short(m))}</th>${ps.map((p) => {
    const s = cell(m, p);
    return s ? `<td><span class="big">${s.correctPct}%</span><span class="sub">${s.correct} of ${s.n} correct, exact ${s.exactPct}%</span><span class="bar"><i style="width:${s.correctPct}%"></i></span></td>` : "<td>Not run</td>";
  }).join("")}</tr>`).join("");
  return `<table class="summary"><thead><tr><th scope="col">Model</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function difficultyTable(a) {
  const levels = ["easy", "medium", "hard"];
  const counts = levels.map((d) => a.perQuestion.filter((q) => q.difficulty === d).length);
  const head = levels.map((d, i) => `<th scope="col">${d} <span class="sub">${counts[i]} questions</span></th>`).join("");
  const body = a.summary.map((s) => `<tr><th scope="row">${esc(short(s.model))} <span class="sub">${esc(PROMPT_LABELS[s.prompt] || s.prompt)}</span></th>${levels.map((d) => `<td class="num">${s.byDifficulty[d].pct}%</td>`).join("")}</tr>`).join("");
  return `<table class="diff"><thead><tr><th scope="col">Model and prompt</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function structureEffect(a) {
  if (!prompts(a).includes("structured") || !prompts(a).includes("plain")) return "";
  const models = [...new Set(a.summary.map((s) => s.model))];
  const get = (m, p) => a.summary.find((s) => s.model === m && s.prompt === p);
  const rows = models.map((m) => {
    const before = get(m, "plain");
    const after = get(m, "structured");
    if (!before || !after) return "";
    const change = Math.round((after.correctPct - before.correctPct) * 10) / 10;
    return `<tr><th scope="row">${esc(short(m))}</th><td class="num">${before.correctPct}%</td><td class="num"><b>${after.correctPct}%</b></td><td class="num change">${change > 0 ? "+" : ""}${change} points</td></tr>`;
  }).join("");
  return `<section>
    <h2>What the structured prompt changes</h2>
    <p class="lead-small">The schema lists alone name every label, relationship and property but not which go together. Most wrong answers came from guessing that pairing. Telling the model fixes most of them, and the smallest model gains the most.</p>
    <div class="tablewrap"><table class="diff"><thead><tr><th scope="col">Model</th><th scope="col">Neutral prompt</th><th scope="col">Structured prompt</th><th scope="col">Change</th></tr></thead><tbody>${rows}</tbody></table></div>
  </section>`;
}

function failureBars(a) {
  const ps = prompts(a);
  const total = Object.values(a.failureCounts).reduce((x, y) => x + y, 0);
  const byPrompt = (k, p) => a.failureByModel.filter((r) => r.prompt === p).reduce((n, r) => n + (r[k] || 0), 0);
  const kinds = Object.keys(a.kinds).filter((k) => a.failureCounts[k] > 0).sort((x, y) => a.failureCounts[y] - a.failureCounts[x]);
  const max = Math.max(1, ...kinds.map((k) => a.failureCounts[k]));
  const rows = kinds.map((k) => `<tr><th scope="row">${esc(a.kinds[k])}<span class="track"><i style="width:${(a.failureCounts[k] / max) * 100}%"></i></span></th>${ps.map((p) => `<td class="num">${byPrompt(k, p) || "·"}</td>`).join("")}<td class="num"><b>${a.failureCounts[k]}</b></td></tr>`).join("");
  const head = ps.map((p) => `<th scope="col">${esc(PROMPT_LABELS[p] || p)}</th>`).join("");
  return `<p class="lead-small">${total} wrong answers across all models and prompts, each sorted by the first kind of mistake that fits.</p>
    <div class="tablewrap"><table class="kinds"><thead><tr><th scope="col">Kind of mistake</th>${head}<th scope="col">All</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function examples(a) {
  return pickExamples(a.failures).map((f) => `
    <article class="example">
      <header><span class="kind">${esc(a.kinds[f.kind])}</span><span class="meta">${esc(short(f.model))}, ${esc(PROMPT_LABELS[f.prompt] || f.prompt)}, ${esc(f.qid)} (${esc(f.difficulty)})</span></header>
      <p class="q">${esc(f.question)}</p>
      <div class="pair">
        <div><h4>Reference query</h4><pre><code>${esc(f.gold)}</code></pre></div>
        <div><h4>Model's query</h4><pre><code>${esc(f.generated || "(no query)")}</code></pre></div>
      </div>
      ${f.detail ? `<p class="detail">${esc(f.detail)}</p>` : ""}
    </article>`).join("");
}

function grid(a) {
  const keys = a.summary.map((s) => `${s.model}|${s.prompt}`);
  const head = a.summary.map((s) => `<th scope="col">${esc(short(s.model))}<span class="sub">${esc(PROMPT_SHORT[s.prompt] || s.prompt)}</span></th>`).join("");
  const body = a.perQuestion.map((q) => `<tr><th scope="row"><span class="qid">${esc(q.qid)}</span> ${esc(q.question)}</th>${keys.map((k) => {
    const v = q.results[k];
    if (v === null || v === undefined) return "<td class=\"na\">·</td>";
    return v ? "<td class=\"ok\" aria-label=\"correct\">✓</td>" : "<td class=\"no\" aria-label=\"wrong\">✗</td>";
  }).join("")}</tr>`).join("");
  return `<div class="scroll"><table class="grid"><thead><tr><th scope="col">Question</th>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

const STYLE = `
:root {
  --bg: #f6f7f9; --surface: #ffffff; --ink: #1b1f27; --ink-soft: #5a6270; --rule: #dde1e7;
  --accent: #2f5bd3; --accent-soft: #e3eafb; --ok: #1f7a4d; --ok-bg: #e2f3ea; --no: #b3261e; --no-bg: #fbe5e3; --code: #f0f2f5;
  --f-head: "Space Grotesk", "Inter", system-ui, sans-serif; --f-body: "Inter", system-ui, -apple-system, sans-serif; --f-code: "JetBrains Mono", ui-monospace, Menlo, monospace;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
  --bg: #12151b; --surface: #1a1e26; --ink: #e8ebf0; --ink-soft: #9aa3b2; --rule: #2b313c;
  --accent: #7c9cf2; --accent-soft: #232c45; --ok: #6fcf9b; --ok-bg: #173226; --no: #f08a82; --no-bg: #3a1d1b; --code: #20252e; color-scheme: dark; } }
:root[data-theme="dark"] {
  --bg: #12151b; --surface: #1a1e26; --ink: #e8ebf0; --ink-soft: #9aa3b2; --rule: #2b313c;
  --accent: #7c9cf2; --accent-soft: #232c45; --ok: #6fcf9b; --ok-bg: #173226; --no: #f08a82; --no-bg: #3a1d1b; --code: #20252e; color-scheme: dark; }
body { background: var(--bg); color: var(--ink); font-family: var(--f-body); font-size: 16px; line-height: 1.6; margin: 0; }
.page { max-width: 64rem; margin: 0 auto; padding-block: 2.5rem 4rem; padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); display: grid; gap: 2.5rem; }
h1, h2 { font-family: var(--f-head); line-height: 1.2; margin: 0; text-wrap: balance; }
h1 { font-size: clamp(1.9rem, 4.5vw, 2.6rem); font-weight: 600; }
h2 { font-size: 1.35rem; font-weight: 600; }
h4 { margin: 0 0 0.35rem; font-size: 0.8rem; font-weight: 600; color: var(--ink-soft); }
p { margin: 0; }
section, .intro { display: grid; gap: 1rem; min-width: 0; }
.lead { font-size: 1.12rem; max-width: 46rem; }
.lead-small, .note { color: var(--ink-soft); max-width: 46rem; }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 0.75rem; }
.facts div { background: var(--surface); border: 1px solid var(--rule); border-radius: 8px; padding: 0.85rem 1rem; }
.facts b { display: block; font-family: var(--f-head); font-size: 1.05rem; }
.facts span { color: var(--ink-soft); font-size: 0.9rem; }
.tablewrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; background: var(--surface); }
th, td { text-align: left; padding: 0.6rem 0.75rem; border-bottom: 1px solid var(--rule); vertical-align: top; }
thead th { font-size: 0.82rem; font-weight: 600; color: var(--ink-soft); }
.sub { display: block; font-size: 0.78rem; color: var(--ink-soft); font-weight: 400; }
.summary td { min-width: 10rem; }
.big { font-family: var(--f-head); font-size: 1.6rem; font-weight: 600; font-variant-numeric: tabular-nums; }
.bar { display: block; height: 6px; background: var(--accent-soft); border-radius: 3px; margin-top: 0.4rem; overflow: hidden; }
.bar i, .track i { display: block; height: 100%; background: var(--accent); border-radius: 3px; }
.num { font-variant-numeric: tabular-nums; }
.kinds th[scope="row"] { font-weight: 500; min-width: 16rem; }
.kinds .track { display: block; margin-top: 0.35rem; height: 6px; max-width: 20rem; }
.change { color: var(--ok); font-weight: 600; }
.bars { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.55rem; max-width: 48rem; }
.bars li { display: grid; grid-template-columns: minmax(10rem, 22rem) 1fr 2.5rem; gap: 0.75rem; align-items: center; }
.track { height: 10px; background: var(--accent-soft); border-radius: 5px; overflow: hidden; }
.bars .n { font-variant-numeric: tabular-nums; text-align: right; font-weight: 600; }
.examples { display: grid; gap: 1rem; }
.example { background: var(--surface); border: 1px solid var(--rule); border-radius: 8px; padding: 1rem 1.1rem; display: grid; gap: 0.7rem; min-width: 0; }
.example header { display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; align-items: baseline; }
.kind { font-weight: 600; color: var(--no); }
.meta { color: var(--ink-soft); font-size: 0.85rem; }
.q { font-weight: 500; }
.pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: 0.75rem; }
.pair > div { min-width: 0; }
pre { margin: 0; background: var(--code); border-radius: 6px; padding: 0.7rem 0.8rem; overflow-x: auto; font-family: var(--f-code); font-size: 0.8rem; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
.detail { color: var(--ink-soft); font-size: 0.9rem; }
.scroll { overflow-x: auto; border: 1px solid var(--rule); border-radius: 8px; }
.grid th[scope="row"] { font-weight: 400; min-width: 18rem; font-size: 0.9rem; }
.grid td { text-align: center; font-weight: 600; width: 4.5rem; }
.grid .ok { color: var(--ok); background: var(--ok-bg); }
.grid .no { color: var(--no); background: var(--no-bg); }
.qid { color: var(--ink-soft); font-variant-numeric: tabular-nums; margin-right: 0.35rem; }
ul.plain { margin: 0; padding-left: 1.2rem; display: grid; gap: 0.35rem; max-width: 46rem; }
@media (max-width: 560px) { .bars li { grid-template-columns: 1fr 2.5rem; } .bars .track { grid-column: 1 / -1; grid-row: 2; } }
`;

function page(a) {
  const models = [...new Set(a.summary.map((s) => short(s.model)))];
  const ps = prompts(a);
  const best = [...a.summary].sort((x, y) => y.correctPct - x.correctPct)[0];
  return `<title>Text-to-Cypher Results</title>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Space+Grotesk:wght@500;600&family=JetBrains+Mono:wght@400&display=swap">
<style>${STYLE}</style>
<div class="page">
  <header class="intro">
    <h1>How well do language models write Cypher?</h1>
    <p class="lead">${models.length} models were asked ${a.goldCount} plain-English questions about a literary archive stored in Neo4j. Each answer was run against the database and counted correct only if it found every result the hand-checked reference query found.</p>
    <p class="note">Best result: ${esc(short(best.model))} with the ${esc((PROMPT_LABELS[best.prompt] || best.prompt).toLowerCase())}, ${best.correctPct}% correct. Runs ${a.runs.map(esc).join(", ")}.</p>
  </header>

  <section>
    <h2>Setup</h2>
    <div class="facts">
      <div><b>${a.goldCount} questions</b><span>Written and checked by hand, from simple lookups to multi-step and counting questions.</span></div>
      <div><b>One real graph</b><span>A literary archive of authors, works, languages, magazines and genres: 273 nodes.</span></div>
      <div><b>${models.length} models via Groq</b><span>${models.map(esc).join(", ")}, at temperature 0.</span></div>
      <div><b>${ps.length} prompts</b><span>${ps.map((p) => esc(PROMPT_LABELS[p] || p)).join(", ")}. All list the schema's labels, relationships and properties.</span></div>
    </div>
    <ul class="plain note">${ps.map((p) => `<li><b>${esc(PROMPT_LABELS[p] || p)}:</b> ${esc(PROMPT_NOTES[p] || "")}</li>`).join("")}</ul>
  </section>

  <section>
    <h2>Accuracy</h2>
    <div class="tablewrap">${summaryTable(a)}</div>
    <p class="note">Correct means the query found every result the reference found. Exact also needs the same columns and no extra rows. The app prompt rules that out by design, because it asks for whole nodes.</p>
  </section>

  ${structureEffect(a)}

  <section>
    <h2>By difficulty</h2>
    <div class="tablewrap">${difficultyTable(a)}</div>
  </section>

  <section>
    <h2>Why answers were wrong</h2>
    ${failureBars(a)}
  </section>

  <section>
    <h2>Examples</h2>
    <div class="examples">${examples(a)}</div>
  </section>

  <section>
    <h2>Every question</h2>
    ${grid(a)}
  </section>

  <section>
    <h2>Limits of this first round</h2>
    <ul class="plain note">
      <li>${a.goldCount} questions is a small set, written by the same team that built the database.</li>
      <li>One database. A public benchmark, Neo4j's text2cypher-2025v1, comes next so the results are not tied to our data.</li>
      <li>One run per model. Answers at temperature 0 can still vary slightly between runs.</li>
      <li>Mistake kinds are assigned by rules over the query text; the examples above were checked by hand.</li>
    </ul>
  </section>
</div>
`;
}

function main() {
  if (!fs.existsSync(ANALYSIS)) throw new Error("Run `npm run analyze` first.");
  const a = JSON.parse(fs.readFileSync(ANALYSIS, "utf8"));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT, page(a));
  console.log(`written: ${path.relative(HERE, OUT)}`);
}

if (require.main === module) main();

module.exports = { pickExamples };
