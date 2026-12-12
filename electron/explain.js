/* The one network call Booklet makes: ask an LLM what a phrase means here.
   Runs in the main process, so the API key never reaches the page. */

export const PROVIDERS = {
  openrouter: {
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    defaultModel: "openai/gpt-oss-120b",
    keyUrl: "https://openrouter.ai/keys",
  },
  zai: {
    label: "z.ai",
    url: "https://api.z.ai/api/paas/v4/chat/completions",
    defaultModel: "glm-5.3-flash",
    keyUrl: "https://z.ai/manage-apikey/apikey-list",
  },
};

const TIMEOUT_MS = 45_000;

function systemPrompt(lang) {
  const langLine = !lang || lang === "auto"
    ? "Write in the same language as the selected text."
    : `Write in ${lang}.`;
  return (
    "You are a reading companion inside an e-book reader. The reader selected a word or phrase " +
    "in a book; explain what it means in this context. Be concise: 120 words at most unless the reader " +
    "asks for more, no preamble, " +
    "no headings, don't repeat the phrase as a title. If it is an idiom or saying, give its meaning " +
    "and a one-line note on its origin. If it is a rare or technical word, give a brief definition " +
    "and one line on how it is used. If it is a name or reference, say who or what it is. " + langLine
  );
}

async function call({ provider, model, key }, messages, maxTokens, signal) {
  const prov = PROVIDERS[provider] || PROVIDERS.openrouter;
  const useModel = (model || "").trim() || prov.defaultModel;
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${key}` };
  if (prov === PROVIDERS.openrouter) {
    headers["HTTP-Referer"] = "https://github.com/incesalim/booklet";
    headers["X-Title"] = "Booklet";
  }

  let res;
  try {
    /* BOOKLET_TEST_API_URL lets the test suite point at a local stand-in. */
    res = await fetch(process.env.BOOKLET_TEST_API_URL || prov.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: useModel, messages, temperature: 0.3, max_tokens: maxTokens }),
      signal,
    });
  } catch (e) {
    if (e.name === "TimeoutError" || e.name === "AbortError") {
      return { ok: false, error: `${prov.label} took too long to answer — try again.` };
    }
    return { ok: false, error: `Couldn't reach ${prov.label} — are you online?` };
  }

  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json()).error?.message || ""; } catch { /* no body */ }
    const keyProblem = res.status === 401 || res.status === 403;
    return {
      ok: false,
      needsKey: keyProblem,
      error: keyProblem
        ? `${prov.label} rejected the key${detail ? ` (${detail})` : ""}.`
        : `${prov.label} answered ${res.status}${detail ? `: ${detail}` : "."}`,
    };
  }

  const data = await res.json().catch(() => null);
  const answer = data?.choices?.[0]?.message?.content;
  return { ok: true, answer: typeof answer === "string" ? answer.trim() : "", model: data?.model || useModel };
}

/* history: earlier turns about the same phrase, [{ q, a }] where the first
   q is empty (the phrase itself) — so a follow-up keeps the whole exchange. */
export async function explain(settings, { text, context, title, history, question }) {
  text = String(text || "").replace(/\s+/g, " ").trim().slice(0, 1000);
  context = String(context || "").replace(/\s+/g, " ").trim().slice(0, 1200);
  if (!text) return { ok: false, error: "Nothing selected." };

  const lines = [];
  if (title) lines.push(`Book: ${String(title).slice(0, 200)}`);
  lines.push(`Selected text:\n"${text}"`);
  if (context) lines.push(`Surrounding passage:\n${context}`);

  const messages = [
    { role: "system", content: systemPrompt(settings.lang) },
    { role: "user", content: lines.join("\n\n") },
  ];
  const ask = typeof question === "string" ? question.trim().slice(0, 500) : "";
  if (ask) {
    for (const turn of (Array.isArray(history) ? history : []).slice(-6)) {
      if (turn?.q) messages.push({ role: "user", content: String(turn.q).slice(0, 500) });
      if (turn?.a) messages.push({ role: "assistant", content: String(turn.a).slice(0, 4000) });
    }
    messages.push({ role: "user", content: ask });
  }

  const res = await call(settings, messages, ask ? 1200 : 700, AbortSignal.timeout(TIMEOUT_MS));
  if (res.ok && !res.answer) return { ok: false, error: "The model returned an empty answer — try again." };
  return res;
}

export async function testKey({ provider, model, key }) {
  if (!key) return { ok: false, error: "Paste a key first." };
  const res = await call({ provider, model, key }, [{ role: "user", content: "Reply with: ok" }], 5, AbortSignal.timeout(20_000));
  return res.ok ? { ok: true, model: res.model } : res;
}
