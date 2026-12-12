/* Booklet — the page: library, reader shell, reading options, settings. */
import "./styles.css";
import { openPdf } from "./readers/pdf.js";
import { openEpub } from "./readers/epub.js";
import { openMarkdown } from "./readers/markdown.js";
import {
  initExplain, offerExplain, hideBubble, explainEscape, setExplainBook, setExplainKey,
  isPanelOpen, openPanel, closePanel,
} from "./explain.js";

const api = window.booklet;
const $ = (id) => document.getElementById(id);

const libraryScreen = $("library");
const readerScreen = $("reader");
const view = $("view");
const statusEl = $("status");
const tocEl = $("toc");
const tocList = $("toc-list");
const findbar = $("findbar");
const findInput = $("find-input");
const findCount = $("find-count");
const prevBtn = $("prev-page");
const nextBtn = $("next-page");
const readingPanel = $("reading-panel");
const readingBtn = $("reading-btn");

const OPENERS = { pdf: openPdf, epub: openEpub, md: openMarkdown };
const KIND_LABEL = { pdf: "PDF", epub: "EPUB", md: "Markdown" };

let current = null;   /* { book, reader } */
let settings = null;
let opening = 0;

/* ---------------- theme & reading options ---------------- */

const darkQuery = matchMedia("(prefers-color-scheme: dark)");

function effectiveTheme(t = settings?.theme || "system") {
  return t === "system" ? (darkQuery.matches ? "dark" : "light") : t;
}

function applyTheme(t) {
  const name = effectiveTheme(t);
  document.documentElement.dataset.theme = name;
  current?.reader.setTheme(name);
}
darkQuery.addEventListener("change", () => applyTheme());

/* Markdown takes its type settings from these attributes; EPUB gets them
   through the reader, inside each chapter. */
function applyReading() {
  const r = settings.reading;
  Object.assign(view.dataset, { font: r.font, spacing: r.spacing, width: r.width, justify: r.justify ? "on" : "off" });
  current?.reader.setReading(r);
}

function saveSettingsQuietly(patch) {
  api.saveSettings(patch).then((s) => { settings = s; }).catch(console.error);
}

/* ---------------- titles ---------------- */

/* A book without a title in its metadata is named after its file. Files are
   often called "Author - Title (Publisher, 2001).pdf": read that shape. */
/* Metadata is often a tool's leftovers: authors like "MR2", titles like
   "untitled" or "Microsoft Word - draft.doc". The file name wins then. */
const junkAuthor = (a) => !a || a.trim().length < 3 || /\d/.test(a);
const junkTitle = (t) => !t || !t.trim()
  || /^(untitled|unknown|no title|title|document\s*\d*)$/i.test(t.trim())
  || /^microsoft (word|powerpoint|excel)\b/i.test(t)
  || /\.(docx?|pdf|rtf|odt|tex|indd|qxd)$/i.test(t.trim());

function bookName(it) {
  const file = (it.name || "").replace(/\.(pdf|epub|md|markdown)$/i, "");
  const tidy = (s) => s.replace(/\s*\([^)]*\b(1[5-9]|20)\d\d\b[^)]*\)\s*$/, "").trim();
  const m = /^(.{2,60}?)\s+-\s+(.+)$/.exec(file);
  const fromFile = m && !/\d/.test(m[1]) ? m[1].trim() : null;
  const author = junkAuthor(it.author) ? fromFile : it.author;
  if (!junkTitle(it.title)) return { title: it.title, author };
  if (fromFile) return { title: tidy(m[2]), author };
  return { title: tidy(file) || file, author };
}

/* ---------------- library ---------------- */

const notice = $("notice");
let noticeFor = null;   /* the library path the notice is about */

function showNotice({ message, code, path, known }) {
  $("notice-text").textContent = message;
  noticeFor = known ? path : null;
  $("notice-locate").hidden = !(known && code === "missing");
  $("notice-forget").hidden = !known;
  notice.hidden = false;
}
function hideNotice() { notice.hidden = true; noticeFor = null; }

$("notice-close").addEventListener("click", hideNotice);
$("notice-locate").addEventListener("click", () => {
  const p = noticeFor;
  if (p) openBook(() => api.locate(p), { keepNotice: true });
});
$("notice-forget").addEventListener("click", async () => {
  if (!noticeFor) return;
  await api.forget(noticeFor);
  hideNotice();
  renderLibrary();
});

async function showLibrary() {
  closeBook();
  readerScreen.hidden = true;
  libraryScreen.hidden = false;
  api.setTitle("");
  await renderLibrary();
}

