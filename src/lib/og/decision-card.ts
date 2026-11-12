/**
 * OG card for a shared decision: a 1200×630 PNG showing the state excerpt, the
 * top answers with their probabilities, and which engine answered.
 *
 * Layout is hand-computed for a monospace face (IBM Plex Mono advances exactly
 * 0.6 em per glyph), so the SVG needs no layout engine; `@resvg/resvg-wasm`
 * rasterizes it with the embedded font. Pure data in, bytes out — no DOM.
 */
import type { Answer, SystemOneResponse } from "@/lib/jev/types";
import { legendLabel } from "@/lib/jev/types";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/** Monospace advance as a fraction of font size (IBM Plex Mono: 600/1000). */
const ADVANCE = 0.6;
const FONT = "IBM Plex Mono";
const MAX_ROWS = 3;

const COLORS = {
  bg: "#09090b",
  surface: "#18181b",
  track: "#27272a",
  fg: "#fafafa",
  muted: "#a1a1aa",
  subtle: "#71717a",
  choice: "#60a5fa",
  score: "#f59e0b",
  noul: "#34d399",
} as const;

export type AnswerRow = {
  readonly id: string;
  readonly type: Answer["type"];
  /** The headline value, e.g. "billing", "3 · deliberate", "yes". */
  readonly value: string;
  /** Probability of the headline value in [0, 1]. */
  readonly probability: number;
};

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Clip to `max` glyphs with an ellipsis. */
export function clip(s: string, max: number): string {
  const flat = s.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** How many glyphs of `size` px fit in `width` px of monospace text. */
export function glyphsFor(width: number, size: number): number {
  return Math.floor(width / (size * ADVANCE));
}

/** Reduce an answer to its headline value and the probability behind it. */
export function answerRow(id: string, answer: Answer): AnswerRow {
  if (answer.type === "noul") {
    const yes = answer.noul >= 0.5;
    return {
      id,
      type: "noul",
      value: yes ? "yes" : "no",
      probability: yes ? answer.noul : 1 - answer.noul,
    };
  }
  if (answer.type === "choice") {
    return {
      id,
      type: "choice",
      value: answer.choice,
      probability: answer.probabilities[answer.choice] ?? answer.confidence,
    };
  }
  const level = Math.round(answer.score);
  const label = legendLabel(answer.legend[String(level)]);
  const prob = answer.probabilities[String(level)] ?? answer.confidence;
  return {
    id,
    type: "score",
    value: label ? `${level} · ${label}` : String(level),
    probability: prob,
  };
}

/** Flatten a state (string or object) into one line of text for the card. */
export function stateExcerpt(state: unknown): string {
  if (typeof state === "string") return state;
  if (state && typeof state === "object") {
    return Object.entries(state as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
      .join("  ·  ");
  }
  return String(state ?? "");
}

export type DecisionCardInput = {
  readonly state: unknown;
  readonly response: SystemOneResponse;
  /** Host shown in the footer, e.g. "localhost:8080". */
  readonly host: string;
};

function pct(p: number): string {
  return `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
}

function engineLabel(res: SystemOneResponse): string {
  const kind = res.engine?.kind;
  return kind ? `${res.model} · ${kind}` : res.model;
}

/** Build the SVG document for a decision card. */
export function decisionCardSvg(input: DecisionCardInput): string {
  const { response } = input;
  const rows = Object.entries(response.answers)
    .slice(0, MAX_ROWS)
    .map(([id, a]) => answerRow(id, a));
  const extra = Object.keys(response.answers).length - rows.length;

  const pad = 64;
  const inner = OG_WIDTH - pad * 2;

  // Header: brand on the left, engine on the right.
  const headerSize = 20;
  const brand = "UMPIRIX · SYSTEM ONE";
  const engine = clip(engineLabel(response), glyphsFor(inner * 0.5, headerSize));

  // State excerpt: up to two lines.
  const stateSize = 26;
  const perLine = glyphsFor(inner, stateSize);
  const flat = stateExcerpt(input.state).replace(/\s+/g, " ").trim();
  const line1 = flat.slice(0, perLine);
  const rest = flat.slice(perLine);
  const line2 = rest ? clip(rest, perLine) : "";

  // Answer rows.
  const rowTop = 230;
  const rowGap = 108;
  const idSize = 20;
  const valueSize = 40;
  const barY = 74;
  const barH = 8;
  const pctSize = 28;
  const pctWidth = pctSize * ADVANCE * 4; // "100%"
  const barW = inner - pctWidth - 24;

  const rowSvg = rows
    .map((r, i) => {
      const y = rowTop + i * rowGap;
      const tone = COLORS[r.type];
      const idText = clip(`${r.id}`, glyphsFor(inner * 0.6, idSize));
      const valueText = clip(r.value, glyphsFor(inner - pctWidth - 24, valueSize));
      const fill = Math.max(2, Math.round(barW * Math.max(0, Math.min(1, r.probability))));
      return `
  <g transform="translate(${pad} ${y})">
    <text x="0" y="0" font-size="${idSize}" fill="${COLORS.muted}">${esc(idText)}</text>
    <text x="${inner}" y="0" text-anchor="end" font-size="${idSize - 4}" fill="${tone}" letter-spacing="2">${r.type.toUpperCase()}</text>
    <text x="0" y="46" font-size="${valueSize}" fill="${COLORS.fg}">${esc(valueText)}</text>
    <text x="${inner}" y="46" text-anchor="end" font-size="${pctSize}" fill="${COLORS.fg}">${pct(r.probability)}</text>
    <rect x="0" y="${barY}" width="${barW}" height="${barH}" rx="4" fill="${COLORS.track}"/>
    <rect x="0" y="${barY}" width="${fill}" height="${barH}" rx="4" fill="${tone}"/>
  </g>`;
    })
    .join("");

  const footerSize = 20;
  const footer = clip(`Run it yourself → ${input.host}/playground`, glyphsFor(inner * 0.7, footerSize));
  const more = extra > 0 ? `+${extra} more` : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}" font-family="${FONT}" font-weight="500">
  <rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="${COLORS.bg}"/>
  <rect x="${pad / 2}" y="${pad / 2}" width="${OG_WIDTH - pad}" height="${OG_HEIGHT - pad}" rx="16" fill="${COLORS.surface}"/>
  <text x="${pad}" y="${pad + 28}" font-size="${headerSize}" fill="${COLORS.fg}" letter-spacing="3">${esc(brand)}</text>
  <text x="${OG_WIDTH - pad}" y="${pad + 28}" text-anchor="end" font-size="${headerSize}" fill="${COLORS.subtle}">${esc(engine)}</text>
  <text x="${pad}" y="${pad + 92}" font-size="${stateSize}" fill="${COLORS.muted}">${esc(line1)}</text>
  <text x="${pad}" y="${pad + 92 + stateSize * 1.35}" font-size="${stateSize}" fill="${COLORS.muted}">${esc(line2)}</text>
  ${rowSvg}
  <text x="${pad}" y="${OG_HEIGHT - pad + 4}" font-size="${footerSize}" fill="${COLORS.subtle}">${esc(footer)}</text>
  <text x="${OG_WIDTH - pad}" y="${OG_HEIGHT - pad + 4}" text-anchor="end" font-size="${footerSize}" fill="${COLORS.subtle}">${esc(more)}</text>
</svg>`;
}

/** Card shown when the token could not be decoded or the engine rejected it. */
export function errorCardSvg(message: string, host: string): string {
  const pad = 64;
  const msg = clip(message, glyphsFor(OG_WIDTH - pad * 2, 28));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}" font-family="${FONT}" font-weight="500">
  <rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="${COLORS.bg}"/>
  <rect x="${pad / 2}" y="${pad / 2}" width="${OG_WIDTH - pad}" height="${OG_HEIGHT - pad}" rx="16" fill="${COLORS.surface}"/>
  <text x="${pad}" y="${pad + 28}" font-size="20" fill="${COLORS.fg}" letter-spacing="3">UMPIRIX · SYSTEM ONE</text>
  <text x="${pad}" y="${OG_HEIGHT / 2}" font-size="28" fill="${COLORS.muted}">${esc(msg)}</text>
  <text x="${pad}" y="${OG_HEIGHT - pad + 4}" font-size="20" fill="${COLORS.subtle}">${esc(`${host}/playground`)}</text>
</svg>`;
}
