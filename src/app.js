/* Booklet — the page: library, reader shell, settings. */
import "./styles.css";
import { openPdf } from "./readers/pdf.js";
import { openEpub } from "./readers/epub.js";
import { openMarkdown } from "./readers/markdown.js";
import { initExplain, offerExplain, hideExplain, explainEscape, setExplainBook } from "./explain.js";

const api = window.booklet;
const $ = (id) => document.getElementById(id);

const libraryScreen = $("library");
const readerScreen = $("reader");
const view = $("view");
const errorEl = $("error");
const statusEl = $("status");
const tocEl = $("toc");
const tocList = $("toc-list");
const findbar = $("findbar");
const findInput = $("find-input");
const findCount = $("find-count");
const prevBtn = $("prev-page");
const nextBtn = $("next-page");

const OPENERS = { pdf: openPdf, epub: openEpub, md: openMarkdown };

let current = null;   /* { book, reader } */
let settings = null;
let opening = 0;

/* ---------------- theme ---------------- */

const darkQuery = matchMedia("(prefers-color-scheme: dark)");

function effectiveTheme() {
  const t = settings?.theme || "system";
  return t === "system" ? (darkQuery.matches ? "dark" : "light") : t;
}

function applyTheme() {
  const t = effectiveTheme();
  document.documentElement.dataset.theme = t;
  current?.reader.setTheme(t);
}
darkQuery.addEventListener("change", applyTheme);

/* ---------------- library ---------------- */

function showError(msg) {
  errorEl.textContent = msg;
  errorEl.hidden = !msg;
}

async function showLibrary() {
  closeBook();
  readerScreen.hidden = true;
  libraryScreen.hidden = false;
  api.setTitle("");
  await renderRecent();
}

async function renderRecent() {
  const items = await api.recent();
  const list = $("recent-list");
  list.replaceChildren();
  $("recent").hidden = items.length === 0;
  for (const it of items) {
    const kind = /\.pdf$/i.test(it.name) ? "pdf" : /\.epub$/i.test(it.name) ? "epub" : "md";
    const li = document.createElement("li");
    li.className = "recent-item";
    li.tabIndex = 0;
    li.title = it.path;

    const badge = document.createElement("span");
    badge.className = `recent-kind ${kind}`;
    badge.textContent = kind.toUpperCase();

    const text = document.createElement("div");
    text.className = "recent-text";
    const name = document.createElement("div");
    name.className = "recent-name";
    name.textContent = it.title || it.name.replace(/\.(pdf|epub|md|markdown)$/i, "");
    const meta = document.createElement("div");
    meta.className = "recent-meta";
    if (typeof it.progress === "number") {
      const bar = document.createElement("span");
      bar.className = "progress";
      const fill = document.createElement("i");
      fill.style.width = Math.round(it.progress * 100) + "%";
      bar.appendChild(fill);
      meta.append(bar, `${Math.round(it.progress * 100)}%`);
    }
    if (it.openedAt) meta.append(` · ${relativeTime(it.openedAt)}`);
    text.append(name, meta);

    const forget = document.createElement("button");
    forget.className = "icon-btn small recent-forget";
    forget.type = "button";
    forget.title = "Remove from list";
    forget.setAttribute("aria-label", "Remove from list");
    forget.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    forget.addEventListener("click", async (e) => {
      e.stopPropagation();
      await api.forget(it.path);
      renderRecent();
    });

    li.append(badge, text, forget);
    const open = () => openBook(() => api.openPath(it.path));
    li.addEventListener("click", open);
    li.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
    list.appendChild(li);
  }
}

function relativeTime(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  if (d < 7) return d === 1 ? "yesterday" : `${d} days ago`;
  return new Date(t).toLocaleDateString();
}

/* ---------------- opening & closing ---------------- */

async function openBook(load) {
  const ticket = ++opening;
  showError("");
  let book;
  try {
    book = await load();
  } catch (e) {
    showError(cleanError(e));
    return;
  }
  if (!book || ticket !== opening) return;

  closeBook();
  libraryScreen.hidden = true;
  readerScreen.hidden = false;
  $("book-title").textContent = book.name;
  statusEl.textContent = "";

  try {
    const reader = await OPENERS[book.kind](view, book, readerContext(book));
    if (ticket !== opening) { reader.destroy(); return; }
    current = { book, reader };
    const title = reader.title || book.name;
    $("book-title").textContent = title;
    api.setTitle(title);
    setExplainBook(title);
    prevBtn.hidden = nextBtn.hidden = !reader.pagedKeys;
    reader.focus();
    savePositionNow();
  } catch (e) {
    console.error(e);
    view.replaceChildren();
    await showLibrary();
    showError(`Couldn't open "${book.name}" — ${book.kind === "pdf" && /password/i.test(e.message) ? "it is password-protected." : "the file may be damaged."}`);
  }
}

function closeBook() {
  hideExplain();
  closeFind();
  closeToc();
  if (current) {
    savePositionNow();
    try { current.reader.destroy(); } catch (e) { console.error(e); }
    current = null;
  }
  view.replaceChildren();
  prevBtn.hidden = nextBtn.hidden = true;
}

