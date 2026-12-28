const fs = require("fs");
const path = require("path");

const { repairUnwind } = require("./repair");

const HERE = __dirname;
const ANALYSIS = path.join(HERE, "results", "hard", "analysis.json");
const MODELS = JSON.parse(fs.readFileSync(path.join(HERE, "models.json"), "utf8")).models;
const REPAIR = path.join(HERE, "results", "hard", "repair.json");
const OUT_DIR = path.join(HERE, "report");
const OUT = path.join(OUT_DIR, "index.html");
const EXAMPLE_ORDER = ["misplaced_where", "extra_rows", "wrong_values", "lost_variable", "wrong_endpoint", "missing_rows"];
const EXAMPLE_COUNT = 6;
const CATEGORY_LABELS = { "all-or-none": "All or none", "vs-average": "Averages and shares", "top-per-group": "Top of each group", "several-counts": "Several counts at once", network: "Chains of links", time: "Dates and gaps", keywords: "Keyword overlap", "data-quality": "Data mismatches" };
const PROMPT_ORDER = ["production", "plain", "structured"];
const PROMPT_LABELS = { production: "App prompt", plain: "Neutral prompt", structured: "Structured prompt" };
const PROMPT_SHORT = { production: "app", plain: "neutral", structured: "structured" };
const PROMPT_NOTES = {
  production: "The archive app's own prompt: the schema, plus a rule to return whole nodes so results can be drawn as a graph.",
  plain: "Lists the labels, relationships and properties in the database.",
  structured: "The same, plus which labels each relationship connects, in which direction, and which properties each label has."
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
const short = (model) => model.replace(/^groq\//, "");
const maker = (model) => MODELS.find((m) => m.id === model)?.maker || "";
const round = (n) => Math.round(n);
const meanPct = (a, model) => { const mine = a.summary.filter((s) => s.model === model); return mine.reduce((t, s) => t + s.correctPct, 0) / mine.length; };
const ranked = (a) => [...new Set(a.summary.map((s) => s.model))].sort((x, y) => meanPct(a, y) - meanPct(a, x));
const rank = (p) => (PROMPT_ORDER.includes(p) ? PROMPT_ORDER.indexOf(p) : PROMPT_ORDER.length);
const prompts = (a) => [...new Set(a.summary.map((s) => s.prompt))].sort((x, y) => rank(x) - rank(y));

function pickExamples(failures) {
  const picked = [];
  const seen = new Set();
  for (const kind of EXAMPLE_ORDER) {
    const pool = failures.filter((f) => f.kind === kind && !seen.has(f.qid) && (kind !== "misplaced_where" || repairUnwind(f.generated) !== f.generated));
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
  const head = ps.map((p) => `<th scope="col">${esc(PROMPT_LABELS[p] || p)}</th>`).join("");
  const body = ranked(a).map((m) => `<tr><th scope="row">${esc(short(m))}<span class="sub">${esc(maker(m))}</span></th>${ps.map((p) => {
    const s = a.summary.find((x) => x.model === m && x.prompt === p);
    if (!s) return "<td>Not run</td>";
    const range = s.runs > 1 ? `${s.runs} runs: ${s.runPcts.map(round).sort((x, y) => x - y).join(", ")}%` : `${s.correct} of ${s.n} correct, one run`;
    return `<td><span class="big">${round(s.correctPct)}%</span><span class="sub">${range}</span><span class="sub">${s.exactPct}% by exact match</span><span class="bar"><i style="width:${s.correctPct}%"></i></span></td>`;
  }).join("")}</tr>`).join("");
  return `<table class="summary"><thead><tr><th scope="col">Model</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function categoryTable(a) {
  const models = ranked(a);
  const cats = [...new Set(a.perQuestion.map((q) => q.category))];
  const share = (m, c) => {
    const mine = a.summary.filter((s) => s.model === m).map((s) => s.byCategory[c]);
    return (100 * mine.reduce((t, x) => t + x.correct, 0)) / mine.reduce((t, x) => t + x.n, 0);
  };
  const overall = (c) => models.reduce((t, m) => t + share(m, c), 0) / models.length;
  const rows = cats.sort((x, y) => overall(x) - overall(y)).map((c) => `<tr><th scope="row">${esc(CATEGORY_LABELS[c] || c)}</th>${models.map((m) => `<td class="heat" style="--v:${round(share(m, c))}%">${round(share(m, c))}</td>`).join("")}<td class="num"><b>${round(overall(c))}</b></td></tr>`).join("");
  return `<table class="diff cats"><thead><tr><th scope="col">Question type</th>${models.map((m) => `<th scope="col">${esc(short(m))}</th>`).join("")}<th scope="col">Average</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function topMistakes(a) {
  const rows = ranked(a).map((m) => {
    const mine = a.failures.filter((f) => f.model === m);
    const counts = Object.keys(a.kinds).map((k) => [k, mine.filter((f) => f.kind === k).length]).filter(([, n]) => n).sort((x, y) => y[1] - x[1]).slice(0, 2);
    return `<tr><th scope="row">${esc(short(m))}</th><td class="num">${mine.length} of ${a.summary.filter((s) => s.model === m).reduce((t, s) => t + s.n, 0)}</td><td>${counts.map(([k, n]) => `${esc(a.kinds[k])} (${n})`).join("<br>")}</td></tr>`;
  }).join("");
  return `<table class="diff"><thead><tr><th scope="col">Model</th><th scope="col">Wrong answers</th><th scope="col">Most common mistakes</th></tr></thead><tbody>${rows}</tbody></table>`;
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

function repairSection() {
  const all = JSON.parse(fs.readFileSync(REPAIR, "utf8"));
  const rows = Object.entries(all).filter(([, t]) => t.repaired >= 10).sort((x, y) => y[1].correct / y[1].answers - x[1].correct / x[1].answers);
  const body = rows.map(([m, t]) => `<tr><th scope="row">${esc(short(m))}</th><td class="num">${t.nowCorrect} of ${t.repaired}</td><td class="num">${round((100 * t.correct) / t.answers)}%</td><td class="num"><b>${round((100 * (t.correct + t.nowCorrect)) / t.answers)}%</b></td></tr>`).join("");
  return `<section>
    <h2>One grammar slip costs two models more than ten points</h2>
    <p class="lead-small">Cypher does not allow <code>WHERE</code> straight after <code>UNWIND</code>. It needs <code>WITH *</code> in between. ${esc(rows.map(([m]) => short(m)).join(" and "))} keep forgetting it. When a script added those two words to the saved queries, almost all of them became correct, so the reasoning was right and only the grammar was wrong.</p>
    <div class="tablewrap"><table class="diff"><thead><tr><th scope="col">Model</th><th scope="col">Correct once repaired</th><th scope="col">Accuracy before</th><th scope="col">Accuracy after</th></tr></thead><tbody>${body}</tbody></table></div>
  </section>`;
}

function examples(a) {
  return pickExamples(a.failures).map((f) => `
    <article class="example">
      <header><span class="kind">${esc(a.kinds[f.kind])}</span><span class="meta">${esc(short(f.model))}, ${esc(PROMPT_LABELS[f.prompt] || f.prompt)}, ${esc(f.qid)}</span></header>
      <p class="q">${esc(f.question)}</p>
      <div class="pair">
        <div><h4>Reference query</h4><pre><code>${esc(f.gold)}</code></pre></div>
        <div><h4>Model's query</h4><pre><code>${esc(f.generated || "(no query)")}</code></pre></div>
      </div>
      ${f.detail ? `<p class="detail">${esc(f.detail)}</p>` : ""}
    </article>`).join("");
}

function grid(a) {
  const order = ranked(a).flatMap((m) => prompts(a).map((p) => a.summary.find((s) => s.model === m && s.prompt === p))).filter(Boolean);
  const keys = order.map((s) => `${s.model}|${s.prompt}`);
  const head = order.map((s) => `<th scope="col">${esc(short(s.model))}<span class="sub">${esc(PROMPT_SHORT[s.prompt] || s.prompt)}</span></th>`).join("");
  const body = a.perQuestion.map((q) => `<tr><th scope="row"><span class="qid">${esc(q.qid)}</span> ${esc(q.question)}</th>${keys.map((k) => {
    const v = q.results[k];
    if (v === null || v === undefined) return "<td class=\"na\">·</td>";
    if (v === 1) return "<td class=\"ok\" aria-label=\"correct\">✓</td>";
    if (v === 0) return "<td class=\"no\" aria-label=\"wrong\">✗</td>";
    return `<td class="mid" aria-label="correct in ${round(v * 100)}% of runs">${round(v * 100)}%</td>`;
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
.grid .mid { color: var(--ink-soft); font-size: 0.8rem; }
.cats td { text-align: center; font-variant-numeric: tabular-nums; }
.heat { background: color-mix(in srgb, var(--accent) calc(var(--v) * 0.45), var(--surface)); }
.qid { color: var(--ink-soft); font-variant-numeric: tabular-nums; margin-right: 0.35rem; }
ul.plain { margin: 0; padding-left: 1.2rem; display: grid; gap: 0.35rem; max-width: 46rem; }
@media (max-width: 560px) { .bars li { grid-template-columns: 1fr 2.5rem; } .bars .track { grid-column: 1 / -1; grid-row: 2; } }
`;

function page(a) {
  const models = ranked(a);
  const ps = prompts(a);
  const makers = [...new Set(models.map(maker))];
  const top = models[0];
  const answers = a.summary.reduce((t, s) => t + s.n, 0);
  const broken = ["sql_habit", "misplaced_where", "lost_variable", "outdated_syntax", "type_error", "exec_error"].reduce((t, k) => t + a.failureCounts[k], 0);
  const wrong = a.failures.length;
  const stricter = a.summary.reduce((t, s) => t + s.correct - s.exact, 0);
  const layout = (p) => a.failures.filter((f) => f.prompt === p && ["hallucinated_schema", "wrong_direction", "wrong_endpoint", "wrong_property"].includes(f.kind)).length;
  return `<title>Text-to-Cypher Results</title>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Space+Grotesk:wght@500;600&family=JetBrains+Mono:wght@400&display=swap">
<style>${STYLE}</style>
<div class="page">
  <header class="intro">
    <h1>How well do language models write Cypher?</h1>
    <p class="lead">Round 2 uses harder questions, stricter marking and models from ${makers.length} companies. Scores now run from ${round(meanPct(a, models[models.length - 1]))}% to ${round(meanPct(a, top))}%, averaged over both prompts. ${esc(short(top))} leads.</p>
  </header>

  <section>
    <h2>Accuracy</h2>
    <div class="tablewrap">${summaryTable(a)}</div>
    <ul class="plain note">${ps.map((p) => `<li><b>${esc(PROMPT_LABELS[p] || p)}:</b> ${esc(PROMPT_NOTES[p] || "")}</li>`).join("")}<li><b>Exact match:</b> close to the execution accuracy other papers report. The returned rows must be identical, so an extra column or a repeated row counts as wrong. That fails ${stricter} answers that this page's own marking accepts.</li></ul>
  </section>

  <section>
    <h2>Which questions are hard</h2>
    <p class="lead-small">Percent correct by question type, hardest first, over both prompts. There are five questions of each type.</p>
    <div class="tablewrap">${categoryTable(a)}</div>
  </section>

  <section>
    <h2>Why answers were wrong</h2>
    <p class="lead-small">${broken} of the ${wrong} wrong answers were queries Neo4j refused or could not finish. The rest ran and returned something wrong, or no query came back. The structured prompt cut mistakes about the database's layout from ${layout("plain")} to ${layout("structured")}. It cannot fix grammar or logic.</p>
    ${failureBars(a)}
  </section>

  ${repairSection()}

  <section>
    <h2>Each model fails differently</h2>
    <div class="tablewrap">${topMistakes(a)}</div>
  </section>

  <section>
    <h2>Examples</h2>
    <div class="examples">${examples(a)}</div>
  </section>

  <section>
    <h2>How it was tested</h2>
    <ul class="plain">
      <li><b>${a.goldCount} questions</b> about a literary archive of authors, works, languages, magazines and genres. They were written before any model saw them, and none was dropped or changed afterwards.</li>
      <li><b>Checked answer key.</b> Every reference answer was worked out twice, once in Cypher and once in Python from the raw data. All ${a.goldCount} agree.</li>
      <li><b>Strict marking.</b> Each query was run on the database. It is correct only if every value asked for is right, with no missing and no extra rows. Column names and row order do not matter.</li>
      <li><b>Same instructions for all.</b> Both prompts explain how the archive stores years and keywords, so models are not marked down for guessing.</li>
      <li><b>${answers.toLocaleString("en")} answers</b> in total. ${esc(models.filter((m) => m.startsWith("groq/")).map(short).join(" and "))} ran on Groq, the others on Kaggle's model service.</li>
    </ul>
  </section>

  <section>
    <h2>Every question</h2>
    <p class="lead-small">A percentage means the model was right in some runs and wrong in others.</p>
    ${grid(a)}
  </section>

  <section>
    <h2>Limits</h2>
    <ul class="plain note">
      <li>One small database with four relationship types. A public benchmark, Neo4j's text2cypher-2025v1, would show whether this holds elsewhere.</li>
      <li>With ${a.goldCount} questions, gaps of under about 15 points between two models may be chance.</li>
      <li>The questions were drafted with Claude, and a Claude model is among those tested. The answer key does not depend on any model's opinion, but the style of question could favour it.</li>
      <li>Kaggle's service does not offer every model. Larger GPT and Gemini models were not tested.</li>
      <li>The two Groq models and Granite ran once, the others three times. Groq's free tier also limits answer length, and gpt-oss-20b ran out of room on ${a.summary.filter((s) => s.model === "groq/gpt-oss-20b").reduce((t, s) => t + s.noQuery, 0)} of its 80 answers.</li>
      <li>Mistake types are assigned by rules, not by hand.</li>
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
