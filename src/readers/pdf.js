/* PDF — rendered with pdf.js's viewer component straight into the page (no
   iframe), so its text layer is ordinary DOM: selection, find and explain all
   work on it directly. */
import "./pdfjs-global.js";
import * as pdfjsLib from "pdfjs-dist";
import { EventBus, PDFLinkService, PDFFindController, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import "pdfjs-dist/web/pdf_viewer.css";

pdfjsLib.GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs";

const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const CSS_PX_PER_PT = 96 / 72; /* pdf.js draws a page 1pt = 1/72in at 96 CSS px per inch */
/* "Fit width" stops growing here: past it, a wide window only makes the
   letters bigger (a 12pt line at 1.3 is already ~21px) and the page loses
   its edges. pdf.js's own "auto" zoom stops at 1.25 for the same reason. */
const FIT_MAX = 1.3;

export async function openPdf(view, book, ctx) {
  const scroller = document.createElement("div");
  scroller.className = "pdf-scroller";
  scroller.tabIndex = 0;
  const inner = document.createElement("div");
  inner.className = "pdfViewer";
  scroller.appendChild(inner);
  view.appendChild(scroller);

  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });
  const findController = new PDFFindController({ eventBus, linkService });
  const viewer = new PDFViewer({
    container: scroller,
    viewer: inner,
    eventBus,
    linkService,
    findController,
    removePageBorders: true,
    annotationMode: pdfjsLib.AnnotationMode.ENABLE,
    annotationEditorMode: pdfjsLib.AnnotationEditorType.DISABLE,
  });
  linkService.setViewer(viewer);

  /* Links inside the PDF: internal ones navigate, external ones go to the browser. */
  linkService.externalLinkTarget = 2; /* LinkTarget.BLANK → window.open → main process → browser */

  const task = pdfjsLib.getDocument({
    data: book.data,
    isEvalSupported: false,       /* no eval in font rendering (CVE-2024-4367 class of bugs) */
    enableScripting: false,
    cMapUrl: "./pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "./pdfjs/standard_fonts/",
    wasmUrl: "./pdfjs/wasm/",
    iccUrl: "./pdfjs/iccs/",
  });
  const pdf = await task.promise;

  const saved = book.position && typeof book.position === "object" ? book.position : null;
  let destroyed = false;

  /* "Fit width" is Booklet's own, not pdf.js's "page-width". pdf.js fits
     whichever page is current, so a book whose cover is narrower than its
     pages opened at the cover's zoom, and every page after it spilled far
     past the window. Fit the width most of the book's pages share instead. */
  const usualWidth = usualPageWidth(pdf).catch(() => 0);
  let fitWidth = false;
  let fitTo = 0;
  const fit = () => {
    if (!fitTo) viewer.currentScaleValue = "auto"; /* couldn't measure: pdf.js's own capped fit */
    else if (scroller.clientWidth) viewer.currentScale = Math.min(FIT_MAX, scroller.clientWidth / fitTo);
  };
  const setScale = (value) => {
    fitWidth = value === "page-width";
    if (fitWidth) fit();
    else viewer.currentScaleValue = value;
  };

  const pagesReady = new Promise((resolve) => {
    eventBus.on("pagesinit", async () => {
      fitTo = await usualWidth;
      setScale(saved?.scale || "page-width");
      if (saved?.page > 1 && saved.page <= pdf.numPages) viewer.currentPageNumber = saved.page;
      resolve();
    }, { once: true });
  });

  viewer.setDocument(pdf);
  linkService.setDocument(pdf, null);

  const meta = await pdf.getMetadata().catch(() => null);
  const title = meta?.info?.Title && String(meta.info.Title).trim();
  const author = meta?.info?.Author && String(meta.info.Author).trim();

  /* Printed page numbers ("xii", "50"), when the PDF carries them and they
     say something the page count doesn't. */
  const rawLabels = await pdf.getPageLabels().catch(() => null);
  const labels = Array.isArray(rawLabels) && rawLabels.length === pdf.numPages
    && rawLabels.some((l, i) => l && l !== String(i + 1)) ? rawLabels : null;
  const labelOf = (n) => (labels?.[n - 1] && labels[n - 1] !== String(n) ? labels[n - 1] : "");
  const count = (n) => `${n} / ${pdf.numPages}`;

  const report = () => {
    if (destroyed) return;
    const n = viewer.currentPageNumber;
    ctx.onStatus(labelOf(n) ? `${labelOf(n)} (${count(n)})` : count(n));
    ctx.onPosition();
  };
  eventBus.on("pagechanging", report);
  eventBus.on("scalechanging", () => { ctx.onClearSelection(); report(); ctx.onSize(); });
  scroller.addEventListener("scroll", () => ctx.onClearSelection(), { passive: true });

  /* Keep "fit to width" fitting when the window resizes. */
  const ro = new ResizeObserver(() => {
    if (fitWidth) return fit();
    const v = viewer.currentScaleValue;
    if (v === "page-fit" || v === "auto") viewer.currentScaleValue = v;
  });
  ro.observe(scroller);

  /* Find */
  eventBus.on("updatefindmatchescount", ({ matchesCount }) => ctx.onFindCount(matchesCount.current, matchesCount.total));
  eventBus.on("updatefindcontrolstate", ({ state, matchesCount }) => {
    if (state === 1 /* NOT_FOUND */) ctx.onFindCount(0, 0);
    else if (matchesCount) ctx.onFindCount(matchesCount.current, matchesCount.total);
  });
  let lastQuery = "";

  /* The explained phrase, kept as character offsets into its page's text
     layer: pdf.js redraws that layer whenever the zoom changes, so the
     highlight is painted again each time the page's text comes back. */
  const layerOf = (page) => viewer.getPageView(page - 1)?.div?.querySelector(".textLayer");
  const offsetIn = (layer, node, offset) => {
    if (!layer || !layer.contains(node)) return -1;
    const r = document.createRange();
    r.setStart(layer, 0);
    r.setEnd(node, offset);
    return r.toString().length;
  };
  const rangeIn = (layer, start, end) => {
    const w = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    let n = 0, started = false;
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const next = n + t.length;
      if (!started && start < next) { r.setStart(t, start - n); started = true; }
      if (started && end <= next) { r.setEnd(t, end - n); return r; }
      n = next;
    }
    return null;
  };
  let marked = null;
  const paintMark = () => {
    const layer = marked && marked.start >= 0 && layerOf(marked.page);
    const r = layer && rangeIn(layer, marked.start, marked.end);
    if (r) CSS.highlights.set("booklet-explained", new Highlight(r));
  };
  eventBus.on("textlayerrendered", ({ pageNumber }) => { if (marked && pageNumber === marked.page) paintMark(); });

  /* Selection → explain */
  const offerSelection = () => {
    const sel = document.getSelection();
    const text = sel ? String(sel).trim() : "";
    if (!text || !sel.rangeCount || !scroller.contains(sel.anchorNode)) return;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    /* Where the phrase is, in page terms: the text layer is redrawn when the
       zoom changes, so a DOM range wouldn't survive opening the side panel. */
    const pageEl = (range.startContainer.parentElement || range.startContainer).closest?.(".page");
    const page = Number(pageEl?.dataset.pageNumber) || viewer.currentPageNumber;
    const pr = pageEl?.getBoundingClientRect();
    const layer = layerOf(page);
    const start = offsetIn(layer, range.startContainer, range.startOffset);
    let end = offsetIn(layer, range.endContainer, range.endOffset);
    if (end < start) end = start + String(range).length;
    const anchor = { page, y: pr && pr.height ? (rect.top - pr.top) / pr.height : 0, start, end };
    ctx.onSelect({ text, context: pageText(range, text), rect, anchor });
  };
  scroller.addEventListener("pointerup", () => setTimeout(offerSelection, 0));
  scroller.addEventListener("keyup", (e) => { if (e.shiftKey) offerSelection(); });

  await pagesReady;
  report();

  return {
    title,
    author,
    focus: () => scroller.focus({ preventScroll: true }),
    next: () => viewer.nextPage(),
    prev: () => viewer.previousPage(),
    /* Space/arrows scroll the page natively — the reader handles PageUp/Down. */
    pagedKeys: false,
    zoom(dir) {
      if (dir === 0) setScale("page-width");
      else {
        const cur = viewer.currentScale;
        const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur + 0.01) : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.01);
        if (next) setScale(next);
      }
      ctx.onSize();
    },
    size() {
      const cur = viewer.currentScale;
      return {
        label: Math.round(cur * 100) + "%",
        fit: fitWidth,
        smaller: cur > ZOOM_STEPS[0] + 0.01,
        larger: cur < ZOOM_STEPS[ZOOM_STEPS.length - 1] - 0.01,
      };
    },
    where: () => `Page ${viewer.currentPageNumber.toLocaleString()} of ${pdf.numPages.toLocaleString()}`,
    /* Go to page: a printed page label first, then a plain page number. */
    jumpInfo() {
      const n = viewer.currentPageNumber;
      return labelOf(n)
        ? { value: labelOf(n), suffix: `(${count(n)})`, unit: "page" }
        : { value: String(n), suffix: `/ ${pdf.numPages}`, unit: "page" };
    },
    jumpTo(text) {
      const t = text.trim().toLowerCase();
      if (!t) return false;
      let page = labels ? labels.findIndex((l) => l && l.trim().toLowerCase() === t) + 1 : 0;
      if (!page && /^\d+$/.test(t)) page = Math.min(pdf.numPages, Math.max(1, Number(t)));
      if (!page) return false;
      viewer.currentPageNumber = page;
      return true;
    },
    /* Bring a phrase back on screen after the side panel changed the zoom. */
    keepInView(anchor) {
      const div = anchor && viewer.getPageView(anchor.page - 1)?.div;
      if (!div) return;
      const top = div.offsetTop + anchor.y * div.clientHeight;
      if (top < scroller.scrollTop + 24 || top > scroller.scrollTop + scroller.clientHeight - 60) {
        scroller.scrollTop = top - scroller.clientHeight / 3;
      }
    },
    markExplained(anchor) {
      marked = anchor && anchor.page ? anchor : null;
      CSS.highlights.delete("booklet-explained");
      paintMark();
    },
    clearExplained() { marked = null; CSS.highlights.delete("booklet-explained"); },
    setReading() { /* pages keep their own layout */ },
    /* The first page, small, for the library. */
    async cover() {
      const page = await pdf.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 320 / base.width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport }).promise;
      return canvas.toDataURL("image/jpeg", 0.85);
    },
    find(query, { previous = false } = {}) {
      const again = query === lastQuery;
      lastQuery = query;
      eventBus.dispatch("find", {
        source: null,
        type: again ? "again" : "",
        query,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: previous,
        matchDiacritics: false,
      });
    },
    clearFind() {
      lastQuery = "";
      eventBus.dispatch("findbarclose", { source: null });
    },
    async toc() {
      const outline = await pdf.getOutline().catch(() => null);
      const map = (items) => (items || []).map((it) => ({
        label: it.title,
        go: () => {
          if (it.dest) linkService.goToDestination(it.dest);
          else if (it.url) ctx.openExternal(it.url);
        },
        children: map(it.items),
      }));
      return map(outline);
    },
    position() {
      const v = viewer.currentScaleValue;
      const scale = fitWidth ? "page-width" : typeof v === "string" && isNaN(+v) ? v : viewer.currentScale;
      return {
        position: { page: viewer.currentPageNumber, scale },
        progress: pdf.numPages > 1 ? (viewer.currentPageNumber - 1) / (pdf.numPages - 1) : 1,
      };
    },
    setTheme() { /* pages stay paper-white; the surround follows the theme via CSS */ },
    destroy() {
      destroyed = true;
      marked = null;
      CSS.highlights.delete("booklet-explained");
      ro.disconnect();
      viewer.setDocument(null);
      linkService.setDocument(null);
      task.destroy();
      scroller.remove();
    },
  };
}

