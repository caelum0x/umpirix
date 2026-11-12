import { createFileRoute } from "@tanstack/react-router";
import { executeSystemOne } from "@/lib/jev/run";
import { SHARE_PARAM, decodeShareRequest } from "@/lib/jev/share-link";
import { decisionCardSvg, errorCardSvg } from "@/lib/og/decision-card";
import { svgToPng } from "@/lib/og/render.server";

/**
 * GET /api/v1/og/decision?r=<base64url request>
 *
 * The OpenGraph image behind a shared playground link: decodes the request,
 * runs it on this deployment's engine, and returns a 1200×630 PNG showing the
 * state excerpt, the top answers and their probabilities. Crawlers (Slack, X,
 * LinkedIn, Discord) fetch this when someone pastes a `/playground?r=…` link,
 * so the preview shows the decision itself instead of a generic banner.
 *
 * Errors (bad token, invalid request) still return a PNG — a card that says
 * what went wrong — so the link preview never breaks with a broken image.
 */
const PNG_HEADERS = {
  "Content-Type": "image/png",
  "Cache-Control": "public, max-age=3600, s-maxage=86400",
} as const;

function hostOf(request: Request): string {
  try {
    return new URL(request.url).host;
  } catch {
    return "";
  }
}

async function png(svg: string, status = 200): Promise<Response> {
  const bytes = await svgToPng(svg);
  return new Response(new Uint8Array(bytes), { status, headers: PNG_HEADERS });
}

export const Route = createFileRoute("/api/v1/og/decision")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const host = hostOf(request);
        const token = new URL(request.url).searchParams.get(SHARE_PARAM);
        const decoded = decodeShareRequest(token);
        if (!decoded.ok) return png(errorCardSvg(`No decision here: ${decoded.reason}.`, host), 400);
        try {
          const response = await executeSystemOne(decoded.request, {
            key: "anon",
            path: "/api/v1/og/decision",
          });
          return png(decisionCardSvg({ state: decoded.request.state, response, host }));
        } catch (err) {
          const message = err instanceof Error ? err.message : "request rejected";
          return png(errorCardSvg(`Invalid request: ${message}`, host), 400);
        }
      },
    },
  },
});