const PALETTE = ["#7b2d26", "#23395b", "#2e4a3a", "#8a5a14", "#4f3456", "#3d4a55", "#6b3a2a", "#2c4f52"];

function coverEl(it, title) {
  const c = document.createElement("span");
  c.className = "cover";
  if (it.cover) {
    const img = document.createElement("img");
    img.src = it.cover;
    img.alt = "";
    img.draggable = false;
    c.append(img);
  } else {
    /* No cover in the book: set one in type, in a colour of its own. */
    let h = 0;
    for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    c.classList.add("gen");
    c.style.setProperty("--c", PALETTE[h % PALETTE.length]);
    const face = document.createElement("span");
    face.className = "gen-face";
    const t = document.createElement("span");
    t.className = "gen-title";
    t.textContent = title;
    /* Shrink so the longest word fits a line instead of breaking mid-word. */
    const longest = Math.max(...title.split(/\s+/).map((w) => w.length));
    t.style.setProperty("--ts", Math.min(12, 74 / (longest * 0.62)).toFixed(2) + "cqi");
    const k = document.createElement("span");
    k.className = "gen-kind";
    k.textContent = KIND_LABEL[it.kind] || "";
    face.append(t, k);
    c.append(face);
  }
  return c;
}

function progressText(p) {
  if (typeof p !== "number" || p <= 0) return "New";
  if (p >= 0.995) return "Finished";
  return Math.max(1, Math.round(p * 100)) + "%";
}

function progressBar(p) {
  const bar = document.createElement("span");
  bar.className = "bar";
  const fill = document.createElement("i");
  fill.style.width = (typeof p === "number" ? Math.round(p * 100) : 0) + "%";
  bar.append(fill);
  if (!(typeof p === "number" && p > 0)) bar.style.visibility = "hidden";
  return bar;
}

const missingFailure = (it) => ({
  code: "missing",
  path: it.path,
  known: true,
  message: `Can't find “${it.name}”. It may have been moved, renamed or deleted.`,
});

function openFromLibrary(it) {
  if (it.missing) { showNotice(missingFailure(it)); return; }
  openBook(() => api.openPath(it.path));
}

async function renderLibrary() {
  const items = await api.recent();
  const has = items.length > 0;
  $("welcome").hidden = has;
  $("open-btn").hidden = !has;
  $("current").hidden = !has;
  $("shelf").hidden = items.length < 2;

  const names = items.map(bookName);
  const seen = new Map();
  for (const n of names) seen.set(n.title, (seen.get(n.title) || 0) + 1);
  /* Two books with the same title: tell them apart by file name. */
  const sub = (it, n) => (seen.get(n.title) > 1 ? it.name : n.author || "");

  if (has) drawHero(items[0], names[0], sub(items[0], names[0]));
  $("shelf-list").replaceChildren(...items.slice(1).map((it, i) => drawBook(it, names[i + 1], sub(it, names[i + 1]))));
}

function drawHero(it, name, subtitle) {
  const hero = $("current");
  hero.replaceChildren();
  hero.classList.toggle("missing", Boolean(it.missing));

  const cover = coverEl(it, name.title);
  cover.title = it.path;
  cover.addEventListener("click", () => openFromLibrary(it));

  const text = document.createElement("div");
  const kicker = document.createElement("p");
  kicker.className = "hero-kicker";
  kicker.textContent = it.missing ? "File not found" : typeof it.progress === "number" && it.progress > 0 ? "Continue reading" : "Last opened";
  if (it.missing) kicker.classList.add("missing-note");
  const title = document.createElement("h2");
  title.className = "hero-title";
  title.textContent = name.title;
  title.title = name.title;
  text.append(kicker, title);
  if (subtitle) {
    const a = document.createElement("p");
    a.className = "hero-author";
    a.textContent = subtitle;
    text.append(a);
  }
  if (typeof it.progress === "number" && it.progress > 0) {
    const row = document.createElement("div");
    row.className = "hero-progress";
    row.append(progressBar(it.progress), progressText(it.progress));
    text.append(row);
  }
  const where = document.createElement("p");
  where.className = "hero-where";
  if (!it.progress) where.style.marginTop = "18px";
  if (it.where && !it.missing) where.append(Object.assign(document.createElement("span"), { textContent: it.where }));
  if (it.openedAt) where.append(Object.assign(document.createElement("span"), { textContent: "Opened " + relativeTime(it.openedAt) }));
  text.append(where);

  const actions = document.createElement("div");
  actions.className = "hero-actions";
  if (it.missing) {
    const locate = Object.assign(document.createElement("button"), { type: "button", className: "primary", textContent: "Find it…" });
    locate.addEventListener("click", () => openBook(() => api.locate(it.path)));
    const forget = Object.assign(document.createElement("button"), { type: "button", className: "text-btn", textContent: "Remove from list" });
    forget.addEventListener("click", async () => { await api.forget(it.path); renderLibrary(); });
    actions.append(locate, forget);
  } else {
    const resume = Object.assign(document.createElement("button"), {
      type: "button",
      className: "primary",
      textContent: typeof it.progress === "number" && it.progress > 0 ? "Resume reading" : "Open",
    });
    resume.addEventListener("click", () => openFromLibrary(it));
    actions.append(resume);
  }
  text.append(actions);
  hero.append(cover, text);
}

