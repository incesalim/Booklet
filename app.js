/* Booklet — open a book, read it. That's all. */
(() => {
  "use strict";

  const start = document.getElementById("start");
  const reader = document.getElementById("reader");
  const pdfView = document.getElementById("pdf-view");
  const epubView = document.getElementById("epub-view");
  const mdView = document.getElementById("md-view");
  const controlsOpen = document.getElementById("open-again");
  const pageNav = document.getElementById("page-nav");
  const prevBtn = document.getElementById("prev");
  const nextBtn = document.getElementById("next");
  const openBtn = document.getElementById("open-btn");
  const fileInput = document.getElementById("file-input");
  const errBox = document.getElementById("err");
  const dropOverlay = document.getElementById("drop-overlay");
  const progress = document.getElementById("progress");

  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  let rendition = null;
  let book = null;
  let pdfUrl = null;

  const EXT_KIND = { pdf: "pdf", epub: "epub", md: "md", markdown: "md" };

  function kindOf(name) {
    const m = /\.([a-z0-9]+)$/i.exec(name);
    return m ? EXT_KIND[m[1].toLowerCase()] : null;
  }

  /* The OS title bar has no room for "Author - Very Long Book Title,
     Special Edition (2001).pdf" — keep it to a glanceable name. */
  function shortTitle(name) {
    const base = name.replace(/\.(pdf|epub|md|markdown)$/i, "");
    return base.length > 42 ? base.slice(0, 39) + "…" : base;
  }

  function showError(msg) {
    errBox.textContent = msg;
    errBox.hidden = false;
  }

  /* Reading progress: a quiet hairline at the bottom edge, 0..1. */
  function setProgress(frac) {
    progress.style.transform = "scaleX(" + Math.max(0, Math.min(1, frac)) + ")";
  }

  function closeBook() {
    Explain.hide();
    if (rendition) {
      try { rendition.destroy(); } catch (_) { /* already gone */ }
      rendition = null;
    }
    if (book) {
      try { book.destroy(); } catch (_) { /* already gone */ }
      book = null;
    }
    if (pdfUrl) {
      URL.revokeObjectURL(pdfUrl);
      pdfUrl = null;
    }
    pdfView.removeAttribute("src");
    pdfView.hidden = true;
    epubView.hidden = true;
    epubView.innerHTML = "";
    mdView.hidden = true;
    mdView.innerHTML = "";
    prevBtn.hidden = true;
    nextBtn.hidden = true;
    progress.hidden = true;
    setProgress(0);
    document.title = "Booklet";
  }

  function showStart() {
    closeBook();
    reader.hidden = true;
    controlsOpen.hidden = true;
    pageNav.hidden = true;
    start.hidden = false;
  }

  async function openFile(file) {
    const kind = kindOf(file.name);
    if (!kind) {
      showError(`Booklet can't open "${file.name}" — it reads PDF, EPUB and Markdown files.`);
      return;
    }
    errBox.hidden = true;
    closeBook();
    start.hidden = true;
    reader.hidden = false;
    controlsOpen.hidden = false;
    pageNav.hidden = false;

    try {
      if (kind === "pdf") {
        openPdf(file);
      } else if (kind === "epub") {
        await openEpub(file);
      } else {
        openMd(await file.text());
      }
      Explain.setBook(file.name);
      document.title = shortTitle(file.name);
      progress.hidden = false;
      setProgress(0);
    } catch (e) {
      console.error(e);
      showError(`Couldn't open "${file.name}" — the file may be damaged.`);
      showStart();
    }
  }

  /* PDF: rendered by the bundled pdf.js viewer (classic scripts, happy on
     file://). Its text layer is real DOM we can reach, so selections inside
     the iframe reach Explain — Chrome's built-in PDF viewer can't do that. */
  function openPdf(file) {
    const blob = file.type === "application/pdf" ? file : new Blob([file], { type: "application/pdf" });
    pdfUrl = URL.createObjectURL(blob);
    pdfView.hidden = false;
    pdfView.addEventListener("load", wirePdfViewer, { once: true });
    pdfView.src = "lib/pdfjs/web/viewer.html?file=" + encodeURIComponent(pdfUrl) + "#zoom=page-width";
  }

  function wirePdfViewer() {
    let doc;
    try {
      doc = pdfView.contentDocument;
    } catch (_) { doc = null; /* cross-origin: no explain in PDFs, reading still fine */ }
    if (!doc) return;

    /* The toolbar hides itself while you read and returns when you approach
       the top edge, focus a control, or open the find bar. */
    const bar = doc.getElementById("toolbarContainer");
    const setBar = (on) => doc.body.classList.toggle("booklet-bar", on);
    doc.addEventListener("pointermove", (e) => {
      if (e.clientY < 64) setBar(true);
      else if (!bar.contains(doc.activeElement)) setBar(false);
    });
    setBar(true); /* a courtesy flash, then it settles away */
    setTimeout(() => { if (!bar.contains(doc.activeElement)) setBar(false); }, 2200);

    /* Reading progress from the viewer's own page events. */
    try {
      const app = pdfView.contentWindow.PDFViewerApplication;
      const onReady = () => {
        const total = app.pagesCount || 1;
        setProgress((app.page || 1) / total);
        app.eventBus.on("pagechanging", (e) => setProgress(e.pageNumber / total));
      };
      app.initializedPromise ? app.initializedPromise.then(onReady) : onReady();
    } catch (_) { /* older viewer — progress simply stays at 0 */ }

    /* If the window was hidden or minimized while the viewer loaded, pdf.js
       measured a zero-size container and rendered nothing. Events don't
       reliably tell us when that changes, so don't trust events: keep
       nudging the viewer until a page canvas actually exists, then stop. */
    let renderTries = 0;
    const ensureRendered = () => {
      let painted = false;
      try {
        painted = !!doc.querySelector(".page canvas");
        if (!painted && renderTries < 90) {
          const app = pdfView.contentWindow.PDFViewerApplication;
          if (app && app.eventBus) app.eventBus.dispatch("resize", { source: pdfView.contentWindow });
          pdfView.contentWindow.dispatchEvent(new Event("resize"));
        }
      } catch (_) { /* viewer not ready yet */ }
      if (!painted && renderTries++ < 90) setTimeout(ensureRendered, 1000);
    };
    setTimeout(ensureRendered, 500);

    const offerPdfSelection = () => {
      const sel = doc.getSelection();
      const text = sel ? String(sel).trim() : "";
      if (!text || !sel.rangeCount) { Explain.hide(); return; }
      const range = sel.getRangeAt(0);
      Explain.offer({
        text,
        context: pdfPageText(range, text),
        rect: shiftRect(range.getBoundingClientRect(), pdfView.getBoundingClientRect()),
      });
    };

    doc.addEventListener("pointerup", () => setTimeout(offerPdfSelection, 0));
    doc.addEventListener("keyup", (e) => {
      if (e.shiftKey && e.key.startsWith("Arrow")) setTimeout(offerPdfSelection, 0);
    });
    doc.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && Explain.onEscape()) e.stopPropagation();
    });

    /* Drops over the iframe never reach the parent window — forward them. */
    doc.addEventListener("dragenter", (e) => {
      e.preventDefault();
      dragDepth++;
      dropOverlay.hidden = false;
    });
    doc.addEventListener("dragover", (e) => e.preventDefault());
    doc.addEventListener("dragleave", () => {
      if (--dragDepth <= 0) {
        dragDepth = 0;
        dropOverlay.hidden = true;
      }
    });
    doc.addEventListener("drop", (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropOverlay.hidden = true;
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) openFile(f);
    });
  }

  /* The pdf.js text layer keeps no paragraphs, just positioned line chunks —
     take the whole page's text and cut a window around the selected string. */
  function pdfPageText(range, text) {
    const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const layer = startEl && startEl.closest && startEl.closest(".textLayer");
    if (!layer) return "";
    const full = (layer.textContent || "").replace(/\s+/g, " ").trim();
    const needle = text.replace(/\s+/g, " ").trim();
    const at = full.indexOf(needle);
    if (at < 0) return full.slice(0, 700);
    return full.slice(Math.max(0, at - 350), at + needle.length + 350);
  }

  function shiftRect(rect, host) {
    return {
      left: rect.left + host.left,
      top: rect.top + host.top,
      bottom: rect.bottom + host.top,
      width: rect.width,
    };
  }

  /* Nearest block-level ancestor — the "surrounding passage" for a selection. */
  function closestBlock(node) {
    let el = node.nodeType === 1 ? node : node.parentElement;
    while (el && !/^(P|DIV|LI|BLOCKQUOTE|H[1-6]|PRE|TD|TH|DD|DT|FIGCAPTION)$/.test(el.tagName)) {
      el = el.parentElement;
    }
    return el;
  }

  /* EPUB: paginated book with page turns; theme follows the system. */
  async function openEpub(file) {
    epubView.hidden = false;
    prevBtn.hidden = false;
    nextBtn.hidden = false;

    book = ePub(await file.arrayBuffer());
    rendition = book.renderTo(epubView, {
      width: "100%",
      height: "100%",
      flow: "paginated",
      spread: "none",
      allowScriptedContent: false,
    });

    /* Reading typography: warm paper, a book serif, roomy leading.
       (Injected into the book's iframe — use literal colors, not app vars.) */
    const READING_FONT = 'Georgia, "Iowan Old Style", "Times New Roman", serif';
    rendition.themes.register("light", {
      body: {
        color: "#1c1b19",
        background: "#fbfaf8",
        "font-family": READING_FONT,
        "line-height": "1.65",
      },
      p: { "line-height": "1.65", "margin-top": "0.9em", "margin-bottom": "0.9em" },
    });
    rendition.themes.register("dark", {
      body: {
        color: "#d9d6d1",
        background: "#1e2024",
        "font-family": READING_FONT,
        "line-height": "1.65",
      },
      p: { "line-height": "1.65", "margin-top": "0.9em", "margin-bottom": "0.9em" },
    });
    rendition.themes.select(darkQuery.matches ? "dark" : "light");

    prevBtn.addEventListener("click", () => rendition && rendition.prev());
    nextBtn.addEventListener("click", () => rendition && rendition.next());

    /* Select-to-explain: epub.js reports the CFI range, we add the context. */
    rendition.on("selected", (cfiRange, contents) => {
      let range = null;
      try { range = rendition.getRange(cfiRange); } catch (_) { return; }
      const text = range ? range.toString().trim() : "";
      if (!range || !text) return;
      const block = closestBlock(range.startContainer);
      const host = epubView.getBoundingClientRect();
      const r = range.getBoundingClientRect();
      Explain.offer({
        text,
        context: block ? block.textContent : "",
        rect: shiftRect(r, host),
      });
    });
    rendition.on("relocated", (location) => {
      Explain.hide();
      /* Chapter-based progress: instant, and fine for book-length reading. */
      const items = book && book.spine && book.spine.items;
      const idx = location && location.start && location.start.index;
      if (items && items.length && typeof idx === "number") {
        setProgress((idx + 0.5) / items.length);
      }
    });

    await rendition.display();
  }

  /* Markdown: GitHub-style page, sanitized, code highlighted. */
  function openMd(text) {
    mdView.hidden = false;
    const html = DOMPurify.sanitize(marked.parse(text));
    mdView.innerHTML = `<div class="md-body">${html}</div>`;
    mdView.querySelectorAll("pre code").forEach((el) => {
      try { hljs.highlightElement(el); } catch (_) { /* not code — leave plain */ }
    });
    mdView.scrollTop = 0;
  }

  function offerMdSelection() {
    const sel = window.getSelection();
    const text = sel ? String(sel).trim() : "";
    if (!text || !sel.rangeCount || !mdView.contains(sel.anchorNode)) return;
    const range = sel.getRangeAt(0);
    const block = closestBlock(range.startContainer);
    Explain.offer({
      text,
      context: block ? block.textContent : "",
      rect: range.getBoundingClientRect(),
    });
  }

  mdView.addEventListener("mouseup", offerMdSelection);
  mdView.addEventListener("scroll", () => {
    const max = mdView.scrollHeight - mdView.clientHeight;
    if (max > 0) setProgress(mdView.scrollTop / max);
  });
  mdView.addEventListener("keyup", (e) => {
    if (e.shiftKey && e.key.startsWith("Arrow")) offerMdSelection();
  });

  darkQuery.addEventListener("change", () => {
    if (rendition) rendition.themes.select(darkQuery.matches ? "dark" : "light");
  });

  /* Opening files */

  openBtn.addEventListener("click", () => fileInput.click());
  controlsOpen.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    if (fileInput.files && fileInput.files[0]) openFile(fileInput.files[0]);
    fileInput.value = "";
  });

  /* Keyboard: Esc closes what's open (explain card first, then the book),
     arrows turn EPUB pages (Markdown scrolls natively). */
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!Explain.onEscape()) showStart();
    } else if (rendition) {
      if (e.key === "ArrowLeft" || e.key === "PageUp") rendition.prev();
      else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") rendition.next();
    }
  });

  /* Drag & drop anywhere */

  let dragDepth = 0;

  window.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    dropOverlay.hidden = false;
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("dragleave", () => {
    if (--dragDepth <= 0) {
      dragDepth = 0;
      dropOverlay.hidden = true;
    }
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.hidden = true;
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) openFile(f);
  });

  /* File passed in by the OS launcher (?open=<path>). Reading it needs
     --allow-file-access-from-files, which the Booklet launcher supplies;
     without the flag (plain double-click on index.html) we say so gently. */
  (async () => {
    const target = new URLSearchParams(location.search).get("open");
    if (!target) return;
    const path = decodeURIComponent(target);
    const name = path.split(/[\\/]/).pop();
    try {
      const fileUrl = "file:///" + path.replace(/\\/g, "/");
      const blob = await fetch(fileUrl).then((r) => {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.blob();
      });
      await openFile(new File([blob], name));
    } catch (e) {
      console.error(e);
      showError(`Couldn't open "${name}" automatically — drag the file in instead.`);
    }
  })();
})();
