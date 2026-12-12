/* Markdown — a typeset page: sanitized HTML, highlighted code, find via the
   CSS Custom Highlight API (no DOM rewriting). */
import { marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";

const SCALES = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5, 1.75];

export async function openMarkdown(view, book, ctx) {
  const text = new TextDecoder().decode(book.data);
  const scroller = document.createElement("div");
  scroller.className = "md-scroller";
  scroller.tabIndex = 0;
  const body = document.createElement("article");
  body.className = "md-body";
  /* Images and links pointing at the local disk or the web aren't loaded (CSP);
     the text is what matters. */
  body.innerHTML = DOMPurify.sanitize(marked.parse(text, { gfm: true }), { FORBID_TAGS: ["style", "form"] });
  body.querySelectorAll("pre code").forEach((el) => {
    try { hljs.highlightElement(el); } catch { /* leave plain */ }
  });
  scroller.appendChild(body);
  view.appendChild(scroller);

  const headings = [...body.querySelectorAll("h1, h2, h3, h4")];
  headings.forEach((h, i) => { h.id ||= "h-" + i; });
  const title = body.querySelector("h1")?.textContent.trim() || null;

  let scaleIdx = SCALES.indexOf(book.position?.scale) >= 0 ? SCALES.indexOf(book.position.scale) : 2;
  const applyScale = () => body.style.setProperty("--text-scale", SCALES[scaleIdx]);
  applyScale();

  /* Links: in-page anchors scroll, web links open in the browser. */
  body.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href");
    if (href.startsWith("#")) {
      const target = body.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`);
      target?.scrollIntoView({ block: "start" });
    } else if (/^(https?|mailto):/i.test(href)) {
      ctx.openExternal(href);
    }
  });

  const progress = () => {
    const max = scroller.scrollHeight - scroller.clientHeight;
    return max > 0 ? scroller.scrollTop / max : 1;
  };
  let raf = 0;
  scroller.addEventListener("scroll", () => {
    ctx.onClearSelection();
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      ctx.onStatus(`${Math.round(progress() * 100)}%`);
      ctx.onPosition();
    });
  }, { passive: true });

  const offerSelection = () => {
    const sel = document.getSelection();
    const t = sel ? String(sel).trim() : "";
    if (!t || !sel.rangeCount || !body.contains(sel.anchorNode)) return;
    const range = sel.getRangeAt(0);
    ctx.onSelect({ text: t, context: blockText(range.startContainer), rect: range.getBoundingClientRect(), anchor: { range: range.cloneRange() } });
  };
  scroller.addEventListener("pointerup", () => setTimeout(offerSelection, 0));
  scroller.addEventListener("keyup", (e) => { if (e.shiftKey) offerSelection(); });

  /* restore */
  requestAnimationFrame(() => {
    const p = book.position?.scroll;
    if (typeof p === "number") scroller.scrollTop = p * (scroller.scrollHeight - scroller.clientHeight);
    ctx.onStatus(`${Math.round(progress() * 100)}%`);
  });

  /* Find */
  let find = { query: "", ranges: [], idx: -1 };
  const clearHighlights = () => {
    CSS.highlights.delete("booklet-find");
    CSS.highlights.delete("booklet-find-current");
  };

  return {
    title,
    author: null,
    focus: () => scroller.focus({ preventScroll: true }),
    next: () => scroller.scrollBy({ top: scroller.clientHeight * 0.9, behavior: "smooth" }),
    prev: () => scroller.scrollBy({ top: -scroller.clientHeight * 0.9, behavior: "smooth" }),
    pagedKeys: false,
    zoom(dir) {
      const anchor = progress();
      scaleIdx = dir === 0 ? 2 : Math.max(0, Math.min(SCALES.length - 1, scaleIdx + dir));
      applyScale();
      scroller.scrollTop = anchor * (scroller.scrollHeight - scroller.clientHeight);
      ctx.onPosition();
      ctx.onSize();
    },
    size: () => ({
      label: Math.round(SCALES[scaleIdx] * 100) + "%",
      fit: false,
      smaller: scaleIdx > 0,
      larger: scaleIdx < SCALES.length - 1,
    }),
    /* Type settings live in CSS (data attributes on the view); keep the
       reading position while the text re-flows. */
    setReading() {
      const at = progress();
      requestAnimationFrame(() => { scroller.scrollTop = at * (scroller.scrollHeight - scroller.clientHeight); });
    },
    /* The section you're in: the last heading above the top of the window. */
    where() {
      const top = scroller.getBoundingClientRect().top + 8;
      let label = "";
      for (const h of headings) {
        if (h.getBoundingClientRect().top > top) break;
        label = h.textContent.trim();
      }
      return label;
    },
    keepInView(anchor) {
      const r = anchor?.range?.getBoundingClientRect();
      if (!r) return;
      const host = scroller.getBoundingClientRect();
      if (r.top < host.top + 24 || r.bottom > host.bottom - 24) scroller.scrollTop += r.top - host.top - scroller.clientHeight / 3;
    },
    markExplained(anchor) {
      if (anchor?.range) CSS.highlights.set("booklet-explained", new Highlight(anchor.range));
    },
    clearExplained() { CSS.highlights.delete("booklet-explained"); },
    cover: async () => null,
    find(query, { previous = false } = {}) {
      if (query !== find.query) {
        find = { query, ranges: findRanges(body, query), idx: -1 };
        clearHighlights();
        if (find.ranges.length) CSS.highlights.set("booklet-find", new Highlight(...find.ranges));
      }
      if (!find.ranges.length) { ctx.onFindCount(0, 0); return; }
      find.idx = previous
        ? (find.idx - 1 + find.ranges.length) % find.ranges.length
        : (find.idx + 1) % find.ranges.length;
      const r = find.ranges[find.idx];
      CSS.highlights.set("booklet-find-current", new Highlight(r));
      const rect = r.getBoundingClientRect();
      const host = scroller.getBoundingClientRect();
      scroller.scrollTop += rect.top - host.top - scroller.clientHeight / 3;
      ctx.onFindCount(find.idx + 1, find.ranges.length);
    },
    clearFind() {
      find = { query: "", ranges: [], idx: -1 };
      clearHighlights();
    },
    async toc() {
      return headings.map((h) => ({
        label: h.textContent.trim(),
        depth: +h.tagName[1],
        go: () => h.scrollIntoView({ block: "start" }),
        children: [],
      }));
    },
    /* Go to: one long page, so a percentage. */
    jumpInfo: () => ({ value: String(Math.round(progress() * 100)), suffix: "%", unit: "percent" }),
    jumpTo(text) {
      const t = text.trim().replace(/\s*%$/, "");
      if (!/^\d+(\.\d+)?$/.test(t)) return false;
      scroller.scrollTop = (Math.min(100, Number(t)) / 100) * (scroller.scrollHeight - scroller.clientHeight);
      return true;
    },
    position() {
      return { position: { scroll: progress(), scale: SCALES[scaleIdx] }, progress: progress() };
    },
    setTheme() {},
    destroy() {
      clearHighlights();
      CSS.highlights.delete("booklet-explained");
      scroller.remove();
    },
  };
}

function findRanges(root, query) {
  const needle = query.toLocaleLowerCase();
  if (!needle) return [];
  const ranges = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const hay = node.data.toLocaleLowerCase();
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      const r = new Range();
      r.setStart(node, at);
      r.setEnd(node, at + needle.length);
      ranges.push(r);
    }
  }
  return ranges;
}

function blockText(node) {
  let el = node.nodeType === 1 ? node : node.parentElement;
  while (el && !/^(P|LI|BLOCKQUOTE|H[1-6]|PRE|TD|TH|DD|DT|FIGCAPTION)$/.test(el.tagName)) {
    el = el.parentElement;
    if (el?.classList.contains("md-body")) break;
  }
  return el ? el.textContent : "";
}