/* The width most of the book's pages share, in CSS px at 100%. Sampled rather
   than read page by page: the first few pages plus some spread through the
   rest are enough to outvote a cover, a foldout or a narrow plate. When no
   width wins outright, take the middle of the tied ones. */
async function usualPageWidth(pdf) {
  const n = pdf.numPages;
  const picks = new Set();
  for (let i = 1; i <= Math.min(n, 8); i++) picks.add(i);
  for (let k = 1; k < 12; k++) picks.add(Math.ceil((n * k) / 12));
  const widths = await Promise.all([...picks].map(async (i) => {
    const page = await pdf.getPage(i);
    return Math.round(page.getViewport({ scale: CSS_PX_PER_PT }).width);
  }));
  const counts = new Map();
  for (const w of widths) counts.set(w, (counts.get(w) || 0) + 1);
  const top = Math.max(...counts.values());
  const tied = [...counts].filter(([, c]) => c === top).map(([w]) => w).sort((a, b) => a - b);
  return tied[Math.floor(tied.length / 2)];
}

/* The text layer has no paragraphs — just positioned line chunks. Take the
   page's text and cut a window around the selection as context. */
function pageText(range, text) {
  const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const layer = node?.closest?.(".textLayer");
  if (!layer) return "";
  const full = (layer.textContent || "").replace(/\s+/g, " ").trim();
  const needle = text.replace(/\s+/g, " ").trim();
  const at = full.indexOf(needle);
  if (at < 0) return full.slice(0, 800);
  return full.slice(Math.max(0, at - 400), at + needle.length + 400);
}
