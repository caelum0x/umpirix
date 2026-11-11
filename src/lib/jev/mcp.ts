/**
 * Model Context Protocol server for typed decisions.
 *
 * Speaks JSON-RPC 2.0 for the three methods an MCP client needs
 * (`initialize`, `tools/list`, `tools/call`, plus `ping` and notifications)
 * and exposes four tools:
 *
 *   choice  pick one option from a closed set
 *   score   rate text on an ordered scale
 *   noul    answer a yes/no question with a probability
 *   decide  several typed questions in one call
 *
 * Every tool builds a System One request and hands it to the `execute`
 * function it is given. The HTTP route passes the same `executeSystemOne` path
 * that POST /v1/systemone uses, so validation, the engine, out-of-scope scoring
 * and usage attribution are identical. This module holds no transport code:
 * the stateless Streamable HTTP route lives in routes/api/v1/mcp.ts and the
 * stdio bridge in scripts/mcp-stdio.mjs.
 */
import { JevValidationError } from "./validate.ts";
import type { Answer, Question, SystemOneRequest, SystemOneResponse } from "./types.ts";

export const MCP_SERVER_NAME = "umpirix";
export const MCP_SERVER_VERSION = "0.1.0";

/** Protocol revisions this server answers, newest first. */
export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

export type JsonRpcId = string | number | null;

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string; data?: unknown } };

/** Runs one validated-or-not System One request body and returns the response. */
export type McpExecute = (body: unknown) => Promise<SystemOneResponse>;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

const MODEL_PROPERTY = {
  type: "string",
  description:
    "Optional model id (for example system-one or auto). Defaults to the server's default model.",
} as const;

const TEXT_PROPERTY = {
  type: "string",
  description: "The text to judge: a message, ticket, review, document or any other content.",
} as const;

const QUESTION_SCHEMA = {
  type: "object",
  description: "One typed question.",
  properties: {
    type: { type: "string", enum: ["choice", "score", "noul"] },
    instructions: { type: "string", description: "What to decide about the text." },
    criteria: {
      description:
        "choice: an object of option name to description (or null), or an array of option names. score: an array of level labels, lowest first. noul: omit, or { true, false } descriptions.",
    },
  },
  required: ["type", "instructions"],
} as const;

export const MCP_TOOLS = [
  {
    name: "choice",
    title: "Choose one option",
    description:
      "Classify text into exactly one of the given options. Returns the chosen option, a confidence, and a probability for every option. Use it for routing, labelling and triage instead of asking a model and parsing its reply.",
    inputSchema: {
      type: "object",
      properties: {
        text: TEXT_PROPERTY,
        question: { type: "string", description: "What to decide, e.g. 'Which team should handle this?'" },
        options: {
          description:
            "The options: an array of names, or an object mapping each name to a short description of when it applies. At least two.",
          anyOf: [
            { type: "array", items: { type: "string" }, minItems: 2 },
            { type: "object", additionalProperties: { type: ["string", "null"] } },
          ],
        },
        model: MODEL_PROPERTY,
      },
      required: ["text", "question", "options"],
    },
  },
  {
    name: "score",
    title: "Rate on a scale",
    description:
      "Rate text on an ordered scale. Returns the expected score (0 is the first level), the closest level, a confidence, and a probability for every level. Use it for urgency, severity, sentiment or quality.",
    inputSchema: {
      type: "object",
      properties: {
        text: TEXT_PROPERTY,
        question: { type: "string", description: "What to rate, e.g. 'How urgent is this?'" },
        levels: {
          type: "array",
          items: { type: "string" },
          minItems: 2,
          description: "Level labels from lowest to highest, e.g. ['low', 'medium', 'high'].",
        },
        model: MODEL_PROPERTY,
      },
      required: ["text", "question", "levels"],
    },
  },
  {
    name: "noul",
    title: "Yes or no, with a probability",
    description:
      "Answer a yes/no question about text. Returns the probability that the answer is yes (0 to 1) and the yes/no answer at 0.5. Use it for gates and flags: is this spam, is this a refund request, does this need a human.",
    inputSchema: {
      type: "object",
      properties: {
        text: TEXT_PROPERTY,
        question: { type: "string", description: "A yes/no question or a statement to verify." },
        model: MODEL_PROPERTY,
      },
      required: ["text", "question"],
    },
  },
  {
    name: "decide",
    title: "Several typed questions at once",
    description:
      "Ask several typed questions (choice, score, noul) about the same text in one call. Returns one typed answer per question name, each with probabilities. Use it when a decision needs more than one judgment.",
    inputSchema: {
      type: "object",
      properties: {
        text: TEXT_PROPERTY,
        questions: {
          type: "object",
          description: "Map of question name to question. At most 64.",
          additionalProperties: QUESTION_SCHEMA,
        },
        model: MODEL_PROPERTY,
      },
      required: ["text", "questions"],
    },
  },
] as const;

