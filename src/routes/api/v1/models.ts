import { createFileRoute } from "@tanstack/react-router";
import { MODEL_CARDS, wireModels } from "@/lib/jev/models";
import { requestIdFor, withRequestId } from "@/lib/jev/request-id";

export const Route = createFileRoute("/api/v1/models")({
  server: {
    handlers: {
      // `models` is the list shape the TypeSafe SDKs parse (`client.models.list()`);
      // `data` keeps the full OpenJev model cards for the console and older clients.
      GET: async ({ request }) =>
        withRequestId(
          Response.json({ object: "list", models: wireModels(), data: MODEL_CARDS }),
          requestIdFor(request),
        ),
    },
  },
});
