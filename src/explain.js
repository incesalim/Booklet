/* Select a phrase → "Explain" bubble → a card with the answer.
   The request itself is made by the main process (window.booklet.explain). */
import { marked } from "marked";
import DOMPurify from "dompurify";

const $ = (id) => document.getElementById(id);
const bubble = $("explain-bubble");
const card = $("explain-card");
const phraseEl = $("explain-phrase");
const bodyEl = $("explain-body");
const modelEl = $("explain-model");
const copyBtn = $("explain-copy");

let offer = null;      /* { text, context, rect } waiting behind the bubble */
let answer = "";
let requestId = 0;
let bookTitle = "";
let openSettings = () => {};

export function initExplain({ onOpenSettings }) {
  openSettings = onOpenSettings;

  bubble.addEventListener("pointerdown", (e) => e.preventDefault()); /* keep the selection */
  bubble.addEventListener("click", ask);
  $("explain-close").addEventListener("click", hideExplain);
  bodyEl.addEventListener("click", (e) => {
    if (e.target.closest("[data-open-settings]")) openSettings();
    const a = e.target.closest("a[href]");
    if (a) { e.preventDefault(); window.booklet.openExternal(a.href); }
  });
  copyBtn.addEventListener("click", async () => {
    if (!answer) return;
    await navigator.clipboard.writeText(answer).catch(() => {});
    copyBtn.textContent = "Copied";
    setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
  });

  /* Clicking elsewhere starts something new — get out of the way. */
  document.addEventListener("pointerdown", (e) => {
    if (e.target.closest("#explain-bubble, #explain-card, #settings")) return;
    hideExplain();
  });
}

export function setExplainBook(title) { bookTitle = title || ""; }

export function offerExplain({ text, context, rect }) {
  text = (text || "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 1000) return;
  offer = { text, rect, context: (context || "").replace(/\s+/g, " ").trim() };
  card.hidden = true;
  requestId++;
  bubble.hidden = false;
  placeAt(bubble, rect, "above");
}

export function hideBubble() {
  bubble.hidden = true;
}

export function hideExplain() {
  bubble.hidden = true;
  card.hidden = true;
  requestId++;
}

/* Esc closes the card/bubble first; returns true if it did. */
export function explainEscape() {
  if (!card.hidden || !bubble.hidden) { hideExplain(); return true; }
  return false;
}

async function ask() {
  if (!offer) return;
  const { text, context, rect } = offer;
  bubble.hidden = true;
  phraseEl.textContent = text;
  phraseEl.title = text;
  modelEl.textContent = "";
  copyBtn.hidden = true;
  answer = "";
  bodyEl.innerHTML = '<div class="thinking" aria-label="Thinking"><i></i><i></i><i></i></div>';
  card.hidden = false;
  placeAt(card, rect, "below");

  const id = ++requestId;
  let res;
  try {
    res = await window.booklet.explain({ text, context, title: bookTitle });
  } catch (e) {
    res = { ok: false, error: String(e.message || e) };
  }
  if (id !== requestId) return; /* closed, or a newer question took over */

  if (res.ok) {
    answer = res.answer;
    bodyEl.innerHTML = DOMPurify.sanitize(marked.parse(answer));
    modelEl.textContent = res.model || "";
    copyBtn.hidden = false;
  } else if (res.needsKey) {
    bodyEl.innerHTML = "";
    const p = document.createElement("p");
    p.textContent = res.error === "Explain needs an API key."
      ? "Explain sends the phrase and its paragraph to an AI model of your choice. Add an API key to start — OpenRouter has free models."
      : res.error;
    const btn = document.createElement("p");
    btn.innerHTML = '<button type="button" class="text-btn" data-open-settings>Open settings</button>';
    bodyEl.append(p, btn);
  } else {
    bodyEl.innerHTML = "";
    const p = document.createElement("p");
    p.className = "error-text";
    p.textContent = res.error || "Something went wrong.";
    bodyEl.append(p);
  }
  placeAt(card, rect, "below");
}

function placeAt(el, rect, prefer) {
  const gap = 8;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left = rect.left + (rect.width || 0) / 2 - w / 2;
  left = Math.max(8, Math.min(left, innerWidth - w - 8));
  const below = rect.bottom + gap;
  const above = rect.top - gap - h;
  let top;
  if (prefer === "above") top = above > 52 ? above : below;
  else top = below + h < innerHeight - 8 ? below : Math.max(52, above);
  top = Math.max(8, Math.min(top, innerHeight - h - 8));
  el.style.left = Math.round(left) + "px";
  el.style.top = Math.round(top) + "px";
}
