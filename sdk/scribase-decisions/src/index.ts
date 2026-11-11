/**
 * @scribase/decisions
 *
 * Scribase-named entry point for OpenJev's `@openjev/sdk` client. Every
 * export below is a direct re-export of `@openjev/sdk` (see NOTICE) — this
 * package adds no new wire behavior, only Scribase-branded names so the
 * client reads naturally next to other Scribase primitives (`scribase`,
 * `@scribase/mail`-style imports). The wire contract stays Jev-compatible:
 * identical request/response shapes to TypeSafe AI's `/v1/systemone` API.
 *
 * Scribase did not build Jev. OpenJev is an independent, Apache-2.0
 * open-source fork of TypeSafe's Jev ("System One") engine and SDKs,
 * maintained by the Scribase team.
 */

export {
  APIPromise,
  type WithResponse,
  OpenJevClient,
  /** Scribase-named alias for {@link OpenJevClient}. Same class, same behavior. */
  OpenJevClient as ScribaseDecisionsClient,
  ENV,
  type EnvVar,
  APIConnectionError,
  APIError,
  APITimeoutError,
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  InternalServerError,
  NotFoundError,
  OpenJevError,
  PermissionDeniedError,
  RateLimitError,
  UnprocessableEntityError,
  LOG_LEVELS,
  choice,
  noul,
  score,
  type Models,
  type Shadow,
  VERSION as OPENJEV_SDK_VERSION,
} from "@openjev/sdk";

/** This wrapper's own version, independent of the wrapped @openjev/sdk version. */
export const VERSION = "0.1.0";
