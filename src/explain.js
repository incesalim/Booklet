/* Select a phrase → "Explain" bubble → the answer in the side panel, with the
   book's earlier explanations above it and room for follow-up questions.
   The requests themselves are made by the main process (window.booklet.explain). */
import { marked } from "marked";
import DOMPurify from "dompurify";

const $ = (id) => document.getElementById(id);
const bubble = $("explain-bubble");
const panel = $("explain-panel");
const scrollEl = $("explain-scroll");
const listEl = $("explain-list");
const emptyEl = $("explain-empty");
const setupText = $("explain-setup");
const setupBtn = $("explain-setup-btn");
const askForm = $("explain-ask");
const askInput = $("explain-input");
const toggleBtn = $("explain-btn");

const FOLLOW_UPS = {
  simpler: { label: "Simpler", question: "Explain that more simply, in one or two short sentences." },
  more: { label: "More detail", question: "Tell me more: give more detail and background, up to 250 words." },
};

let api = null;
let hooks = { openSettings() {}, reader: () => null, layoutChanged() {} };
let book = null;          /* { path, title } of the open book */
let entries = [];         /* [{ text, context, anchor, answer, model, at, followUps, status, error }] */
let offer = null;         /* selection waiting behind the bubble */
let hasKey = false;
let generation = 0;       /* bumps when the book changes, so late answers are dropped */

export function initExplain(options) {
  api = window.booklet;
  hooks = { ...hooks, ...options };

  bubble.addEventListener("pointerdown", (e) => e.preventDefault()); /* keep the selection */
  bubble.addEventListener("click", () => { if (offer) ask(offer); });
  $("explain-close").addEventListener("click", () => closePanel());
  setupBtn.addEventListener("click", () => hooks.openSettings());
  toggleBtn.addEventListener("click", () => (panel.hidden ? openPanel() : closePanel()));

  askForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = askInput.value.trim();
    const last = entries[entries.length - 1];
    if (!q || !last || last.status !== "done") return;
    askInput.value = "";
    followUp(last, q, q);
  });
  askInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); askInput.blur(); hooks.reader()?.focus(); }
  });

  /* Answers can carry links; they open in the browser. */
  listEl.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (a) { e.preventDefault(); api.openExternal(a.href); }
  });

  /* Clicking elsewhere starts something new — the bubble gets out of the way. */
  document.addEventListener("pointerdown", (e) => {
    if (!e.target.closest("#explain-bubble")) hideBubble();
  });
}

/* ---------------- the book ---------------- */

export async function setExplainBook(next) {
  generation++;
  book = next;
  entries = [];
  offer = null;
  hideBubble();
  if (book) {
    const gen = generation;
    const saved = await api.explanations(book.path).catch(() => []);
    if (gen !== generation) return;
    entries = saved.map((e) => ({ ...e, status: "done", followUps: e.followUps.map((f) => ({ ...f, status: "done" })) }));
  }
  render();
}

export function setExplainKey(present) {
  const had = hasKey;
  hasKey = present;
  render();
  /* A key just arrived: answer what was waiting for one. */
  if (present && !had) {
    for (const e of entries) if (e.status === "needsKey") run(e);
  }
}

function persist() {
  if (!book) return;
  const done = entries
    .filter((e) => e.status === "done")
    .map(({ text, context, answer, model, at, followUps }) => ({
      text, context, answer, model, at,
      followUps: followUps.filter((f) => f.status === "done").map(({ q, a, model: m }) => ({ q, a, model: m })),
    }));
  api.saveExplanations(book.path, done).catch(() => {});
}

/* ---------------- the bubble ---------------- */

