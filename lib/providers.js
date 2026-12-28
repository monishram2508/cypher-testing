const ENDPOINTS = {
  groq: {
    chat: "https://api.groq.com/openai/v1/chat/completions",
    list: "https://api.groq.com/openai/v1/models",
    auth: () => {
      const key = process.env.GROQ_API_KEY;
      if (!key) throw new Error("GROQ_API_KEY is not set — cannot call Groq models.");
      return {
        Authorization: `Bearer ${key}`
      };
    }
  },
  kaggle: {
    chat: () => `${process.env.MODEL_PROXY_URL}/openapi/chat/completions`,
    auth: () => {
      const key = process.env.MODEL_PROXY_API_KEY;
      if (!key) throw new Error("MODEL_PROXY_API_KEY is not set. Run: kaggle benchmarks init -y --env-file .env.kaggle");
      if (Date.parse(process.env.MODEL_PROXY_EXPIRY_TIME) < Date.now()) throw new Error("The Kaggle token has expired. Run: kaggle benchmarks init -y --env-file .env.kaggle");
      return {
        Authorization: `Bearer ${key}`
      };
    }
  }
};
const urlOf = v => typeof v === "function" ? v() : v;
function extractCypher(raw) {
  let s = String(raw || "").replace(/^[\s\S]*<\/think>/i, "").trim();
  const fenced = s.match(/```(?:cypher|sql)?\s*([\s\S]*?)```/i);
  if (fenced) s = fenced[1].trim();
  s = s.replace(/^(?:here(?:'s| is)[^\n]*|cypher query:?|query:?)\s*/i, "").trim();
  const line = s.search(/^[ \t]*(MATCH|OPTIONAL\s+MATCH|WITH|UNWIND|CALL|RETURN|PROFILE|EXPLAIN)\b/m);
  const kw = line >= 0 ? line : s.search(/\b(MATCH|OPTIONAL\s+MATCH|WITH|UNWIND|CALL|RETURN|PROFILE|EXPLAIN)\b/i);
  if (kw > 0) s = s.slice(kw);
  return s.replace(/;+\s*$/, "").trim();
}
async function generate({
  provider,
  model,
  prompt,
  question,
  temperature,
  maxTokens,
  timeoutMs
}) {
  const ep = ENDPOINTS[provider];
  if (!ep) throw new Error(`Unknown provider "${provider}". Known: ${Object.keys(ENDPOINTS).join(", ")}`);
  const body = {
    model,
    ...(temperature === null ? {} : { temperature: temperature ?? 0 }),
    max_tokens: maxTokens ?? 600,
    messages: [{
      role: "system",
      content: prompt
    }, {
      role: "user",
      content: question
    }]
  };
  let attempt = 0;
  for (;;) {
    const result = await callOnce(ep, body, provider, timeoutMs);
    if (!result.retryAfterMs || attempt >= RATE_LIMIT_RETRIES) return result.out;
    attempt += 1;
    await sleep(result.retryAfterMs);
  }
}
// Asks one model from models.json, with its own settings.
const ask = (m, defaults, prompt, question) => generate({
  provider: m.provider,
  model: m.model,
  prompt,
  question,
  temperature: m.temperature === undefined ? defaults.temperature ?? 0 : m.temperature,
  maxTokens: m.maxTokens ?? defaults.maxTokens ?? 600,
  timeoutMs: m.timeoutMs ?? defaults.timeoutMs ?? 60000
});
// Without this check, a missing or expired login is retried for two minutes per question.
const checkLogin = m => { ENDPOINTS[m.provider].auth(); };
async function callOnce(ep, body, provider, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs ?? 60000);
  const started = Date.now();
  try {
    const res = await fetch(urlOf(ep.chat), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...ep.auth()
      },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const ms = Date.now() - started;
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const parsed = JSON.parse(text);
        detail = parsed.error?.message || parsed.message || detail;
      } catch {}
      const out = {
        ok: false,
        cypher: "",
        raw: "",
        ms,
        error: `HTTP ${res.status}: ${detail}`
      };
      return {
        out,
        retryAfterMs: res.status === 429 || res.status >= 500 ? retryDelay(res, detail) : 0
      };
    }
    const json = JSON.parse(text);
    const choice = json.choices?.[0] || {};
    const cost = json.usage?.cost || {};
    const usage = {
      tokens: json.usage?.completion_tokens ?? "",
      usd: ((cost.input_tokens_cost_nanodollars || 0) + (cost.output_tokens_cost_nanodollars || 0)) / 1e9
    };
    const raw = choice.message?.content ?? "";
    if (choice.finish_reason === "length" && !extractCypher(raw)) {
      return {
        out: {
          ok: false,
          cypher: "",
          raw,
          ms,
          ...usage,
          error: `ran out of tokens (max_tokens ${body.max_tokens}) before answering`
        },
        retryAfterMs: 0
      };
    }
    return {
      out: {
        ok: true,
        cypher: extractCypher(raw),
        raw,
        ms,
        ...usage,
        error: ""
      },
      retryAfterMs: 0
    };
  } catch (err) {
    const ms = Date.now() - started;
    const aborted = err && err.name === "AbortError";
    const error = aborted ? `timed out after ${timeoutMs}ms` : `${provider} unreachable: ${String(err.message || err).slice(0, 160)}`;
    return {
      out: {
        ok: false,
        cypher: "",
        raw: "",
        ms,
        error
      },
      retryAfterMs: aborted ? 0 : RATE_LIMIT_FALLBACK_MS
    };
  } finally {
    clearTimeout(timer);
  }
}
const RATE_LIMIT_RETRIES = 8;
const RATE_LIMIT_FALLBACK_MS = 15000;
const RATE_LIMIT_PADDING_MS = 750;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function retryDelay(res, detail) {
  const header = Number(res.headers.get("retry-after"));
  if (header > 0) return header * 1000 + RATE_LIMIT_PADDING_MS;
  const m = /try again in (?:(\d+)m)?([\d.]+)(ms|s)/i.exec(detail);
  if (!m) return RATE_LIMIT_FALLBACK_MS;
  const minutes = Number(m[1] || 0) * 60000;
  const rest = Number(m[2]) * (m[3].toLowerCase() === "ms" ? 1 : 1000);
  return minutes + rest + RATE_LIMIT_PADDING_MS;
}
async function discover() {
  const out = {};
  try {
    const res = await fetch(urlOf(ENDPOINTS.groq.list), {
      headers: ENDPOINTS.groq.auth()
    });
    const j = await res.json();
    out.groq = res.ok ? (j.data || []).map(m => m.id).sort() : [`error: ${j.error?.message || res.status}`];
  } catch (e) {
    out.groq = [`unavailable: ${String(e.message || e).slice(0, 80)}`];
  }
  out.kaggle = (process.env.LLMS_AVAILABLE || "run: kaggle benchmarks init -y --env-file .env.kaggle").split(",");
  return out;
}
module.exports = {
  ask,
  checkLogin,
  discover,
  extractCypher
};