function cleanError(e) {
  return String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

/* What each reader can call back into. */
function readerContext(book) {
  return {
    theme: effectiveTheme,
    onSelect: (sel) => offerExplain(sel),
    onClearSelection: () => hideExplain(),
    onStatus: (s) => { if (current?.book === book || !current) statusEl.textContent = s; },
    onPosition: () => schedulePositionSave(),
    onFindCount: (cur, total) => {
      findCount.textContent = cur === null ? "…" : total ? `${cur} / ${total}` : findInput.value ? "No results" : "";
    },
    onKey: (e) => handleKey(e),
    openExternal: (url) => api.openExternal(url),
  };
}

/* Reading position: saved shortly after the reader settles, and on close. */
let saveTimer = 0;
function schedulePositionSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(savePositionNow, 800);
}
function savePositionNow() {
  clearTimeout(saveTimer);
  if (!current) return;
  try {
    const { position, progress } = current.reader.position();
    api.savePosition(current.book.path, position, progress, current.reader.title);
  } catch (e) { console.error(e); }
}
addEventListener("beforeunload", savePositionNow);

/* ---------------- contents ---------------- */

async function toggleToc() {
  if (!current) return;
  if (!tocEl.hidden) { closeToc(); return; }
  const items = await current.reader.toc();
  tocList.replaceChildren(buildToc(items));
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "This book has no table of contents.";
    tocList.replaceChildren(li);
  }
  tocEl.hidden = false;
  $("toc-btn").classList.add("active");
}

function buildToc(items) {
  const frag = document.createDocumentFragment();
  for (const it of items) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = "#";
    a.textContent = it.label || "Untitled";
    if (it.depth > 1) a.style.paddingLeft = 12 + (it.depth - 1) * 14 + "px";
    a.addEventListener("click", (e) => {
      e.preventDefault();
      it.go();
      if (innerWidth < 800) closeToc();
    });
    li.appendChild(a);
    if (it.children?.length) {
      const ol = document.createElement("ol");
      ol.appendChild(buildToc(it.children));
      li.appendChild(ol);
    }
    frag.appendChild(li);
  }
  return frag;
}

function closeToc() {
  tocEl.hidden = true;
  $("toc-btn").classList.remove("active");
}

/* ---------------- find ---------------- */

function openFind() {
  if (!current) return;
  findbar.hidden = false;
  findInput.select();
  findInput.focus();
}

function closeFind() {
  if (findbar.hidden) return;
  findbar.hidden = true;
  findCount.textContent = "";
  current?.reader.clearFind();
  current?.reader.focus();
}

function runFind(previous) {
  const q = findInput.value.trim();
  if (!q || !current) { findCount.textContent = ""; current?.reader.clearFind(); return; }
  current.reader.find(q, { previous });
}

let findTimer = 0;
findInput.addEventListener("input", () => {
  clearTimeout(findTimer);
  /* PDF and Markdown search instantly; EPUB walks the whole book, so wait for Enter. */
  if (current?.book.kind !== "epub") findTimer = setTimeout(() => runFind(false), 200);
});
findInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); runFind(e.shiftKey); }
  else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
});
$("find-next").addEventListener("click", () => runFind(false));
$("find-prev").addEventListener("click", () => runFind(true));
$("find-close").addEventListener("click", closeFind);

/* ---------------- settings ---------------- */

const dlg = $("settings");
const setTheme = $("set-theme");
const setProvider = $("set-provider");
const setKey = $("set-key");
const setKeyClear = $("set-key-clear");
const setModel = $("set-model");
const setLang = $("set-lang");
const keyNote = $("key-note");
const testStatus = $("set-test-status");
let clearKey = false;

function openSettings() {
  hideExplain();
  dlg.returnValue = "";
  const s = settings;
  setTheme.value = s.theme;
  setProvider.replaceChildren(...Object.entries(s.providers).map(([id, p]) => new Option(p.label, id)));
  setProvider.value = s.provider;
  setKey.value = "";
  clearKey = false;
  setModel.value = s.model;
  setLang.value = s.lang === "auto" ? "" : s.lang;
  testStatus.textContent = "";
  testStatus.className = "";
  refreshKeyUi();
  dlg.showModal();
}

function refreshKeyUi() {
  const p = settings.providers[setProvider.value];
  setModel.placeholder = p.defaultModel;
  const has = settings.hasKey && !clearKey;
  setKey.placeholder = has ? "•••••••• saved — paste to replace" : "Paste your API key";
  setKeyClear.hidden = !has;
  keyNote.replaceChildren();
  keyNote.append(has
    ? (settings.keyEncrypted ? "Stored encrypted on this computer. " : "Stored on this computer. ")
    : "Stays on this computer; only sent to the provider. ");
  const a = document.createElement("a");
  a.href = p.keyUrl;
  a.textContent = `Get a ${p.label} key`;
  a.addEventListener("click", (e) => { e.preventDefault(); api.openExternal(p.keyUrl); });
  keyNote.append(a);
}

