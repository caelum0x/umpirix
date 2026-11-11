/**
 * `/v1/*` is the public wire path of the System One API (what the SDKs,
 * README and typesafe.ai-compatible clients call); the handlers live under
 * `/api/v1/*`. This router input rewrite serves both from the same handlers so
 * `POST {baseURL}/v1/systemone` works against a stock install.
 */
const PUBLIC_PREFIX = "/v1";
const HANDLER_PREFIX = "/api/v1";

/**
 * Collapse a repeated version segment. A client whose base URL already ends in
 * `/v1` (or `/api/v1`) appends `/v1/systemone` again, producing
 * `/v1/v1/systemone`; treat that as `/v1/systemone` so either base URL works.
 */
function collapseRepeatedVersion(rest: string): string {
  let out = rest;
  while (out === PUBLIC_PREFIX || out.startsWith(`${PUBLIC_PREFIX}/`)) {
    out = out.slice(PUBLIC_PREFIX.length);
  }
  return out;
}

/**
 * Map a `/v1/...` URL onto its `/api/v1/...` handler; anything else is untouched.
 * Also normalizes `/v1/v1/...` and `/api/v1/v1/...` (base URL given with a
 * trailing `/v1`) onto the same handler.
 */
export function rewriteApiAlias(url: URL): URL | undefined {
  const { pathname } = url;
  const prefix =
    pathname === PUBLIC_PREFIX || pathname.startsWith(`${PUBLIC_PREFIX}/`)
      ? PUBLIC_PREFIX
      : pathname.startsWith(`${HANDLER_PREFIX}${PUBLIC_PREFIX}/`) ||
          pathname === `${HANDLER_PREFIX}${PUBLIC_PREFIX}`
        ? HANDLER_PREFIX
        : undefined;
  if (prefix === undefined) return undefined;
  const next = new URL(url.href);
  next.pathname = HANDLER_PREFIX + collapseRepeatedVersion(pathname.slice(prefix.length));
  return next;
}