export type McpToolName = (typeof MCP_TOOLS)[number]["name"];

const TOOL_NAMES: ReadonlySet<string> = new Set(MCP_TOOLS.map((tool) => tool.name));

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidArgs(message: string): never {
  throw new JevValidationError("invalid_arguments", message);
}

function requireText(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== "string" || !value.trim()) invalidArgs(`\`${field}\` must be a non-empty string.`);
  return value as string;
}

function optionalModel(args: Record<string, unknown>): { model?: string } {
  if (args.model === undefined || args.model === null) return {};
  if (typeof args.model !== "string") invalidArgs("`model` must be a string.");
  return { model: args.model as string };
}

/** Options as a criteria map: an array of names becomes `{ name: null }`. */
function optionsToCriteria(options: unknown): Record<string, unknown> {
  if (Array.isArray(options)) {
    if (!options.every((option) => typeof option === "string" && option.trim())) {
      invalidArgs("`options` must be an array of non-empty strings or an object of name to description.");
    }
    return Object.fromEntries((options as string[]).map((option) => [option, null]));
  }
  if (isObject(options)) return options;
  return invalidArgs("`options` must be an array of names or an object of name to description.");
}

/** Normalize a `decide` question so an array of choice options is accepted. */
function normalizeQuestion(raw: unknown): unknown {
  if (!isObject(raw)) return raw;
  if (raw.type === "choice" && Array.isArray(raw.criteria)) {
    return { ...raw, criteria: optionsToCriteria(raw.criteria) };
  }
  return raw;
}

/**
 * Build the System One request body for a tool call. Shape errors in the tool
 * arguments throw JevValidationError; everything else is validated by the
 * System One path itself.
 */
export function buildToolRequest(name: McpToolName, args: Record<string, unknown>): unknown {
  const state = requireText(args, "text");
  const model = optionalModel(args);
  if (name === "decide") {
    if (!isObject(args.questions)) invalidArgs("`questions` must be an object of name to question.");
    const questions = Object.fromEntries(
      Object.entries(args.questions as Record<string, unknown>).map(([id, q]) => [id, normalizeQuestion(q)]),
    );
    return { ...model, state, questions };
  }
  const instructions = requireText(args, "question");
  if (name === "choice") {
    return {
      ...model,
      state,
      questions: { answer: { type: "choice", instructions, criteria: optionsToCriteria(args.options) } },
    };
  }
  if (name === "score") {
    if (!Array.isArray(args.levels)) invalidArgs("`levels` must be an array of level labels, lowest first.");
    return { ...model, state, questions: { answer: { type: "score", instructions, criteria: args.levels } } };
  }
  return { ...model, state, questions: { answer: { type: "noul", instructions } } };
}

/** Trust fields worth passing to an agent, when the engine set them. */
function trustFields(answer: Answer): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (answer.ood !== undefined) out.out_of_scope = answer.ood;
  if (answer.abstained) out.abstained = true;
  if (answer.escalated) out.escalated = true;
  return out;
}

/** One answer in the flat shape the tools return. */
export function presentAnswer(answer: Answer): Record<string, unknown> {
  if (answer.type === "choice") {
    return {
      type: "choice",
      choice: answer.choice,
      confidence: answer.confidence,
      probabilities: answer.probabilities,
      ...trustFields(answer),
    };
  }
  if (answer.type === "score") {
    const nearest = String(Math.round(answer.score));
    const level = answer.legend[nearest];
    return {
      type: "score",
      score: answer.score,
      ...(typeof level === "string" ? { level } : {}),
      confidence: answer.confidence,
      probabilities: answer.probabilities,
      legend: answer.legend,
      ...trustFields(answer),
    };
  }
  return {
    type: "noul",
    probability: answer.noul,
    answer: answer.noul >= 0.5 ? "yes" : "no",
    ...trustFields(answer),
  };
}

