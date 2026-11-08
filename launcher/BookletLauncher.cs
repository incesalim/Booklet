// Booklet launcher — starts the reader in a Chromium app window.
//
// Portable by design: it resolves index.html, the browser profile and the app
// icon relative to its own folder, and finds Chrome or Edge on any machine —
// no hardcoded paths. An optional first argument (a book file path, e.g. from
// "Open with" or a double-click) is handed to the reader via ?open=.
//
// Build: run build.cmd in this folder. Requires only the .NET Framework that
// ships with Windows (csc.exe) — no SDK.

using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

static class BookletLauncher
{
    const string AppTitle = "Booklet";

    [STAThread]
    static int Main(string[] args)
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string index = Path.Combine(baseDir, "index.html");

        if (!File.Exists(index))
        {
            MessageBox.Show(
                "index.html was not found next to Booklet.exe.\n" +
                "Keep the whole Booklet folder together and launch it from there.",
                AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }

        string url = new Uri(index).AbsoluteUri;
        if (args.Length > 0 && File.Exists(args[0]))
        {
            url += "?open=" + Uri.EscapeDataString(Path.GetFullPath(args[0]));
        }

        string browser = FindBrowser();

        try
        {
            if (browser != null)
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = browser,
                    Arguments =
                        "--app=\"" + url + "\"" +
                        " --user-data-dir=\"" + Path.Combine(baseDir, "profile") + "\"" +
                        " --allow-file-access-from-files" +
                        " --disable-gpu" + /* reader windows: some GPUs present accelerated
                                             canvases as blank on screen; CPU rendering is
                                             fine for documents and always visible */
                        " --start-maximized" + /* never open hidden/minimized — windows that
                                                  start hidden are the ones that show blank */
                        " --no-first-run --no-default-browser-check",
                    UseShellExecute = false,
                });
            }
            else
            {
                // No Chromium found — fall back to the default browser (plain tab).
                Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
                MessageBox.Show(
                    "Neither Chrome nor Edge was found, so Booklet opened in your default browser.\n" +
                    "For the proper app-window experience install Chrome or Edge.",
                    AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show("Couldn't start the reader:\n" + ex.Message,
                AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    // Chrome first (matches how Booklet has always run), Edge as the universal
    // fallback — one of the two exists on virtually every Windows machine.
    static string FindBrowser()
    {
        string[] candidates =
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
        };
        foreach (string path in candidates)
        {
            if (File.Exists(path)) return path;
        }
        return null;
    }
}
