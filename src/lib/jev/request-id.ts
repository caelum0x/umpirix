/**
 * Request ids for the decision API.
 *
 * Every /v1/systemone, /v1/batch, /v1/models and /v1/mcp response carries the
 * id under three header names: `x-typesafe-request-id` (what the official
 * TypeSafe SDKs and `@umpirix/sdk` read into `request_id` / `requestId`),
 * `x-openjev-request-id` and `x-request-id`. A sane client-supplied
 * `X-Request-Id` is echoed so a caller can correlate its own id; otherwise a
 * fresh one is minted.
 */
export const REQUEST_ID_HEADERS = [
  "x-typesafe-request-id",
  "x-openjev-request-id",
  "x-request-id",
] as const;

const CLIENT_ID = /^[A-Za-z0-9._:-]{8,128}$/;

export function requestIdFor(request: Request): string {
  const supplied = request.headers.get("x-request-id")?.trim();
  if (supplied && CLIENT_ID.test(supplied)) return supplied;
  return `req_${crypto.randomUUID().replace(/-/g, "")}`;
}

/** Return a response carrying the request id headers (body and status unchanged). */
export function withRequestId(response: Response, id: string): Response {
  const headers = new Headers(response.headers);
  for (const name of REQUEST_ID_HEADERS) headers.set(name, id);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
