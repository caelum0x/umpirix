/**
 * Decode the raw bytes of a decision request into JSON text.
 *
 * The official TypeSafe SDKs compress request bodies of 1 KiB or more with
 * zstd (`Content-Encoding: zstd`) and send image assets as
 * `multipart/form-data`. OpenJev accepts the compressed JSON bodies (zstd,
 * gzip, deflate, br) and refuses multipart with a clear 415, because image
 * assets and box questions are not supported.
 *
 * Decompression is capped (`maxBytes`) so a small compressed body cannot
 * expand without bound.
 */
import * as zlib from "node:zlib";

type Inflate = (input: Uint8Array, options: { maxOutputLength: number }) => Uint8Array;

/** zstd landed in node:zlib in Node 22.15; older runtimes do not have it. */
const zstdDecompress = (zlib as unknown as { zstdDecompressSync?: Inflate }).zstdDecompressSync;

const INFLATERS: Record<string, Inflate | undefined> = {
  zstd: zstdDecompress,
  gzip: zlib.gunzipSync as Inflate,
  "x-gzip": zlib.gunzipSync as Inflate,
  deflate: zlib.inflateSync as Inflate,
  br: zlib.brotliDecompressSync as Inflate,
};

export type DecodedBody =
  | { ok: true; text: string }
  | { ok: false; status: 400 | 413 | 415; type: string; message: string };

function fail(status: 400 | 413 | 415, type: string, message: string): DecodedBody {
  return { ok: false, status, type, message };
}

/** Content-Encoding values in the order they were applied (`identity` dropped). */
function encodingsOf(headers: Headers): string[] {
  return (headers.get("content-encoding") ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part && part !== "identity");
}

export function decodeRequestBody(
  bytes: Uint8Array,
  headers: Headers,
  maxBytes: number,
): DecodedBody {
  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  if (contentType.startsWith("multipart/")) {
    return fail(
      415,
      "unsupported_media_type",
      "Multipart requests (image assets) are not supported by OpenJev. Send application/json with text state and choice, score or noul questions.",
    );
  }

  let data = bytes;
  // Encodings are listed in the order applied, so they are undone in reverse.
  for (const encoding of encodingsOf(headers).reverse()) {
    const inflate = INFLATERS[encoding];
    if (!inflate) {
      const hint =
        encoding === "zstd"
          ? " zstd request bodies need Node.js 22.15 or newer on the server; or turn request compression off in the client (`compression: false`)."
          : "";
      return fail(
        415,
        "unsupported_content_encoding",
        `Content-Encoding "${encoding}" is not supported.${hint}`,
      );
    }
    try {
      data = inflate(data, { maxOutputLength: maxBytes });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "ERR_BUFFER_TOO_LARGE") {
        return fail(
          413,
          "payload_too_large",
          `Decompressed request body exceeds the ${maxBytes}-byte limit for this endpoint.`,
        );
      }
      return fail(400, "invalid_request", `Request body is not valid ${encoding} data.`);
    }
  }
  return { ok: true, text: new TextDecoder().decode(data) };
}
