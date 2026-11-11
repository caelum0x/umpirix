import { createFileRoute } from "@tanstack/react-router";
import { executeSystemOne } from "@/lib/jev/run";
import { parseBearer } from "@/lib/jev/usage.server";
import { checkSystemOneAllowance, meterSystemOneCall } from "@/lib/railyard/meter";
import { checkQuota } from "@/lib/jev/quota.server";
import { DEFAULT_PUBLIC_MAX_BODY_BYTES, planQuotaResponse } from "@/lib/jev/public-limit";
import { guardDecisionRequest } from "@/lib/jev/public-guard.server";
import { requestIdFor, withRequestId } from "@/lib/jev/request-id";
import {
  handleMcpMessage,
  isToolCall,
  MCP_SERVER_NAME,
  MCP_TOOLS,
  mcpParseError,
  type JsonRpcResponse,
  type McpExecute,
} from "@/lib/jev/mcp";

/** Most JSON-RPC messages accepted in one POST. */
const MAX_MESSAGES = 16;

function rpcError(status: number, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status });
}

/**
 * POST /api/v1/mcp (public path: /v1/mcp)
 *
 * Model Context Protocol over stateless Streamable HTTP: each POST carries one
 * JSON-RPC message (or an array of them) and gets a JSON reply. There are no
 * sessions and no server-initiated stream, so GET answers 405.
 *
 * Tool calls go through the same admission as POST /v1/systemone: the public
 * guard and body cap on the hosted deployment (one unit per tool call), the
 * allowance and plan quota checks, then `executeSystemOne`.
 */
async function handleMcp(request: Request): Promise<Response> {
  const guard = await guardDecisionRequest(request, {
    maxBodyBytes: DEFAULT_PUBLIC_MAX_BODY_BYTES,
    costOf: (body) => (Array.isArray(body) ? body : [body]).filter(isToolCall).length,
  });
  if (!guard.ok) {
    // A body that is not JSON is a JSON-RPC parse error; other refusals
    // (rate limit, body cap, unsupported encoding) keep their own response.
    if (guard.response.status !== 400) return guard.response;
    const refused = (await guard.response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return Response.json(
      mcpParseError(`Parse error: ${refused?.error?.message ?? "request body must be JSON."}`),
      { status: 400 },
    );
  }

  const batch = Array.isArray(guard.body);
  const messages: unknown[] = batch ? (guard.body as unknown[]) : [guard.body];
  if (messages.length === 0) return rpcError(400, -32600, "Empty batch.");
  if (messages.length > MAX_MESSAGES) {
    return rpcError(400, -32600, `At most ${MAX_MESSAGES} messages per request.`);
  }

  const key = parseBearer(request);
  if (messages.some(isToolCall)) {
    const allowance = await checkSystemOneAllowance({ key });
    if (allowance && !allowance.allowed) {
      return rpcError(402, -32000, "System One usage allowance exceeded for this key.");
    }
    const quota = await checkQuota(key).catch(() => ({ allowed: true }) as const);
    if (!quota.allowed) return planQuotaResponse(quota);
  }

  const execute: McpExecute = async (body) => {
    const out = await executeSystemOne(body, { key, path: "/api/v1/mcp" });
    await meterSystemOneCall({ key });
    return out;
  };

  const replies: JsonRpcResponse[] = [];
  for (const message of messages) {
    const reply = await handleMcpMessage(message, execute);
    if (reply) replies.push(reply);
  }
  // Only notifications were sent: accepted, nothing to return.
  if (replies.length === 0) return new Response(null, { status: 202 });
  return Response.json(batch ? replies : replies[0]);
}

export const Route = createFileRoute("/api/v1/mcp")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const requestId = requestIdFor(request);
        try {
          return withRequestId(await handleMcp(request), requestId);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Internal error";
          return withRequestId(rpcError(500, -32603, message), requestId);
        }
      },
      // No server-initiated stream is offered; the spec's answer for that is 405.
      GET: async () =>
        Response.json(
          {
            name: MCP_SERVER_NAME,
            transport: "streamable-http (stateless, POST only)",
            endpoint: "POST /v1/mcp",
            tools: MCP_TOOLS.map((tool) => tool.name),
          },
          { status: 405, headers: { Allow: "POST" } },
        ),
    },
  },
});
