/* Booklet — select a phrase while reading, get it explained.
   Talks to the z.ai open API directly; the key lives in localStorage. */
window.Explain = (() => {
  "use strict";

  const PROVIDERS = {
    zai: {
      label: "z.ai",
      url: "https://api.z.ai/api/paas/v4/chat/completions",
      defaultModel: "glm-5.3-flash",
    },
    openrouter: {
      label: "OpenRouter",
      url: "https://openrouter.ai/api/v1/chat/completions",
      defaultModel: "google/gemma-4-31b-it:free",
    },
  };
  const LS = {
    key: "booklet.explain.key",
    model: "booklet.explain.model",
    lang: "booklet.explain.lang",
    provider: "booklet.explain.provider",
  };

  const bubble = document.getElementById("explain-bubble");
  const card = document.getElementById("explain-card");
  const cardPhrase = document.getElementById("explain-card-phrase");
  const cardBody = document.getElementById("explain-card-body");
  const cardModel = document.getElementById("explain-card-model");
  const copyBtn = document.getElementById("explain-copy");
  const cardClose = document.getElementById("explain-close");
  const settingsBtn = document.getElementById("explain-settings-btn");
  const settings = document.getElementById("explain-settings");
  const providerSelect = document.getElementById("explain-provider");
  const keyInput = document.getElementById("explain-key");
  const keyReveal = document.getElementById("explain-key-reveal");
  const modelInput = document.getElementById("explain-model");
  const langSelect = document.getElementById("explain-lang");
  const langCustom = document.getElementById("explain-lang-custom");
  const testBtn = document.getElementById("explain-test");
  const testStatus = document.getElementById("explain-test-status");
  const saveBtn = document.getElementById("explain-save");

  let bookTitle = "";
  let offerText = "";
  let offerContext = "";
  let answerText = "";
  let fetchAbort = null;

  /* ---------- settings ---------- */

  const store = {
    get provider() { return PROVIDERS[localStorage.getItem(LS.provider)] ? localStorage.getItem(LS.provider) : "zai"; },
    get key() { return localStorage.getItem(LS.key) || ""; },
    get model() { return localStorage.getItem(LS.model) || PROVIDERS[this.provider].defaultModel; },
    get lang() { return localStorage.getItem(LS.lang) || "auto"; },
    set(key, value) { value ? localStorage.setItem(key, value) : localStorage.removeItem(key); },
  };

  const KNOWN_LANGS = ["auto", "English", "Türkçe"];

  function fillSettingsForm() {
    providerSelect.value = store.provider;
    keyInput.value = store.key;
    modelInput.value = localStorage.getItem(LS.model) || PROVIDERS[providerSelect.value].defaultModel;
    modelInput.placeholder = PROVIDERS[providerSelect.value].defaultModel;
    const lang = store.lang;
    if (KNOWN_LANGS.includes(lang)) {
      langSelect.value = lang;
      langCustom.hidden = true;
    } else {
      langSelect.value = "custom";
      langCustom.hidden = false;
      langCustom.value = lang;
    }
    testStatus.textContent = "";
    testStatus.className = "";
  }

  function formLang() {
    return langSelect.value === "custom" ? langCustom.value.trim() : langSelect.value;
  }

  function openSettings() {
    fillSettingsForm();
    settings.hidden = false;
    keyInput.focus();
  }

  function closeSettings() {
    settings.hidden = true;
    /* a phrase may still be waiting — bring its bubble back */
    if (offerText && card.hidden) showBubble();
  }

  settingsBtn.addEventListener("click", openSettings);
  cardBody.addEventListener("click", (e) => {
    if (e.target.closest("[data-open-settings]")) openSettings();
  });
  settings.addEventListener("click", (e) => {
    if (e.target === settings) closeSettings(); /* click on the dimmed backdrop */
  });
  keyReveal.addEventListener("click", () => {
    const show = keyInput.type === "password";
    keyInput.type = show ? "text" : "password";
    keyReveal.textContent = show ? "hide" : "show";
  });
  /* Switching provider swaps the default model along, unless the user typed their own. */
  providerSelect.addEventListener("change", () => {
    const prov = PROVIDERS[providerSelect.value];
    modelInput.placeholder = prov.defaultModel;
    const cur = modelInput.value.trim();
    const defaults = Object.values(PROVIDERS).map((p) => p.defaultModel);
    if (!cur || defaults.includes(cur)) modelInput.value = prov.defaultModel;
  });
  langSelect.addEventListener("change", () => {
    langCustom.hidden = langSelect.value !== "custom";
    if (!langCustom.hidden) langCustom.focus();
  });
  saveBtn.addEventListener("click", () => {
    store.set(LS.provider, providerSelect.value);
    store.set(LS.key, keyInput.value.trim());
    store.set(LS.model, modelInput.value.trim());
    store.set(LS.lang, formLang());
    closeSettings();
  });

  /* A one-token request proves the key (and model) before the user commits. */
  testBtn.addEventListener("click", async () => {
    const key = keyInput.value.trim();
    const model = modelInput.value.trim() || DEFAULT_MODEL;
    if (!key) {
      testStatus.textContent = "Paste a key first.";
      testStatus.className = "bad";
      return;
    }
    testBtn.disabled = true;
    testStatus.textContent = "Testing…";
    testStatus.className = "";
    try {
      await callApi(providerSelect.value, key, model, "ping", "", "", 1);
      testStatus.textContent = "Key works.";
      testStatus.className = "good";
    } catch (e) {
      testStatus.textContent = e.message;
      testStatus.className = "bad";
    } finally {
      testBtn.disabled = false;
    }
  });

  /* ---------- bubble + card ---------- */

  function showBubble() {
    bubble.hidden = false;
  }

  function placeAt(el, rect, preferBelow) {
    const margin = 10;
    const w = el.offsetWidth || 200;
    let left = rect.left + rect.width / 2 - w / 2;
    left = Math.max(8, Math.min(left, innerWidth - w - 8));
    let top;
    if (preferBelow && rect.bottom + margin + 44 < innerHeight) {
      top = rect.bottom + margin;
    } else if (rect.top - margin - 44 > 0) {
      top = rect.top - margin - 36; /* pill height plus its own margin */
    } else {
      top = Math.max(8, rect.top + margin);
    }
    el.style.left = Math.round(left) + "px";
    el.style.top = Math.round(top) + "px";
  }

  function hideAll() {
    bubble.hidden = true;
    card.hidden = true;
    if (fetchAbort) { fetchAbort.abort(); fetchAbort = null; }
  }

  function offer({ text, context, rect }) {
    text = (text || "").replace(/\s+/g, " ").trim();
    if (!text) return;
    offerText = text;
    offerContext = (context || "").replace(/\s+/g, " ").trim();
    card.hidden = true;
    if (fetchAbort) { fetchAbort.abort(); fetchAbort = null; }
    placeAt(bubble, rect, false);
    bubble.hidden = false;
  }

  bubble.addEventListener("click", () => {
    cardPhrase.textContent = offerText.length > 60 ? offerText.slice(0, 57) + "…" : offerText;
    cardModel.textContent = store.model;
    card.hidden = false;
    placeAt(card, bubble.getBoundingClientRect(), true);
    if (!store.key) {
      renderInvite();
    } else {
      requestExplanation();
    }
  });

  function renderInvite() {
    answerText = "";
    copyBtn.hidden = true;
    cardBody.innerHTML =
      '<p>Explain needs an API key — OpenRouter has free models, and z.ai flash models cost a fraction of a cent.</p>' +
      '<p><button type="button" data-open-settings>Open settings</button> to paste one.</p>';
  }

  async function requestExplanation() {
    copyBtn.hidden = true;
    cardBody.innerHTML = '<div class="explain-spinner" aria-label="Thinking"></div>';
    if (fetchAbort) fetchAbort.abort();
    const controller = new AbortController();
    fetchAbort = controller;
    try {
      const answer = await callApi(store.provider, store.key, store.model, offerText, offerContext, bookTitle, 500, controller.signal);
      if (controller !== fetchAbort) return; /* a newer request took over */
      answerText = answer;
      cardBody.innerHTML = DOMPurify.sanitize(marked.parse(answer), { USE_PROFILES: { html: true } });
      copyBtn.hidden = false;
    } catch (e) {
      if (e.name === "AbortError" || controller !== fetchAbort) return;
      answerText = "";
      const isKeyProblem = e.keyProblem === true;
      cardBody.innerHTML =
        `<p>${escapeHtml(e.message)}</p>` +
        (isKeyProblem ? '<p><button type="button" data-open-settings>Open settings</button></p>' : "");
    }
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  /* ---------- the API call ---------- */

  function langInstruction() {
    const lang = store.lang;
    return lang === "auto" || !lang
      ? "Write in the same language as the selected text."
      : `Write in ${lang}.`;
  }

  async function callApi(providerId, key, model, text, context, title, maxTokens, signal) {
    const prov = PROVIDERS[providerId] || PROVIDERS.zai;
    const system =
      "You are a reading companion inside an e-book reader. The user selects a word or phrase " +
      "from a book; explain what it means in this context. Rules: be concise, 120 words at most, " +
      "no preamble, no headings, no repeating the phrase as a title. If it is an idiom or saying, " +
      "give its meaning and a one-line note on its origin. If it is a rare word, give a brief " +
      "definition and a one-line note on how it is used. " + langInstruction();
    const lines = [];
    if (title) lines.push("Book: " + title);
    lines.push('Selected text:\n"' + text + '"');
    if (context) lines.push("Surrounding passage:\n" + context.slice(0, 700));

    let res;
    try {
      const headers = { "Content-Type": "application/json", Authorization: "Bearer " + key };
      /* OpenRouter's optional attribution headers — identify the app in its dashboard. */
      if (prov === PROVIDERS.openrouter) {
        headers["HTTP-Referer"] = "https://booklet.local";
        headers["X-Title"] = "Booklet";
      }
      res = await fetch(prov.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: lines.join("\n\n") },
          ],
          temperature: 0.3,
          max_tokens: maxTokens,
        }),
        signal,
      });
    } catch (_) {
      const err = new Error(`Couldn't reach ${prov.label} — are you online?`);
      throw err;
    }
    if (!res.ok) {
      let detail = "";
      try {
        detail = (await res.json()).error?.message || "";
      } catch (_) { /* no body */ }
      const err = new Error(
        res.status === 401 || res.status === 403
          ? `${prov.label} rejected this key` + (detail ? ` (${detail})` : "") + " — check it in settings."
          : `${prov.label} answered ${res.status}` + (detail ? `: ${detail}` : ".")
      );
      if (res.status === 401 || res.status === 403) err.keyProblem = true;
      throw err;
    }
    const data = await res.json();
    const answer = data.choices?.[0]?.message?.content;
    if (!answer) throw new Error(`${prov.label} returned an empty answer — try again.`);
    return answer.trim();
  }

  /* ---------- card controls ---------- */

  cardClose.addEventListener("click", hideAll);
  copyBtn.addEventListener("click", async () => {
    if (!answerText) return;
    try {
      await navigator.clipboard.writeText(answerText);
    } catch (_) {
      /* file:// pages don't always get the clipboard API — old-school fallback */
      const ta = document.createElement("textarea");
      ta.value = answerText;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (_) { /* nothing more to try */ }
      ta.remove();
    }
    copyBtn.textContent = "Copied";
    setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
  });

  /* Clicking anywhere outside the bubble/card/settings starts something new — get out of the way. */
  document.addEventListener("pointerdown", (e) => {
    if (!settings.hidden) return; /* the settings overlay manages itself */
    if (bubble.hidden && card.hidden) return;
    if (e.target.closest("#explain-bubble, #explain-card, #explain-settings-btn")) return;
    hideAll();
  });
  window.addEventListener("blur", hideAll);

  /* ---------- what app.js uses ---------- */

  return {
    offer,
    hide: hideAll,
    setBook(title) {
      bookTitle = (title || "").replace(/\.(pdf|epub|md|markdown)$/i, "");
    },
    /* Returns true when Escape closed something of ours; app.js then skips its own Escape job. */
    onEscape() {
      if (!settings.hidden) { closeSettings(); return true; }
      if (!card.hidden || !bubble.hidden) { hideAll(); return true; }
      return false;
    },
  };
})();
