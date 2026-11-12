/**
 * Shareable playground links.
 *
 * The request JSON travels inside the URL as base64url, so one link reproduces
 * the exact request on any Umpirix deployment:
 *
 *   /playground?r=<base64url>   — query form; the server sees it, so the page
 *                                 head can point crawlers at the OG card that
 *                                 shows the top answer + probability.
 *   /playground#r=<base64url>   — hash form; nothing leaves the browser until
 *                                 the visitor presses Run.
 *
 * Isomorphic: TextEncoder/TextDecoder and btoa/atob exist in browsers and in
 * Node 16+, so the same code runs in the console and in the OG image route.
 */

export const SHARE_PARAM = "r";

/** Hard cap on a decoded share payload (bytes). Playground requests are ~1 KB. */
export const MAX_SHARE_BYTES = 16 * 1024;

export type DecodedShare =
  | { ok: true; request: Record<string, unknown> }
  | { ok: false; reason: string };

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(token: string): Uint8Array {
  const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Encode a request object as a URL-safe token. */
export function encodeShareRequest(request: unknown): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(request)));
}

/** Decode a token back into a request object, or say why it could not be. */
export function decodeShareRequest(token: string | null | undefined): DecodedShare {
  if (!token) return { ok: false, reason: "missing share token" };
  // base64 expands 4/3, so this bounds the decoded size before touching it.
  if (token.length > Math.ceil((MAX_SHARE_BYTES * 4) / 3) + 4) {
    return { ok: false, reason: `share token exceeds ${MAX_SHARE_BYTES} bytes` };
  }
  let json: string;
  try {
    json = new TextDecoder().decode(fromBase64Url(token));
  } catch {
    return { ok: false, reason: "share token is not base64url" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, reason: "share token is not JSON" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "share token is not a request object" };
  }
  return { ok: true, request: parsed as Record<string, unknown> };
}

/** Pull the share token out of a location's query string or hash (query wins). */
export function shareTokenFromLocation(loc: {
  readonly search: string;
  readonly hash: string;
}): string | null {
  const fromSearch = new URLSearchParams(loc.search).get(SHARE_PARAM);
  if (fromSearch) return fromSearch;
  const hash = loc.hash.startsWith("#") ? loc.hash.slice(1) : loc.hash;
  return new URLSearchParams(hash).get(SHARE_PARAM);
}

/** Absolute, crawler-visible playground link for a request. */
export function playgroundShareUrl(origin: string, request: unknown): string {
  return `${origin.replace(/\/+$/, "")}/playground?${SHARE_PARAM}=${encodeShareRequest(request)}`;
}

/** Site-relative path of the OG card for a share token. */
export function decisionOgPath(token: string): string {
  return `/api/v1/og/decision?${SHARE_PARAM}=${encodeURIComponent(token)}`;
}
