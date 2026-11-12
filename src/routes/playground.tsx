import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { JsonPlayground } from "@/components/json-playground";
import { absUrl, pageHead, SITE_NAME } from "@/lib/seo/site";
import { SHARE_PARAM, decisionOgPath, decodeShareRequest } from "@/lib/jev/share-link";

type PlaygroundSearch = { r?: string };

const DESCRIPTION =
  "Try typed decisions in the browser: send state plus questions, get Choice, Score and Noul answers with probabilities.";

export const Route = createFileRoute("/playground")({
  validateSearch: (search: Record<string, unknown>): PlaygroundSearch => ({
    r: typeof search[SHARE_PARAM] === "string" && search[SHARE_PARAM] ? search[SHARE_PARAM] : undefined,
  }),
  head: ({ match }) => {
    const token = match.search.r;
    if (!token || !decodeShareRequest(token).ok) return pageHead("Playground", DESCRIPTION);
    // A shared decision: the OG image is rendered from the request itself, so
    // the link preview shows the top answer and its probability.
    const title = `Shared decision · ${SITE_NAME}`;
    const description = "Open to see the typed answer, then edit the request and run it yourself.";
    const image = absUrl(decisionOgPath(token));
    const url = absUrl(`/playground?${SHARE_PARAM}=${token}`);
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:type", content: "website" },
        { property: "og:site_name", content: SITE_NAME },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:url", content: url },
        { property: "og:image", content: image },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: image },
      ],
    };
  },
  component: PlayPage,
});

function PlayPage() {
  const { r } = Route.useSearch();
  const shared = r ? decodeShareRequest(r) : null;
  const initialRequest = shared?.ok ? shared.request : undefined;
  return (
    <AppShell>
      <div className="space-y-5">
        <header className="space-y-2">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-subtle">
            Playground
          </p>
          <h1 className="text-2xl font-medium tracking-tight md:text-3xl">
            {initialRequest ? "Shared decision" : "View example requests"}
          </h1>
          <p className="max-w-2xl text-sm leading-relaxed text-muted">
            JSON in, JSON out. Every run is a real POST /api/v1/systemone call,
            so it answers on the same engine your API calls use. Default model:
            system-one. Three primitives (Choice, Score, Noul) evaluated against
            one shared state. Copy link puts the request in the URL so anyone
            can rerun it.
          </p>
          {shared && !shared.ok ? (
            <p className="text-sm text-danger">
              This link's request could not be read ({shared.reason}); showing the default example.
            </p>
          ) : null}
        </header>
        <JsonPlayground initialRequest={initialRequest} />
      </div>
    </AppShell>
  );
}