setProvider.addEventListener("change", refreshKeyUi);
setKeyClear.addEventListener("click", () => { clearKey = true; setKey.value = ""; refreshKeyUi(); });
setTheme.addEventListener("change", () => {
  /* preview immediately */
  const t = setTheme.value === "system" ? (darkQuery.matches ? "dark" : "light") : setTheme.value;
  document.documentElement.dataset.theme = t;
  current?.reader.setTheme(t);
});

$("set-test").addEventListener("click", async () => {
  testStatus.textContent = "Testing…";
  testStatus.className = "";
  const res = await api.testKey({
    provider: setProvider.value,
    model: setModel.value.trim(),
    key: clearKey ? "" : setKey.value.trim(),
  }).catch((e) => ({ ok: false, error: cleanError(e) }));
  testStatus.textContent = res.ok ? `Works — ${res.model}` : res.error;
  testStatus.className = res.ok ? "good" : "bad";
});

$("set-cancel").addEventListener("click", () => dlg.close("cancel"));
/* Closed without saving → undo the theme preview. */
dlg.addEventListener("close", () => { if (dlg.returnValue !== "saved") applyTheme(); });
$("settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  settings = await api.saveSettings({
    theme: setTheme.value,
    provider: setProvider.value,
    model: setModel.value,
    lang: setLang.value.trim() || "auto",
    key: setKey.value,
    clearKey,
  });
  dlg.close("saved");
  applyTheme();
});
dlg.addEventListener("cancel", () => { dlg.returnValue = "cancel"; });

/* ---------------- keyboard ---------------- */

function handleKey(e) {
  if (dlg.open) return;
  const typing = e.target instanceof HTMLElement && e.target.matches("input, textarea, select");
  const mod = e.ctrlKey || e.metaKey;

  if (e.key === "Escape") {
    if (explainEscape()) return;
    if (!findbar.hidden) { closeFind(); return; }
    if (!tocEl.hidden) { closeToc(); return; }
    if (current) showLibrary();
    return;
  }
  if (typing || !current) return;
  /* Menu accelerators reach us through the main process; these cover keys
     pressed inside an EPUB chapter (an iframe the menu can't see). */
  if (mod && e.key.toLowerCase() === "f") { e.preventDefault?.(); openFind(); return; }
  if (mod) return;

  const r = current.reader;
  if (e.key === "PageDown" || (r.pagedKeys && (e.key === "ArrowRight" || e.key === " " || e.key === "ArrowDown"))) {
    e.preventDefault?.(); r.next();
  } else if (e.key === "PageUp" || (r.pagedKeys && (e.key === "ArrowLeft" || e.key === "ArrowUp"))) {
    e.preventDefault?.(); r.prev();
  } else if (!r.pagedKeys && (e.key === "ArrowRight" || e.key === "ArrowLeft") && current.book.kind === "pdf") {
    e.preventDefault?.(); e.key === "ArrowRight" ? r.next() : r.prev();
  }
}
addEventListener("keydown", handleKey);

/* Ctrl + wheel zooms the book, not the whole window. */
addEventListener("wheel", (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  current?.reader.zoom(e.deltaY < 0 ? 1 : -1);
}, { passive: false });

/* ---------------- menu & buttons ---------------- */

function pickBook() { openBook(() => api.pickBook()); }

api.onMenu((cmd) => {
  if (dlg.open && cmd !== "settings") return;
  switch (cmd) {
    case "open": pickBook(); break;
    case "close": if (current) showLibrary(); break;
    case "settings": if (!dlg.open) openSettings(); break;
    case "find": openFind(); break;
    case "toc": toggleToc(); break;
    case "zoom-in": current?.reader.zoom(1); break;
    case "zoom-out": current?.reader.zoom(-1); break;
    case "zoom-reset": current?.reader.zoom(0); break;
  }
});

$("open-btn").addEventListener("click", pickBook);
$("back-btn").addEventListener("click", showLibrary);
$("toc-btn").addEventListener("click", toggleToc);
$("find-btn").addEventListener("click", () => (findbar.hidden ? openFind() : closeFind()));
$("zoom-in").addEventListener("click", () => current?.reader.zoom(1));
$("zoom-out").addEventListener("click", () => current?.reader.zoom(-1));
$("settings-btn").addEventListener("click", openSettings);
$("library-settings").addEventListener("click", openSettings);
prevBtn.addEventListener("click", () => current?.reader.prev());
nextBtn.addEventListener("click", () => current?.reader.next());

/* ---------------- drag & drop ---------------- */

const overlay = $("drop-overlay");
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");

addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  overlay.hidden = false;
});
addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener("dragleave", () => {
  if (--dragDepth <= 0) { dragDepth = 0; overlay.hidden = true; }
});
addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  overlay.hidden = true;
  const file = e.dataTransfer?.files?.[0];
  if (file) openBook(() => api.openDropped(file));
});

/* ---------------- start ---------------- */

api.onOpenRequest((p) => openBook(() => api.openPath(p)));

(async () => {
  settings = await api.getSettings();
  applyTheme();
  initExplain({ onOpenSettings: openSettings });
  const pending = await api.pendingBook();
  if (pending) openBook(() => api.openPath(pending));
  else await renderRecent();
})();
