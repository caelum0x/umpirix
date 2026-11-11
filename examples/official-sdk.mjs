#!/usr/bin/env node
// openjev example: the official TypeSafe JavaScript SDK, pointed at OpenJev.
//
// Nothing here imports OpenJev code. It is the unmodified `@typesafe-ai/sdk`
// package from npm with its base URL set to a local OpenJev server. Request
// bodies of 1 KiB or more are sent zstd-compressed by the SDK; the last call
// below sends one.
//
//   npm install @typesafe-ai/sdk
//   npm run dev                       # or: docker compose up
//   TYPESAFE_BASE_URL=http://localhost:8080 node examples/official-sdk.mjs
//
// The SDK insists on an API key, so any placeholder value works against a
// self-hosted server that does not issue keys.

import { BadRequestError, choice, noul, score, TypeSafeClient } from "@typesafe-ai/sdk";

const baseURL = process.env.TYPESAFE_BASE_URL ?? "http://localhost:8080";
const apiKey = process.env.TYPESAFE_API_KEY ?? "not-needed-for-self-host";
const TICKET = "I was charged twice for order A-104, please refund the duplicate.";

const client = new TypeSafeClient({ baseURL, apiKey });
console.log(`Server: ${baseURL}`);

const picked = await client.systemOne({
  state: TICKET,
  questions: {
    department: choice("Which team should handle this?", {
      billing: "Payments, refunds, invoices.",
      technical: "Bugs, crashes, outages.",
      sales: "Pricing, plans, upgrades.",
    }),
  },
});
const { department } = picked.answers;
console.log(`choice   ${department.choice}  confidence=${department.confidence}`, department.probabilities);

const rated = await client.systemOne({
  state: TICKET,
  questions: { urgency: score("How urgent is this ticket?", ["low", "medium", "high", "critical"]) },
});
console.log(`score    ${rated.answers.urgency.score}`, rated.answers.urgency.probabilities);

const flagged = await client.systemOne({
  state: TICKET,
  questions: { isRefund: noul("Is the customer asking for a refund?") },
});
console.log(`noul     ${flagged.answers.isRefund.noul}`);

// Several typed questions over a structured state, answered in one request.
const { data: multi, requestId } = await client
  .systemOne({
    state: { ticket: TICKET, order: { id: "A-104", amount: 49 } },
    questions: {
      department: choice("Which team should handle this?", { billing: null, technical: null, sales: null }),
      urgency: score("How urgent is this ticket?", ["low", "medium", "high"]),
      isRefund: noul("Is the customer asking for a refund?"),
    },
  })
  .withResponse();
console.log(
  `multi    department=${multi.answers.department.choice} urgency=${multi.answers.urgency.score} ` +
    `isRefund=${multi.answers.isRefund.noul} model=${multi.model} requestId=${requestId}`,
);

const models = await client.models.list();
console.log(`models   ${models.map((model) => model.name).join(", ")}`);

// A request the server rejects: a Choice needs at least two options.
try {
  await client.systemOne({
    state: TICKET,
    questions: { department: choice("Which team?", { billing: null }) },
  });
} catch (error) {
  if (!(error instanceof BadRequestError)) throw error;
  console.log(`invalid  ${error.status} ${error.body.error.message} requestId=${error.requestId}`);
}

// A state over 1 KiB, which the SDK compresses with zstd before sending.
const long = await client.systemOne({
  state: Array.from({ length: 40 }, (_, i) => `Message ${i + 1}: ${TICKET}`).join("\n"),
  questions: { isRefund: noul("Is the customer asking for a refund?") },
});
console.log(`zstd     isRefund=${long.answers.isRefund.noul}`);
