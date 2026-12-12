/* Booklet — main process.
 *
 * Owns everything that touches the machine: windows, the file system, the
 * user's settings (API key encrypted with the OS keychain via safeStorage),
 * the reading library, and the one network call the app makes (the
 * explanation request). The page itself is sandboxed, has no Node access and
 * a CSP that forbids network traffic — it can only ask through preload.cjs.
 */
import { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, safeStorage, shell, nativeTheme, screen } from "electron";
import { readFile, writeFile, mkdir, stat, rename, unlink } from "node:fs/promises";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { explain, testKey, PROVIDERS } from "./explain.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(here, "..", "dist");
const BOOK_EXT = new Set([".pdf", ".epub", ".md", ".markdown"]);
const MAX_RECENT = 12;
/* Tests run against a throwaway profile. */
if (process.env.BOOKLET_USER_DATA) app.setPath("userData", process.env.BOOKLET_USER_DATA);

/* The page is served from app://booklet/ rather than file:// — a real origin,
   so module workers (pdf.js) and a strict CSP behave like they do on the web. */
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/* ---------------- single instance + "Open with" ---------------- */

let win = null;
/* Paths the page may ask us to read: anything the user picked, dropped, or
   the OS handed over. The page can't name arbitrary files on its own. */
const allowedPaths = new Set();
let pendingPath = bookArg(process.argv);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    const p = bookArg(argv);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      if (p) sendOpen(p);
    }
  });
}

/* macOS hands files over through an event instead of argv. */
app.on("open-file", (e, p) => {
  e.preventDefault();
  if (win) sendOpen(p);
  else pendingPath = p;
});

function bookArg(argv) {
  /* Skip the executable (and, in development, the app folder). */
  for (const a of argv.slice(1)) {
    if (!a.startsWith("-") && BOOK_EXT.has(path.extname(a).toLowerCase())) return path.resolve(a);
  }
  return null;
}

function sendOpen(p) {
  allowedPaths.add(p);
  win.webContents.send("book:open-request", p);
}

/* ---------------- persistent state ---------------- */

const userFile = (name) => path.join(app.getPath("userData"), name);

async function readJson(name, fallback) {
  try {
    return JSON.parse(await readFile(userFile(name), "utf8"));
  } catch {
    return fallback;
  }
}

/* Write to a temp file and rename over the old one, so a crash mid-write
   never leaves half a file behind. */
async function writeJson(name, data) {
  await mkdir(app.getPath("userData"), { recursive: true });
  const tmp = userFile(name + ".tmp");
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await renameRetrying(tmp, userFile(name));
}

/* Windows refuses a rename for a moment while something else has the file
   open, a virus scanner most often. Try again briefly before giving up. */
async function renameRetrying(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (attempt >= 6 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 25 * 2 ** attempt)); /* 25 ms … 0.8 s */
    }
  }
}

