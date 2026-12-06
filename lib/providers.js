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
  ollama: {
    chat: () => `${process.env.OLLAMA_HOST || "http://localhost:11434"}/v1/chat/completions`,
    list: () => `${process.env.OLLAMA_HOST || "http://localhost:11434"}/api/tags`,
    auth: () => ({})
  }
};
const urlOf = v => typeof v === "function" ? v() : v;
function extractCypher(raw) {
  let s = String(raw || "").trim();
  const fenced = s.match(/```(?:cypher|sql)?\s*([\s\S]*?)```/i);
  if (fenced) s = fenced[1].trim();
  s = s.replace(/^(?:here(?:'s| is)[^\n]*|cypher query:?|query:?)\s*/i, "").trim();
  const kw = s.search(/\b(MATCH|OPTIONAL\s+MATCH|WITH|UNWIND|CALL|RETURN|PROFILE|EXPLAIN)\b/i);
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
    temperature: temperature ?? 0,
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
        detail = JSON.parse(text).error?.message || detail;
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
        retryAfterMs: res.status === 429 ? retryDelay(res, detail) : 0
      };
    }
    const json = JSON.parse(text);
    const choice = json.choices?.[0] || {};
    const raw = choice.message?.content ?? "";
    if (choice.finish_reason === "length" && !extractCypher(raw)) {
      return {
        out: {
          ok: false,
          cypher: "",
          raw,
          ms,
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
      retryAfterMs: 0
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
  try {
    const res = await fetch(urlOf(ENDPOINTS.ollama.list));
    const j = await res.json();
    out.ollama = (j.models || []).map(m => m.name).sort();
    if (!out.ollama.length) out.ollama = ["(running, but no models pulled)"];
  } catch (e) {
    out.ollama = [`not running at ${process.env.OLLAMA_HOST || "http://localhost:11434"}`];
  }
  return out;
}
module.exports = {
  generate,
  discover,
  extractCypher,
  ENDPOINTS
};