export function offerExplain({ text, context, rect, anchor }) {
  text = (text || "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 1000) return;
  offer = { text, rect, anchor, context: (context || "").replace(/\s+/g, " ").trim() };
  bubble.hidden = false;
  placeAt(bubble, rect);
}

export function hideBubble() {
  bubble.hidden = true;
}

/* Esc closes the bubble first; returns true if it did. */
export function explainEscape() {
  if (!bubble.hidden) { hideBubble(); return true; }
  return false;
}

/* ---------------- the panel ---------------- */

export function isPanelOpen() { return !panel.hidden; }

export function openPanel() {
  if (!panel.hidden) return;
  panel.hidden = false;
  toggleBtn.classList.add("active");
  toggleBtn.setAttribute("aria-expanded", "true");
  hooks.layoutChanged();
  requestAnimationFrame(() => { scrollEl.scrollTop = scrollEl.scrollHeight; });
}

export function closePanel() {
  if (panel.hidden) return;
  panel.hidden = true;
  toggleBtn.classList.remove("active");
  toggleBtn.setAttribute("aria-expanded", "false");
  hooks.reader()?.clearExplained();
  hooks.layoutChanged();
  hooks.reader()?.focus();
}

const settle = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask({ text, context, anchor }) {
  hideBubble();
  offer = null;
  const wasClosed = panel.hidden;
  openPanel();
  const entry = { text, context, anchor, answer: "", model: "", at: Date.now(), followUps: [], status: "thinking" };
  entries.push(entry);
  render();
  scrollEl.scrollTop = scrollEl.scrollHeight;

  /* Opening the panel narrows the book; once it has re-flowed, bring the
     phrase back into view and keep it marked while it's being explained. */
  const reader = hooks.reader();
  if (reader && anchor) {
    if (wasClosed) await settle(280);
    reader.keepInView(anchor);
    reader.markExplained(anchor);
  }
  run(entry);
}

async function run(entry) {
  const gen = generation;
  entry.status = "thinking";
  render();
  let res;
  try {
    res = await api.explain({ text: entry.text, context: entry.context, title: book?.title || "" });
  } catch (e) {
    res = { ok: false, error: String(e.message || e) };
  }
  if (gen !== generation) return;
  if (res.ok) {
    Object.assign(entry, { status: "done", answer: res.answer, model: res.model || "", error: "" });
    persist();
  } else {
    Object.assign(entry, { status: res.needsKey ? "needsKey" : "error", error: res.error || "Something went wrong." });
  }
  render();
  scrollToEntry(entry);
}

async function followUp(entry, question, label) {
  const gen = generation;
  const turn = { q: label, a: "", model: "", status: "thinking" };
  entry.followUps.push(turn);
  render();
  scrollToEntry(entry);
  const history = [{ q: "", a: entry.answer }, ...entry.followUps.filter((f) => f !== turn && f.status === "done")];
  let res;
  try {
    res = await api.explain({ text: entry.text, context: entry.context, title: book?.title || "", history, question });
  } catch (e) {
    res = { ok: false, error: String(e.message || e) };
  }
  if (gen !== generation) return;
  if (res.ok) {
    Object.assign(turn, { status: "done", a: res.answer, model: res.model || "" });
    persist();
  } else {
    Object.assign(turn, { status: "error", a: res.error || "Something went wrong." });
  }
  render();
  scrollToEntry(entry, true);
}

function scrollToEntry(entry, end = false) {
  const el = listEl.children[entries.indexOf(entry)];
  if (!el) return;
  const box = scrollEl.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (end ? r.bottom > box.bottom : r.top < box.top || r.bottom > box.bottom) {
    scrollEl.scrollTop += end ? r.bottom - box.bottom + 12 : r.top - box.top - 8;
  }
}

/* ---------------- drawing ---------------- */

function render() {
  emptyEl.hidden = entries.length > 0;
  setupText.hidden = setupBtn.hidden = hasKey;
  listEl.replaceChildren(...entries.map(drawEntry));
  const last = entries[entries.length - 1];
  askForm.hidden = !last || last.status !== "done";
  if (last) askInput.placeholder = `Ask about “${short(last.text, 28)}”…`;
}

function drawEntry(entry) {
  const el = document.createElement("article");
  el.className = "xp";

  const head = document.createElement("div");
  head.className = "xp-head";
  const phrase = document.createElement("h3");
  phrase.className = "xp-phrase";
  phrase.textContent = `“${entry.text}”`;
  phrase.title = entry.text;
  if (entry.anchor) {
    phrase.style.cursor = "pointer";
    phrase.addEventListener("click", () => {
      const reader = hooks.reader();
      reader?.keepInView(entry.anchor);
      reader?.markExplained(entry.anchor);
    });
  }
  const remove = iconButton("Remove", '<path d="M6 6l12 12M18 6L6 18"/>');
  remove.addEventListener("click", () => {
    entries.splice(entries.indexOf(entry), 1);
    persist();
    render();
  });
  head.append(phrase, remove);
  el.append(head);

  if (entry.status === "thinking") {
    el.append(thinking());
    return el;
  }
  if (entry.status === "needsKey" || entry.status === "error") {
    const box = document.createElement("div");
    box.className = entry.status === "needsKey" ? "xp-answer xp-setup" : "xp-answer xp-error";
    const p = document.createElement("p");
    p.textContent = entry.status === "needsKey" && entry.error === "Explain needs an API key."
      ? "Explain needs an API key. Add one in Settings and this phrase is explained right away."
      : entry.error;
    box.append(p);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "text-btn";
    if (entry.status === "needsKey") {
      btn.textContent = "Add an API key";
      btn.addEventListener("click", () => hooks.openSettings());
    } else {
      btn.textContent = "Try again";
      btn.addEventListener("click", () => run(entry));
    }
    box.append(btn);
    el.append(box);
    return el;
  }

  el.append(answer(entry.answer));
  for (const f of entry.followUps) {
    const turn = document.createElement("div");
    turn.className = "xp-turn";
    const q = document.createElement("p");
    q.className = "xp-q";
    q.textContent = f.q;
    turn.append(q);
    if (f.status === "thinking") turn.append(thinking());
    else if (f.status === "error") {
      const err = document.createElement("p");
      err.className = "xp-answer xp-error";
      err.textContent = f.a;
      turn.append(err);
    } else turn.append(answer(f.a));
    el.append(turn);
  }

  const busy = entry.followUps.some((f) => f.status === "thinking");
  const actions = document.createElement("div");
  actions.className = "xp-actions";
  for (const { label, question } of Object.values(FOLLOW_UPS)) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.textContent = label;
    chip.disabled = busy;
    chip.addEventListener("click", () => followUp(entry, question, label));
    actions.append(chip);
  }
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "chip";
  copy.textContent = "Copy";
  copy.addEventListener("click", async () => {
    const lastAnswer = [...entry.followUps].reverse().find((f) => f.status === "done")?.a || entry.answer;
    await navigator.clipboard.writeText(lastAnswer).catch(() => {});
    copy.textContent = "Copied";
    setTimeout(() => { copy.textContent = "Copy"; }, 1200);
  });
  actions.append(copy);
  const model = [...entry.followUps].reverse().find((f) => f.model)?.model || entry.model;
  if (model) {
    const m = document.createElement("span");
    m.className = "xp-model";
    m.textContent = model;
    m.title = `Answered by ${model}`;
    actions.append(m);
  }
  el.append(actions);
  return el;
}

function answer(md) {
  const div = document.createElement("div");
  div.className = "xp-answer";
  div.innerHTML = DOMPurify.sanitize(marked.parse(md || ""));
  return div;
}

function thinking() {
  const div = document.createElement("div");
  div.className = "thinking";
  div.setAttribute("aria-label", "Thinking");
  div.innerHTML = "<i></i><i></i><i></i>";
  return div;
}

function iconButton(label, path) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "icon-btn small";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  return b;
}

function short(s, n) {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
}

function placeAt(el, rect) {
  const gap = 8;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left = rect.left + (rect.width || 0) / 2 - w / 2;
  left = Math.max(8, Math.min(left, innerWidth - w - 8));
  const above = rect.top - gap - h;
  let top = above > 52 ? above : rect.bottom + gap;
  top = Math.max(8, Math.min(top, innerHeight - h - 8));
  el.style.left = Math.round(left) + "px";
  el.style.top = Math.round(top) + "px";
}
