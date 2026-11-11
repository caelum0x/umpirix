/**
 * `openjev mcp` — Model Context Protocol over stdio.
 *
 * A thin bridge for MCP clients that launch a local command (Claude Code,
 * Cursor, ...): each newline-delimited JSON-RPC message read from stdin is
 * forwarded to a running OpenJev server's `POST /v1/mcp`, and the reply is
 * written to stdout as one line. Nothing but JSON-RPC goes to stdout; logs go
 * to stderr.
 *
 * Environment:
 *   OPENJEV_BASE_URL   server to forward to (default http://localhost:3000)
 *   OPENJEV_API_KEY    optional; sent as a Bearer token when set
 */
import { createInterface } from "node:readline";

const DEFAULT_BASE_URL = "http://localhost:3000";

/** `${base}/v1/mcp`, tolerating a trailing slash or a base that already ends in /v1. */
export function mcpEndpoint(baseUrl) {
  const base = (baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, "").replace(/\/v1$/, "");
  return `${base}/v1/mcp`;
}

function log(message) {
  process.stderr.write(`[umpirix mcp] ${message}\n`);
}

/** The id of a JSON-RPC request, or undefined for a notification or unparseable input. */
function requestId(message) {
  return message && typeof message === "object" && !Array.isArray(message) ? message.id : undefined;
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/** Forward one message; resolve to the reply object, or null when there is none. */
async function forward(endpoint, headers, line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return rpcError(null, -32700, "Parse error: input line is not JSON.");
  }
  const id = requestId(message);
  let response;
  try {
    response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(message) });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    log(`cannot reach ${endpoint}: ${reason}`);
    if (id === undefined && !Array.isArray(message)) return null;
    return rpcError(
      id,
      -32000,
      `OpenJev server not reachable at ${endpoint}. Start it (npm run dev, openjev serve or docker compose up) or set OPENJEV_BASE_URL.`,
    );
  }
  if (response.status === 202 || response.status === 204) return null;
  const text = await response.text();
  try {
    const reply = JSON.parse(text);
    // A JSON-RPC reply (or batch) passes through; any other JSON is an HTTP-level error.
    if (Array.isArray(reply) || (reply && reply.jsonrpc === "2.0")) return reply;
    const detail = reply?.error?.message ?? text.slice(0, 200);
    return id === undefined ? null : rpcError(id, -32000, `OpenJev server answered ${response.status}: ${detail}`);
  } catch {
    return id === undefined
      ? null
      : rpcError(id, -32000, `OpenJev server answered ${response.status} with a non-JSON body.`);
  }
}

export async function runMcpStdio(env = process.env) {
  const endpoint = mcpEndpoint(env.OPENJEV_BASE_URL);
  const key = env.OPENJEV_API_KEY?.trim();
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
    ...(key ? { authorization: `Bearer ${key}` } : {}),
  };
  log(`forwarding stdio to ${endpoint}`);

  // Messages are handled one at a time so replies keep the order of the requests.
  let queue = Promise.resolve();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (raw) => {
    const line = raw.trim();
    if (!line) return;
    queue = queue.then(async () => {
      const reply = await forward(endpoint, headers, line);
      if (reply !== null) process.stdout.write(`${JSON.stringify(reply)}\n`);
    });
  });
  await new Promise((resolve) => lines.once("close", resolve));
  await queue;
}
