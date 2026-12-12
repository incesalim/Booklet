/* The only bridge between the page and the main process. Small on purpose. */
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const on = (channel) => (fn) => {
  const handler = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld("booklet", {
  pickBook: () => ipcRenderer.invoke("book:pick"),
  openPath: (p) => ipcRenderer.invoke("book:open", p),
  /* A dropped File → its real path. Only preload can see it. */
  openDropped: (file) => ipcRenderer.invoke("book:open-dropped", webUtils.getPathForFile(file)),
  pendingBook: () => ipcRenderer.invoke("book:pending"),

  recent: () => ipcRenderer.invoke("library:recent"),
  forget: (p) => ipcRenderer.invoke("library:forget", p),
  locate: (p) => ipcRenderer.invoke("library:locate", p),
  savePosition: (p, position, progress, title, where) =>
    ipcRenderer.invoke("library:save-position", p, position, progress, title, where),
  saveBookInfo: (p, info) => ipcRenderer.invoke("library:save-info", p, info),

  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (s) => ipcRenderer.invoke("settings:save", s),
  explain: (req) => ipcRenderer.invoke("explain:ask", req),
  testKey: (req) => ipcRenderer.invoke("explain:test", req),
  explanations: (p) => ipcRenderer.invoke("explain:history", p),
  saveExplanations: (p, list) => ipcRenderer.invoke("explain:save-history", p, list),

  openExternal: (url) => ipcRenderer.invoke("shell:open-external", url),
  setTitle: (t) => ipcRenderer.send("window:title", t),

  onOpenRequest: on("book:open-request"),
  onMenu: (fn) => {
    const names = ["open", "close", "settings", "find", "toc", "goto", "explain", "reading", "zoom-in", "zoom-out", "zoom-reset"];
    const offs = names.map((n) => on("menu:" + n)(() => fn(n)));
    return () => offs.forEach((off) => off());
  },
});
