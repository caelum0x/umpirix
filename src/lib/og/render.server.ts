/**
 * SVG → PNG for OG cards, server-only. `@resvg/resvg-wasm` is pure WebAssembly
 * (no native addon, survives `npm install --omit=optional` in the Docker image)
 * and takes the font as bytes, so the embedded IBM Plex Mono renders the same
 * everywhere.
 */
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { IBM_PLEX_MONO_MEDIUM_B64 } from "./fonts/ibm-plex-mono-medium";
import { OG_WIDTH } from "./decision-card";

let wasmReady: Promise<void> | null = null;
let fontBytes: Uint8Array | null = null;

async function ensureWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = (async () => {
      const require = createRequire(import.meta.url);
      const wasmPath = require.resolve("@resvg/resvg-wasm/index_bg.wasm");
      await initWasm(await readFile(wasmPath));
    })().catch((err: unknown) => {
      // Let the next call retry instead of caching a one-off failure forever.
      wasmReady = null;
      throw err;
    });
  }
  return wasmReady;
}

function font(): Uint8Array {
  if (!fontBytes) fontBytes = new Uint8Array(Buffer.from(IBM_PLEX_MONO_MEDIUM_B64, "base64"));
  return fontBytes;
}

/** Rasterize an SVG document to PNG bytes at the OG card width. */
export async function svgToPng(svg: string): Promise<Uint8Array> {
  await ensureWasm();
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: OG_WIDTH },
    font: {
      fontBuffers: [font()],
      defaultFontFamily: "IBM Plex Mono",
      loadSystemFonts: false,
    },
  });
  return resvg.render().asPng();
}
