/* pdf.js's viewer component reads the core library from globalThis.pdfjsLib.
   This module runs first (import order), so the viewer finds it there. */
import * as pdfjsLib from "pdfjs-dist";

globalThis.pdfjsLib = pdfjsLib;