/* Library and settings updates are read-modify-write; run them one at a time. */
let queue = Promise.resolve();
function serialized(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

/* Settings. The key is stored encrypted when the OS offers it (DPAPI on
   Windows, Keychain on macOS, libsecret on Linux) and never sent to the page. */
/* How reflowable books (EPUB, Markdown) are set. PDF pages keep their own layout. */
const READING = {
  font: ["original", "serif", "sans"],
  spacing: ["compact", "normal", "relaxed"],
  width: ["narrow", "normal", "wide"],
};
const DEFAULT_READING = { font: "original", spacing: "normal", width: "normal", justify: false };
const DEFAULT_SETTINGS = { provider: "openrouter", model: "", lang: "auto", theme: "system", keyEnc: "", keyPlain: "", reading: DEFAULT_READING };

async function loadSettings() {
  const s = { ...DEFAULT_SETTINGS, ...(await readJson("settings.json", {})) };
  s.reading = { ...DEFAULT_READING, ...(s.reading && typeof s.reading === "object" ? s.reading : {}) };
  return s;
}

function decodeKey(s) {
  if (s.keyEnc && safeStorage.isEncryptionAvailable()) {
    try { return safeStorage.decryptString(Buffer.from(s.keyEnc, "base64")); } catch { return ""; }
  }
  return s.keyPlain || "";
}

function encodeKey(key) {
  if (!key) return { keyEnc: "", keyPlain: "" };
  if (safeStorage.isEncryptionAvailable()) {
    return { keyEnc: safeStorage.encryptString(key).toString("base64"), keyPlain: "" };
  }
  return { keyEnc: "", keyPlain: key };
}

function publicSettings(s) {
  return {
    provider: s.provider,
    model: s.model,
    lang: s.lang,
    theme: s.theme,
    reading: s.reading,
    hasKey: Boolean(decodeKey(s)),
    keyEncrypted: Boolean(s.keyEnc),
    providers: Object.fromEntries(
      Object.entries(PROVIDERS).map(([id, p]) => [id, { label: p.label, defaultModel: p.defaultModel, keyUrl: p.keyUrl }])
    ),
  };
}

/* Library: recently opened books and where the reader left off. */
async function loadLibrary() {
  const lib = await readJson("library.json", { books: {} });
  return lib && typeof lib.books === "object" ? lib : { books: {} };
}

function touchBook(filePath, patch) {
  return serialized(() => touchBookNow(filePath, patch));
}

async function touchBookNow(filePath, patch) {
  const lib = await loadLibrary();
  const prev = lib.books[filePath] || {};
  lib.books[filePath] = { ...prev, ...patch, path: filePath };
  /* keep it small */
  const entries = Object.values(lib.books).sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
  lib.books = Object.fromEntries(entries.slice(0, 200).map((b) => [b.path, b]));
  await writeJson("library.json", lib);
  return lib.books[filePath];
}

/* Covers: a small JPEG per book, drawn by the page from the book itself
   (EPUB cover image, PDF first page) and kept in covers/. */
const coverFile = (name) => path.join(app.getPath("userData"), "covers", name);
const coverName = (filePath) => createHash("sha1").update(filePath).digest("hex").slice(0, 20) + ".jpg";

async function coverDataUrl(name) {
  if (!name) return null;
  try {
    return "data:image/jpeg;base64," + (await readFile(coverFile(name))).toString("base64");
  } catch {
    return null;
  }
}

const kindOf = (filePath) => {
  const ext = path.extname(filePath).toLowerCase();
  return ext === ".pdf" ? "pdf" : ext === ".epub" ? "epub" : "md";
};

/* ---------------- IPC ---------------- */

async function readBook(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (!BOOK_EXT.has(ext)) throw Object.assign(new Error("Booklet reads PDF, EPUB and Markdown files."), { code: "TYPE" });
  const info = await stat(filePath);
  if (!info.isFile()) throw Object.assign(new Error("That's a folder, not a book."), { code: "EISDIR" });
  const data = await readFile(filePath);
  const lib = await loadLibrary();
  const saved = lib.books[filePath] || {};
  const entry = await touchBook(filePath, { name: path.basename(filePath), openedAt: Date.now() });
  allowedPaths.add(filePath);
  return {
    path: filePath,
    name: path.basename(filePath),
    kind: kindOf(filePath),
    /* Uint8Array crosses IPC as a structured clone — no base64 detour. */
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    position: saved.position ?? null,
    title: entry.title || null,
    hasCover: Boolean(entry.cover),
  };
}

/* Open a book, or say plainly why not: the page shows the message as is,
   and offers "Find it…" for a book that has moved. */
async function openOrExplain(filePath) {
  try {
    return await readBook(filePath);
  } catch (e) {
    const name = path.basename(filePath);
    const known = Boolean((await loadLibrary()).books[filePath]);
    const failure = (code, message) => ({ failed: true, code, message, path: filePath, name, known });
    switch (e.code) {
      case "ENOENT": case "ENOTDIR":
        return failure("missing", `Can't find “${name}”. It may have been moved, renamed or deleted.`);
      case "EACCES": case "EPERM":
        return failure("denied", `Booklet isn't allowed to read “${name}”. Check the file's permissions.`);
      case "EBUSY":
        return failure("busy", `“${name}” is locked by another program. Close it there and try again.`);
      case "TYPE": case "EISDIR":
        return failure("type", e.message);
      default:
        return failure("error", `Couldn't open “${name}”: ${e.message}`);
    }
  }
}

/* Explanations asked in a book, kept so they're there when you come back. */
const MAX_EXPLANATIONS = 100;
function cleanExplanations(list) {
  if (!Array.isArray(list)) return [];
  const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  return list.slice(-MAX_EXPLANATIONS).map((e) => ({
    text: str(e?.text, 1000),
    context: str(e?.context, 1200),
    answer: str(e?.answer, 6000),
    model: str(e?.model, 200),
    at: typeof e?.at === "number" ? e.at : Date.now(),
    followUps: Array.isArray(e?.followUps)
      ? e.followUps.slice(-12).map((f) => ({ q: str(f?.q, 500), a: str(f?.a, 6000), model: str(f?.model, 200) }))
      : [],
  })).filter((e) => e.text && e.answer);
}

function registerIpc() {
  ipcMain.handle("book:pick", async () => {
    const res = await dialog.showOpenDialog(win, {
      title: "Open a book",
      properties: ["openFile"],
      filters: [
        { name: "Books", extensions: ["pdf", "epub", "md", "markdown"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return openOrExplain(res.filePaths[0]);
  });

  /* Library entries and paths the OS handed us. */
  ipcMain.handle("book:open", async (_e, filePath) => {
    if (typeof filePath !== "string") throw new Error("No file.");
    const p = path.resolve(filePath);
    const lib = await loadLibrary();
    if (!allowedPaths.has(p) && !lib.books[p]) throw new Error("Booklet can only open files you chose.");
    return openOrExplain(p);
  });

  /* Preload resolves the dropped File object to its path; the page can't fake one. */
  ipcMain.handle("book:open-dropped", async (_e, filePath) => {
    if (typeof filePath !== "string" || !filePath) throw new Error("Drop a file from your computer.");
    return openOrExplain(path.resolve(filePath));
  });

  ipcMain.handle("book:pending", () => {
    const p = pendingPath;
    pendingPath = null;
    if (p) allowedPaths.add(p);
    return p;
  });

  ipcMain.handle("library:recent", async () => {
    const lib = await loadLibrary();
    const books = Object.values(lib.books)
      .sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0))
      .slice(0, MAX_RECENT);
    return Promise.all(books.map(async (b) => ({
      path: b.path,
      name: b.name,
      kind: kindOf(b.path),
      title: b.title,
      author: b.author || null,
      where: b.where || null,
      openedAt: b.openedAt,
      progress: b.progress,
      cover: await coverDataUrl(b.cover),
      missing: !(await stat(b.path).then((i) => i.isFile(), () => false)),
    })));
  });

  ipcMain.handle("library:forget", (_e, filePath) => serialized(async () => {
    const lib = await loadLibrary();
    const cover = lib.books[filePath]?.cover;
    delete lib.books[filePath];
    await writeJson("library.json", lib);
    if (cover) await unlink(coverFile(cover)).catch(() => {});
  }));

  /* A book moved: pick its new place and carry the reading position, cover
     and explanations over. Returns the opened book, like book:pick. */
  ipcMain.handle("library:locate", async (_e, oldPath) => {
    const lib = await loadLibrary();
    const entry = lib.books[oldPath];
    if (!entry) return null;
    const ext = path.extname(oldPath).toLowerCase();
    const res = await dialog.showOpenDialog(win, {
      title: `Find “${entry.name}”`,
      defaultPath: path.dirname(oldPath),
      properties: ["openFile"],
      filters: [{ name: entry.name, extensions: [ext.slice(1)] }, { name: "All files", extensions: ["*"] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const newPath = path.resolve(res.filePaths[0]);
    if (newPath !== oldPath) {
      await serialized(async () => {
        const l = await loadLibrary();
        const old = l.books[oldPath];
        if (!old) return;
        delete l.books[oldPath];
        l.books[newPath] = { ...old, ...(l.books[newPath] || {}), position: old.position, progress: old.progress, path: newPath, name: path.basename(newPath) };
        await writeJson("library.json", l);
        const notes = await readJson("explanations.json", {});
        if (notes[oldPath]) { notes[newPath] = notes[oldPath]; delete notes[oldPath]; await writeJson("explanations.json", notes); }
      });
    }
    allowedPaths.add(newPath);
    return openOrExplain(newPath);
  });

  ipcMain.handle("library:save-position", async (_e, filePath, position, progress, title, where) => {
    if (!allowedPaths.has(filePath)) return;
    const patch = { position };
    if (typeof progress === "number") patch.progress = Math.max(0, Math.min(1, progress));
    if (title) patch.title = String(title).slice(0, 300);
    if (typeof where === "string") patch.where = where.slice(0, 200);
    await touchBook(filePath, patch);
  });

  /* Author and cover, read from the book once it's open. */
  ipcMain.handle("library:save-info", async (_e, filePath, info) => {
    if (!allowedPaths.has(filePath) || !info || typeof info !== "object") return;
    const patch = {};
    if (typeof info.author === "string" && info.author.trim()) patch.author = info.author.trim().slice(0, 200);
    const m = typeof info.cover === "string" && /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(info.cover);
    if (m && m[1].length < 800_000) {
      const name = coverName(filePath);
      await mkdir(path.dirname(coverFile(name)), { recursive: true });
      await writeFile(coverFile(name), Buffer.from(m[1], "base64"));
      patch.cover = name;
    }
    if (Object.keys(patch).length) await touchBook(filePath, patch);
  });

  ipcMain.handle("explain:history", async (_e, filePath) => {
    if (!allowedPaths.has(filePath)) return [];
    return cleanExplanations((await readJson("explanations.json", {}))[filePath]);
  });

  ipcMain.handle("explain:save-history", (_e, filePath, list) => serialized(async () => {
    if (!allowedPaths.has(filePath)) return;
    const notes = await readJson("explanations.json", {});
    const clean = cleanExplanations(list);
    if (clean.length) notes[filePath] = clean;
    else delete notes[filePath];
    await writeJson("explanations.json", notes);
  }));

  ipcMain.handle("settings:get", async () => publicSettings(await loadSettings()));

  ipcMain.handle("settings:save", (_e, incoming) => serialized(async () => {
    const s = await loadSettings();
    if (incoming.provider && PROVIDERS[incoming.provider]) s.provider = incoming.provider;
    if (typeof incoming.model === "string") s.model = incoming.model.trim();
    if (typeof incoming.lang === "string") s.lang = incoming.lang.trim() || "auto";
    if (["system", "light", "dark", "sepia"].includes(incoming.theme)) s.theme = incoming.theme;
    if (incoming.reading && typeof incoming.reading === "object") {
      const r = { ...s.reading };
      for (const [k, allowed] of Object.entries(READING)) if (allowed.includes(incoming.reading[k])) r[k] = incoming.reading[k];
      if (typeof incoming.reading.justify === "boolean") r.justify = incoming.reading.justify;
      s.reading = r;
    }
    if (incoming.clearKey) Object.assign(s, encodeKey(""));
    else if (typeof incoming.key === "string" && incoming.key.trim()) Object.assign(s, encodeKey(incoming.key.trim()));
    await writeJson("settings.json", s);
    applyTheme(s.theme);
    return publicSettings(s);
  }));

  ipcMain.handle("explain:ask", async (_e, req) => {
    const s = await loadSettings();
    const key = decodeKey(s);
    if (!key) return { ok: false, needsKey: true, error: "Explain needs an API key." };
    return explain({ ...s, key }, req);
  });

  ipcMain.handle("explain:test", async (_e, { provider, model, key }) => {
    const s = await loadSettings();
    return testKey({ provider, model, key: (key || "").trim() || decodeKey(s) });
  });

  ipcMain.handle("shell:open-external", async (_e, url) => {
    if (typeof url === "string" && /^(https?|mailto):/i.test(url)) await shell.openExternal(url);
  });

  ipcMain.on("window:title", (_e, title) => {
    if (win) win.setTitle(title ? `${title} — Booklet` : "Booklet");
  });
}

function applyTheme(theme) {
  nativeTheme.themeSource = theme === "light" || theme === "sepia" ? "light" : theme === "dark" ? "dark" : "system";
}

/* ---------------- window ---------------- */

/* A reading window is shaped like a page: narrow, and nearly as tall as the
   screen. At 860 wide a typical PDF page shows at about its printed size. */
function defaultBounds() {
  const work = screen.getPrimaryDisplay().workAreaSize;
  return { width: Math.min(860, work.width - 40), height: Math.min(1180, work.height - 40) };
}

/* Where the window was last left, moved back onto a screen if that screen
   has since gone or shrunk. */
function savedBounds() {
  try {
    const b = JSON.parse(readFileSync(userFile("window.json"), "utf8"));
    if (![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
    const work = screen.getDisplayMatching(b).workArea;
    const width = Math.min(b.width, work.width);
    const height = Math.min(b.height, work.height);
    return {
      x: Math.max(work.x, Math.min(b.x, work.x + work.width - width)),
      y: Math.max(work.y, Math.min(b.y, work.y + work.height - height)),
      width,
      height,
      maximized: Boolean(b.maximized),
    };
  } catch {
    return null;
  }
}

/* Written synchronously: the app quits right after the window closes. */
function saveBounds() {
  try {
    mkdirSync(app.getPath("userData"), { recursive: true });
    const text = JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() });
    const tmp = userFile("window.json.tmp");
    writeFileSync(tmp, text);
    /* No time to retry on the way out: if Windows holds the old file, write it in place. */
    try { renameSync(tmp, userFile("window.json")); } catch { writeFileSync(userFile("window.json"), text); }
  } catch {}
}

function createWindow() {
  const saved = savedBounds();
  win = new BrowserWindow({
    ...(saved ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : defaultBounds()),
    minWidth: 520,
    minHeight: 400,
    show: false,
    title: "Booklet",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1d" : "#fbfaf8",
    autoHideMenuBar: true,
    /* Windows and macOS take the icon from the app bundle itself. */
    icon: process.platform === "linux" ? path.join(here, "..", "build", "icon.png") : undefined,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  /* Show only once the first frame is painted: no white flash, no window
     that exists before its content does. */
  win.once("ready-to-show", () => {
    if (saved?.maximized) win.maximize();
    win.show();
  });
  win.on("close", saveBounds);

  /* The page never navigates away or opens windows; links go to the browser. */
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("app://booklet/")) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  win.on("closed", () => { win = null; });
  win.loadURL("app://booklet/index.html");
}

function buildMenu() {
  const send = (channel) => () => win && win.webContents.send(channel);
  const template = [
    {
      label: "&File",
      submenu: [
        { label: "&Open…", accelerator: "CmdOrCtrl+O", click: send("menu:open") },
        { label: "&Close book", accelerator: "CmdOrCtrl+W", click: send("menu:close") },
        { type: "separator" },
        { label: "&Settings…", accelerator: "CmdOrCtrl+,", click: send("menu:settings") },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "&View",
      submenu: [
        { label: "&Find…", accelerator: "CmdOrCtrl+F", click: send("menu:find") },
        { label: "&Contents", accelerator: "CmdOrCtrl+T", click: send("menu:toc") },
        { label: "&Go to page…", accelerator: "CmdOrCtrl+G", click: send("menu:goto") },
        { label: "&Explanations", accelerator: "CmdOrCtrl+E", click: send("menu:explain") },
        { label: "&Reading options", accelerator: "CmdOrCtrl+Shift+A", click: send("menu:reading") },
        { type: "separator" },
        { label: "Zoom &in", accelerator: "CmdOrCtrl+=", click: send("menu:zoom-in") },
        { label: "Zoom &out", accelerator: "CmdOrCtrl+-", click: send("menu:zoom-out") },
        { label: "&Actual size", accelerator: "CmdOrCtrl+0", click: send("menu:zoom-reset") },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" }, { role: "reload" }]),
      ],
    },
    {
      label: "&Help",
      submenu: [
        { label: "Booklet on GitHub", click: () => shell.openExternal("https://github.com/incesalim/booklet") },
      ],
    },
  ];
  if (process.platform === "darwin") template.unshift({ role: "appMenu" });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* Serve dist/ on app://booklet/ — and nothing outside it. */
function registerProtocol() {
  protocol.handle("app", (req) => {
    const { host, pathname } = new URL(req.url);
    if (host !== "booklet") return new Response("Not found", { status: 404 });
    const target = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
    if (!target.startsWith(DIST + path.sep)) return new Response("Forbidden", { status: 403 });
    return net.fetch(pathToFileURL(target).toString());
  });
}

app.whenReady().then(async () => {
  applyTheme((await loadSettings()).theme);
  registerProtocol();
  registerIpc();
  buildMenu();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
