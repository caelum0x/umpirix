import { createServerFn } from "@tanstack/react-start";
import { executeSystemOne } from "./run";
import { llmAvailable } from "./llm.server";
import { JevValidationError } from "./validate";
import type { SystemOneResponse } from "./types";
import { MODEL_CARDS } from "./models";

export const askSystemOne = createServerFn({ method: "POST" })
  .validator((input: unknown) => input)
  .handler(async ({ data }): Promise<SystemOneResponse> => {
    return executeSystemOne(data, { path: "askSystemOne" });
  });

export const grokStatus = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ available: boolean }> => {
    return { available: llmAvailable() };
  },
);

export const listModelsFn = createServerFn({ method: "GET" }).handler(
  async () => MODEL_CARDS,
);

/** One FastAPI-style validation entry, the shape the TypeSafe API uses in `detail`. */
export type ErrorDetail = { loc: (string | number)[]; msg: string; type: string };

export type ErrorPayload = {
  error: { type: string; message: string };
  /** Present on request errors, so clients that read `detail` get the same message. */
  detail?: ErrorDetail[];
};

/**
 * Turn a thrown error into the JSON error envelope.
 *
 * `error.{type,message}` is the OpenJev envelope every client reads. Request
 * errors also carry `detail: [{ loc, msg, type }]`, the list shape the TypeSafe
 * API returns for validation failures. A body that is not JSON is a request
 * error (`invalid_request`), not an internal one.
 */
export function errorPayload(err: unknown): ErrorPayload {
  if (err instanceof JevValidationError) {
    return {
      error: { type: err.type, message: err.message },
      detail: [{ loc: ["body"], msg: err.message, type: err.type }],
    };
  }
  if (err instanceof SyntaxError) {
    const message = `Request body must be valid JSON (${err.message}).`;
    return {
      error: { type: "invalid_request", message },
      detail: [{ loc: ["body"], msg: message, type: "invalid_request" }],
    };
  }
  const message = err instanceof Error ? err.message : "Internal error";
  return { error: { type: "internal", message } };
}