/** Which model and engine answered, for the tool result. */
function servedBy(out: SystemOneResponse): Record<string, unknown> {
  const engine = (out as { engine?: { kind?: string } }).engine;
  return { model: out.model, ...(engine?.kind ? { engine: engine.kind } : {}) };
}

function toolResult(structured: Record<string, unknown>) {
  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError: false,
  };
}

function toolError(message: string) {
  return { content: [{ type: "text", text: message }], isError: true };
}

async function callTool(params: unknown, execute: McpExecute): Promise<unknown> {
  if (!isObject(params) || typeof params.name !== "string") {
    throw new RpcError(INVALID_PARAMS, "tools/call needs `name` and `arguments`.");
  }
  if (!TOOL_NAMES.has(params.name)) {
    throw new RpcError(INVALID_PARAMS, `Unknown tool: ${params.name}`);
  }
  const name = params.name as McpToolName;
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!isObject(args)) throw new RpcError(INVALID_PARAMS, "`arguments` must be an object.");

  try {
    const out = await execute(buildToolRequest(name, args));
    if (name === "decide") {
      const answers = Object.fromEntries(
        Object.entries(out.answers).map(([id, answer]) => [id, presentAnswer(answer)]),
      );
      return toolResult({ answers, ...servedBy(out) });
    }
    const answer = out.answers.answer;
    if (!answer) return toolError("The engine returned no answer.");
    return toolResult({ ...presentAnswer(answer), ...servedBy(out) });
  } catch (err) {
    // Bad arguments are a tool-level error the model can read and correct.
    if (err instanceof JevValidationError) return toolError(err.message);
    throw err;
  }
}

class RpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function initializeResult(params: unknown) {
  const requested = isObject(params) ? params.protocolVersion : undefined;
  const protocolVersion =
    typeof requested === "string" && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : MCP_PROTOCOL_VERSIONS[0];
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: MCP_SERVER_NAME, title: "Umpirix typed decisions", version: MCP_SERVER_VERSION },
    instructions:
      "Typed decisions with probabilities. Use choice to pick one option, score to rate on a scale, noul for yes/no, and decide to ask several typed questions about the same text in one call. Branch on the returned probabilities in your own logic.",
  };
}

/** True when the message is a `tools/call` request (the only method that runs the engine). */
export function isToolCall(message: unknown): boolean {
  return isObject(message) && message.method === "tools/call";
}

/**
 * Handle one JSON-RPC message. Returns the response, or null for a
 * notification (a message without an id), which gets no reply.
 */
export async function handleMcpMessage(
  message: unknown,
  execute: McpExecute,
): Promise<JsonRpcResponse | null> {
  if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    const id = isObject(message) && isRpcId(message.id) ? message.id : null;
    return { jsonrpc: "2.0", id, error: { code: INVALID_REQUEST, message: "Not a JSON-RPC 2.0 request." } };
  }
  const isNotification = message.id === undefined;
  if (isNotification) return null;
  if (!isRpcId(message.id)) {
    return { jsonrpc: "2.0", id: null, error: { code: INVALID_REQUEST, message: "`id` must be a string or number." } };
  }
  const id = message.id;

  try {
    switch (message.method) {
      case "initialize":
        return { jsonrpc: "2.0", id, result: initializeResult(message.params) };
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
      case "tools/call":
        return { jsonrpc: "2.0", id, result: await callTool(message.params, execute) };
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: METHOD_NOT_FOUND, message: `Method not found: ${message.method}` },
        };
    }
  } catch (err) {
    if (err instanceof RpcError) {
      return { jsonrpc: "2.0", id, error: { code: err.code, message: err.message } };
    }
    const messageText = err instanceof Error ? err.message : "Internal error";
    return { jsonrpc: "2.0", id, error: { code: INTERNAL_ERROR, message: messageText } };
  }
}

function isRpcId(value: unknown): value is JsonRpcId {
  return typeof value === "string" || typeof value === "number" || value === null;
}

/** JSON-RPC error for a body that could not be parsed at all. */
export function mcpParseError(message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message } };
}

/** The System One question type, re-exported for callers that build `decide` input. */
export type McpQuestion = Question;
export type McpRequest = SystemOneRequest;
