/* Booklet — main process.
 *
 * Owns everything that touches the machine: windows, the file system, the
 * user's settings (API key encrypted with the OS keychain via safeStorage),
 * the reading library, and the one network call the app makes (the
 * explanation request). The page itself is sandboxed, has no Node access and
 * a CSP that forbids network traffic — it can only ask through preload.cjs.
 */
import { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, safeStorage, shell, nativeTheme } from "electron";
import { readFile, writeFile, mkdir, stat, rename } from "node:fs/promises";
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
  await rename(tmp, userFile(name));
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
const DEFAULT_SETTINGS = { provider: "openrouter", model: "", lang: "auto", theme: "system", keyEnc: "", keyPlain: "" };

async function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...(await readJson("settings.json", {})) };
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

/* ---------------- IPC ---------------- */

async function readBook(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (!BOOK_EXT.has(ext)) throw new Error("Booklet reads PDF, EPUB and Markdown files.");
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error("That isn't a file.");
  const data = await readFile(filePath);
  const lib = await loadLibrary();
  const saved = lib.books[filePath] || {};
  const entry = await touchBook(filePath, { name: path.basename(filePath), openedAt: Date.now() });
  allowedPaths.add(filePath);
  return {
    path: filePath,
    name: path.basename(filePath),
    kind: ext === ".pdf" ? "pdf" : ext === ".epub" ? "epub" : "md",
    /* Uint8Array crosses IPC as a structured clone — no base64 detour. */
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    position: saved.position ?? null,
    title: entry.title || null,
  };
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
    return readBook(res.filePaths[0]);
  });

  /* Library entries and paths the OS handed us. */
  ipcMain.handle("book:open", async (_e, filePath) => {
    if (typeof filePath !== "string") throw new Error("No file.");
    const p = path.resolve(filePath);
    const lib = await loadLibrary();
    if (!allowedPaths.has(p) && !lib.books[p]) throw new Error("Booklet can only open files you chose.");
    return readBook(p);
  });

  /* Preload resolves the dropped File object to its path; the page can't fake one. */
  ipcMain.handle("book:open-dropped", async (_e, filePath) => {
    if (typeof filePath !== "string" || !filePath) throw new Error("Drop a file from your computer.");
    return readBook(path.resolve(filePath));
  });

  ipcMain.handle("book:pending", () => {
    const p = pendingPath;
    pendingPath = null;
    if (p) allowedPaths.add(p);
    return p;
  });

  ipcMain.handle("library:recent", async () => {
    const lib = await loadLibrary();
    return Object.values(lib.books)
      .sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0))
      .slice(0, MAX_RECENT)
      .map(({ path: p, name, title, openedAt, progress }) => ({ path: p, name, title, openedAt, progress }));
  });

  ipcMain.handle("library:forget", (_e, filePath) => serialized(async () => {
    const lib = await loadLibrary();
    delete lib.books[filePath];
    await writeJson("library.json", lib);
  }));

  ipcMain.handle("library:save-position", async (_e, filePath, position, progress, title) => {
    if (!allowedPaths.has(filePath)) return;
    const patch = { position };
    if (typeof progress === "number") patch.progress = Math.max(0, Math.min(1, progress));
    if (title) patch.title = String(title).slice(0, 300);
    await touchBook(filePath, patch);
  });

  ipcMain.handle("settings:get", async () => publicSettings(await loadSettings()));

  ipcMain.handle("settings:save", (_e, incoming) => serialized(async () => {
    const s = await loadSettings();
    if (incoming.provider && PROVIDERS[incoming.provider]) s.provider = incoming.provider;
    if (typeof incoming.model === "string") s.model = incoming.model.trim();
    if (typeof incoming.lang === "string") s.lang = incoming.lang.trim() || "auto";
    if (["system", "light", "dark", "sepia"].includes(incoming.theme)) s.theme = incoming.theme;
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

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 820,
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
  win.once("ready-to-show", () => win.show());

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