function drawBook(it, name, subtitle) {
  const li = document.createElement("li");
  li.className = "book" + (it.missing ? " missing" : "");

  const open = document.createElement("button");
  open.type = "button";
  open.className = "book-open";
  open.title = it.path;
  open.addEventListener("click", () => openFromLibrary(it));

  const title = document.createElement("span");
  title.className = "book-title";
  title.textContent = name.title;
  open.append(coverEl(it, name.title), progressBar(it.progress), title);
  if (subtitle) {
    const s = document.createElement("span");
    s.className = "book-sub";
    s.textContent = subtitle;
    open.append(s);
  }
  const meta = document.createElement("span");
  meta.className = "book-meta";
  const left = document.createElement("span");
  if (it.missing) { left.textContent = "File not found"; left.className = "missing-note"; }
  else left.textContent = progressText(it.progress);
  const right = document.createElement("span");
  right.textContent = it.openedAt ? relativeTime(it.openedAt) : "";
  meta.append(left, right);
  open.append(meta);

  const forget = document.createElement("button");
  forget.className = "icon-btn small book-remove";
  forget.type = "button";
  forget.title = "Remove from list";
  forget.setAttribute("aria-label", `Remove “${name.title}” from the list`);
  forget.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  forget.addEventListener("click", async (e) => {
    e.stopPropagation();
    await api.forget(it.path);
    renderLibrary();
  });

  li.append(open, forget);
  return li;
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

async function openBook(load, { keepNotice = false } = {}) {
  const ticket = ++opening;
  if (!keepNotice) hideNotice();
  let book;
  try {
    book = await load();
  } catch (e) {
    showNotice({ message: cleanError(e) });
    return;
  }
  if (!book || ticket !== opening) return;
  if (book.failed) {
    showNotice(book);
    if (!libraryScreen.hidden) renderLibrary();
    return;
  }
  hideNotice();

  closeBook();
  libraryScreen.hidden = true;
  readerScreen.hidden = false;
  const named = bookName({ name: book.name, title: book.title });
  $("book-title").textContent = named.title;
  statusEl.textContent = "";

  try {
    const reader = await OPENERS[book.kind](view, book, readerContext(book));
    if (ticket !== opening) { reader.destroy(); return; }
    current = { book, reader };
    statusEl.title = reader.jumpInfo?.().unit === "percent" ? "Go to a percentage (Ctrl+G)" : "Go to page (Ctrl+G)";
    const title = junkTitle(reader.title) ? named.title : reader.title;
    $("book-title").textContent = title;
    api.setTitle(title);
    setExplainBook({ path: book.path, title });
    prevBtn.hidden = nextBtn.hidden = !reader.pagedKeys;
    reader.focus();
    savePositionNow();
    rememberBookInfo(book, reader);
  } catch (e) {
    console.error(e);
    view.replaceChildren();
    await showLibrary();
    showNotice({
      message: `Couldn't open “${book.name}”: ${book.kind === "pdf" && /password/i.test(e.message) ? "it is password-protected." : "the file may be damaged."}`,
    });
  }
}

/* Author and a small cover for the library, once, after the book is showing. */
function rememberBookInfo(book, reader) {
  setTimeout(async () => {
    if (current?.reader !== reader) return;
    const info = { author: reader.author || "" };
    if (!book.hasCover) info.cover = await reader.cover().catch(() => null);
    if (info.author || info.cover) api.saveBookInfo(book.path, info).catch(() => {});
  }, 1200);
}

function closeBook() {
  hideBubble();
  closeGoto(false);
  closeFind();
  closeToc();
  closeReading();
  if (current) {
    savePositionNow();
    try { current.reader.destroy(); } catch (e) { console.error(e); }
    current = null;
  }
  closePanel();
  setExplainBook(null);
  view.replaceChildren();
  prevBtn.hidden = nextBtn.hidden = true;
}

function cleanError(e) {
  return String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

/* What each reader can call back into. */
function readerContext(book) {
  const mine = () => current?.book === book || !current;
  return {
    theme: () => effectiveTheme(),
    reading: () => settings.reading,
    onSelect: (sel) => offerExplain(sel),
    onClearSelection: () => hideBubble(),
    onBookPointer: () => closeReading(),
    onStatus: (s) => { if (mine()) statusEl.textContent = s; },
    onPosition: () => schedulePositionSave(),
    onSize: () => { if (current?.book === book) syncSize(); },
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
    api.savePosition(current.book.path, position, progress, current.reader.title, current.reader.where() || "");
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
    a.textContent = (it.label || "Untitled").replace(/\s--\s/g, " — ");
    if (it.depth > 1) a.style.paddingLeft = 12 + (it.depth - 1) * 14 + "px";
    a.addEventListener("click", (e) => {
      e.preventDefault();
      it.go();
      if (innerWidth <= 900) closeToc();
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
  closeReading();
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

/* ---------------- go to page ---------------- */

/* The page counter in the toolbar turns into a box: type a page (or, in a book
   without pages, a percentage) and press Enter. */
const gotoForm = $("goto");
const gotoInput = $("goto-input");

function openGoto() {
  if (!current?.reader.jumpInfo) return;
  closeReading();
  const { value, suffix, unit } = current.reader.jumpInfo();
  $("goto-suffix").textContent = suffix;
  gotoInput.value = value;
  gotoInput.classList.remove("invalid");
  gotoInput.setAttribute("aria-label", unit === "percent" ? "Go to percentage" : "Go to page");
  const digits = (suffix.match(/\d+(?!.*\d)/) || [""])[0].length;
  gotoInput.style.setProperty("--chars", Math.max(2, digits, value.length));
  statusEl.hidden = true;
  gotoForm.hidden = false;
  gotoInput.focus();
  gotoInput.select();
}

function closeGoto(refocus = true) {
  if (gotoForm.hidden) return;
  gotoForm.hidden = true;
  statusEl.hidden = false;
  if (refocus) current?.reader.focus();
}

gotoForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (current?.reader.jumpTo(gotoInput.value)) closeGoto();
  else { gotoInput.classList.add("invalid"); gotoInput.select(); }
});
gotoInput.addEventListener("input", () => gotoInput.classList.remove("invalid"));
gotoInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeGoto(); }
});
gotoInput.addEventListener("blur", () => closeGoto(false));
statusEl.addEventListener("click", openGoto);

/* ---------------- reading options (Aa) ---------------- */

function openReading() {
  if (!current) return;
  closeFind();
  readingPanel.dataset.kind = current.book.kind;
  $("size-label").textContent = current.book.kind === "pdf" ? "Zoom" : "Text size";
  syncReading();
  readingPanel.hidden = false;
  readingBtn.classList.add("active");
  readingBtn.setAttribute("aria-expanded", "true");
}

function closeReading() {
  if (readingPanel.hidden) return;
  /* Hand the keyboard back to the book: a switch left focused in the hidden
     panel would keep page-turn keys and shortcuts from reaching the reader. */
  if (readingPanel.contains(document.activeElement)) {
    document.activeElement.blur();
    current?.reader.focus();
  }
  readingPanel.hidden = true;
  readingBtn.classList.remove("active");
  readingBtn.setAttribute("aria-expanded", "false");
}

function syncReading() {
  const r = settings.reading;
  for (const seg of readingPanel.querySelectorAll(".seg")) {
    for (const b of seg.children) b.setAttribute("aria-checked", String(b.dataset.value === r[seg.dataset.pref]));
  }
  $("opt-justify").checked = r.justify;
  for (const sw of readingPanel.querySelectorAll(".swatch")) sw.setAttribute("aria-checked", String(sw.dataset.theme === settings.theme));
  syncSize();
}

function syncSize() {
  const s = current?.reader.size();
  if (!s) return;
  $("size-value").textContent = s.label;
  $("size-down").disabled = !s.smaller;
  $("size-up").disabled = !s.larger;
  $("size-fit").setAttribute("aria-pressed", String(s.fit));
}

readingBtn.addEventListener("click", () => (readingPanel.hidden ? openReading() : closeReading()));
$("size-down").addEventListener("click", () => current?.reader.zoom(-1));
$("size-up").addEventListener("click", () => current?.reader.zoom(1));
$("size-fit").addEventListener("click", () => current?.reader.zoom(0));
for (const seg of readingPanel.querySelectorAll(".seg")) {
  seg.addEventListener("click", (e) => {
    const b = e.target.closest(".seg-btn");
    if (!b || settings.reading[seg.dataset.pref] === b.dataset.value) return;
    settings.reading = { ...settings.reading, [seg.dataset.pref]: b.dataset.value };
    syncReading();
    applyReading();
    saveSettingsQuietly({ reading: settings.reading });
  });
}
$("opt-justify").addEventListener("change", (e) => {
  settings.reading = { ...settings.reading, justify: e.target.checked };
  applyReading();
  saveSettingsQuietly({ reading: settings.reading });
});
for (const sw of readingPanel.querySelectorAll(".swatch")) {
  sw.addEventListener("click", () => {
    settings.theme = sw.dataset.theme;
    syncReading();
    applyTheme();
    saveSettingsQuietly({ theme: settings.theme });
  });
}
$("reading-settings").addEventListener("click", () => { closeReading(); openSettings(); });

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
  hideBubble();
  closeReading();
  dlg.returnValue = "";
  const s = settings;
  setTheme.value = s.theme;
  setProvider.replaceChildren(...Object.entries(s.providers).map(([id, p]) => new Option(p.label, id)));
  setProvider.value = s.provider;
  setKey.value = "";
  clearKey = false;
  setModel.value = s.model;
  $("advanced").open = Boolean(s.model);
  setLang.value = s.lang === "auto" ? "" : s.lang;
  testStatus.textContent = "";
  testStatus.className = "";
  refreshKeyUi();
  dlg.showModal();
  /* Without a key, the key is what you came for. */
  (s.hasKey ? dlg.querySelector("h2") : setKey).focus?.();
}
dlg.querySelector("h2").tabIndex = -1;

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
setTheme.addEventListener("change", () => applyTheme(setTheme.value)); /* preview immediately */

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
  setExplainKey(settings.hasKey);
});
dlg.addEventListener("cancel", () => { dlg.returnValue = "cancel"; });

/* ---------------- keyboard ---------------- */

function handleKey(e) {
  if (dlg.open) return;
  /* Only text entry counts as typing; a focused switch or checkbox doesn't. */
  const typing = e.target instanceof HTMLElement && e.target.matches("input:not([type=checkbox]):not([type=radio]), textarea, select");
  const mod = e.ctrlKey || e.metaKey;

  if (e.key === "Escape") {
    if (explainEscape()) return;
    if (!readingPanel.hidden) { closeReading(); return; }
    if (!findbar.hidden) { closeFind(); return; }
    if (isPanelOpen()) { closePanel(); return; }
    if (!tocEl.hidden) { closeToc(); return; }
    if (!notice.hidden) { hideNotice(); return; }
    if (current) showLibrary();
    return;
  }
  if (typing || !current) return;
  /* Menu accelerators reach us through the main process; these cover keys
     pressed inside an EPUB chapter (an iframe the menu can't see). */
  if (mod && e.key.toLowerCase() === "f") { e.preventDefault?.(); openFind(); return; }
  if (mod && e.key.toLowerCase() === "e") { e.preventDefault?.(); isPanelOpen() ? closePanel() : openPanel(); return; }
  if (mod && e.key.toLowerCase() === "g") { e.preventDefault?.(); openGoto(); return; }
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

/* A click anywhere else closes the reading options. */
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#reading-panel, #reading-btn")) closeReading();
});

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
    case "goto": openGoto(); break;
    case "explain": if (current) (isPanelOpen() ? closePanel() : openPanel()); break;
    case "reading": readingPanel.hidden ? openReading() : closeReading(); break;
    case "zoom-in": current?.reader.zoom(1); break;
    case "zoom-out": current?.reader.zoom(-1); break;
    case "zoom-reset": current?.reader.zoom(0); break;
  }
});

$("open-btn").addEventListener("click", pickBook);
$("welcome-open").addEventListener("click", pickBook);
$("back-btn").addEventListener("click", showLibrary);
$("toc-btn").addEventListener("click", toggleToc);
$("find-btn").addEventListener("click", () => (findbar.hidden ? openFind() : closeFind()));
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
  applyReading();
  initExplain({
    openSettings,
    reader: () => current?.reader || null,
    layoutChanged: () => {},
  });
  setExplainKey(settings.hasKey);
  const pending = await api.pendingBook();
  if (pending) openBook(() => api.openPath(pending));
  else await renderLibrary();
})();
