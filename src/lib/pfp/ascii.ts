// The ASCII pfp style, copied from the platform (src/lib/server/profile/pfp/glyph-art.ts and
// shared.ts) with only what this style needs. It runs in the browser: no Node APIs, no I/O.
// Output is a 512×512 SVG string, identical to the platform's for the same 256 rasters.
import { COLORS, WORDMARK_BOX, WORDMARK_BRACES, WORDMARK_LETTERS } from "./brand";

const S = 512;
const N = 256;

/** The rasters the style samples: the framed photo and person mask, both 256×256. */
export type AsciiSource = {
  /** 256×256 RGB bytes, row-major. */
  rgb256: Uint8Array;
  /** 256×256 mask bytes, 255 = person. All 255 here: this site doesn't remove backgrounds. */
  mask256: Uint8Array;
};

const C = { bg: COLORS.ink, fg: COLORS.paper, green: COLORS.green };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const f1 = (n: number) => +n.toFixed(1);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/** Rounds to 0.1 like f1, but half-up (Math.round): kept as is so output stays identical to the prototype. */
const r1 = (v: number) => Math.round(v * 10) / 10;

const svg = (body: string, defs = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}"><defs>${defs}</defs>${body}</svg>`;

// ---------------------------------------------------------------- brand wordmark
const WORDMARK_ASPECT = WORDMARK_BOX.h / WORDMARK_BOX.w;
function wordmark(x: number, y: number, w: number) {
  const k = w / WORDMARK_BOX.w;
  return `<g transform="translate(${x} ${y}) scale(${k}) translate(${-WORDMARK_BOX.x} ${-WORDMARK_BOX.y})" ><g fill="${C.fg}">${WORDMARK_LETTERS}</g><g fill="${C.green}">${WORDMARK_BRACES}</g></g>`;
}

/** Dark fade over the bottom band with a gently curved edge (the rim of a huge circle off the bottom-left). */
const cornerFade = (a = 0.8, id = "cfd") => {
  const R0 = 900,
    band = 270,
    cx = -0.177 * R0,
    cy = S + 0.984 * R0,
    r = R0 + band,
    t0 = R0 / r;
  const stops = [
    [0, 1],
    ...Array.from({ length: 15 }, (_, i) => {
      const u = i / 14;
      return [t0 + (1 - t0) * u, 1 - u * u * (3 - 2 * u)];
    }),
  ];
  return (
    `<defs><radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${f1(cx)}" cy="${f1(cy)}" r="${r}">` +
    stops
      .map(
        ([o, k]) =>
          `<stop offset="${Math.round(o * 10000) / 10000}" stop-color="${C.bg}" stop-opacity="${Math.round(a * k * 1000) / 1000}"/>`,
      )
      .join("") +
    `</radialGradient></defs><rect width="${S}" height="${S}" fill="url(#${id})"/>`
  );
};

/** The common signature: left-aligned wordmark (x 40, 236 wide, bottom edge at 470) on the corner fade. */
const signature = (a = 0.8) => {
  const w = 236,
    bottom = 470;
  return cornerFade(a) + wordmark(40, f1(bottom - w * WORDMARK_ASPECT), w);
};

// ---------------------------------------------------------------- tone mapping
/** Sample at canvas coords (0..512): rgb 0–255 and person 0–1, nearest-neighbour over the 256 rasters. */
function sampler({ rgb256, mask256 }: AsciiSource) {
  return (x: number, y: number) => {
    const i = Math.max(0, Math.min(255, Math.floor(x / 2))),
      j = Math.max(0, Math.min(255, Math.floor(y / 2)));
    const o = (j * 256 + i) * 3;
    return { r: rgb256[o], g: rgb256[o + 1], b: rgb256[o + 2], person: mask256[j * 256 + i] / 255 };
  };
}

function boxBlur(src: Float32Array, r: number) {
  const I = new Float64Array((N + 1) * (N + 1));
  for (let j = 0; j < N; j++) {
    let row = 0;
    for (let i = 0; i < N; i++) {
      row += src[j * N + i];
      I[(j + 1) * (N + 1) + i + 1] = I[j * (N + 1) + i + 1] + row;
    }
  }
  const out = new Float32Array(N * N);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const x0 = Math.max(0, i - r),
        x1 = Math.min(N, i + r + 1),
        y0 = Math.max(0, j - r),
        y1 = Math.min(N, j + r + 1);
      out[j * N + i] =
        (I[y1 * (N + 1) + x1] - I[y0 * (N + 1) + x1] - I[y1 * (N + 1) + x0] + I[y0 * (N + 1) + x0]) /
        ((x1 - x0) * (y1 - y0));
    }
  return out;
}

/** Contrast-corrected brightness (0..1) on the 256 grid; returns the cell-average lookup. */
function toneMap(src: AsciiSource) {
  const px = sampler(src);
  const Lr = new Float32Array(N * N),
    Pm = new Float32Array(N * N);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const s = px(i * 2 + 1, j * 2 + 1);
      // warm-weighted luminance: skin is red/orange, so this separates face from shadow better than Rec.709
      Lr[j * N + i] = (0.5 * s.r + 0.4 * s.g + 0.1 * s.b) / 255;
      Pm[j * N + i] = s.person;
    }
  const mean = boxBlur(Lr, 14),
    mean2 = boxBlur(
      Lr.map((v) => v * v),
      14,
    ),
    Pb = boxBlur(Pm, 3);
  const T = new Float32Array(N * N);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const k = j * N + i,
        L = Lr[k],
        m = mean[k],
        sd = Math.sqrt(Math.max(0, mean2[k] - m * m));
      const local = clamp01(0.5 + (L - m) / (3.2 * sd + 0.05));
      const glob = Math.pow(clamp01((L - 0.03) / 0.8), 0.85);
      const lw = 0.1 + 0.35 * Pb[k];
      let v = lw * local + (1 - lw) * glob;
      // subject brighter than the background
      v *= 0.62 + 0.38 * Pb[k];
      v = clamp01(v);
      v = v * v * (3 - 2 * v) * 0.6 + v * 0.4;
      T[k] = clamp01(v);
    }
  const tone = (x: number, y: number) =>
    T[Math.max(0, Math.min(N - 1, Math.floor(y / 2))) * N + Math.max(0, Math.min(N - 1, Math.floor(x / 2)))];
  /** average tone over a canvas-space cell */
  return (x: number, y: number, w: number, h: number) => {
    let s = 0,
      n = 0;
    for (let yy = y; yy < y + h; yy += 2)
      for (let xx = x; xx < x + w; xx += 2) {
        s += tone(xx, yy);
        n++;
      }
    return n ? s / n : tone(x, y);
  };
}
/** extra levels stretch for sparse glyph renders */
const lev = (t: number, lo = 0.12, hi = 0.85, g = 0.85) => Math.pow(clamp01((t - lo) / (hi - lo)), g);

// Geist Mono advance = 0.6em. One <text> per (row, style) with an x list (cheap to render).
type Cellpick = { ch: string; style: string };
function textGrid(
  fs: number,
  lh: number,
  pick: (x: number, y: number, w: number, h: number) => Cellpick,
  styles: (s: string) => string,
) {
  const cw = fs * 0.6,
    cols = Math.ceil(S / cw),
    rows = Math.ceil(S / lh);
  let out = "";
  for (let r = 0; r < rows; r++) {
    const groups = new Map<string, { xs: number[]; s: string }>();
    for (let c = 0; c < cols; c++) {
      const x = c * cw,
        y = r * lh;
      const g = pick(x, y, cw, lh);
      if (g.ch === " ") continue;
      const k = groups.get(g.style) ?? { xs: [], s: "" };
      k.xs.push(r1(x));
      k.s += g.ch;
      groups.set(g.style, k);
    }
    for (const [st, g] of groups) {
      out += `<text x="${g.xs.join(" ")}" y="${r1(r * lh + lh * 0.78)}" ${styles(st)}>${esc(g.s)}</text>`;
    }
  }
  return `<g font-family="Geist Mono" font-size="${fs}">${out}</g>`;
}

/** Full-frame green phosphor ASCII: a 512×512 SVG document. */
export function ascii(src: AsciiSource): string {
  const toneC = toneMap(src);
  const chars = " .,:;-=+*x%#@";
  const shades = ["#123f0b", "#1a6b0c", "#239a0e", C.green, "#74e852", "#c8ffb5", "#f2fff0"];
  const body = textGrid(
    9,
    9.5,
    (x, y, w, h) => {
      const t = lev(toneC(x, y, w, h));
      const ch = chars[Math.min(chars.length - 1, Math.floor(t * chars.length))];
      return { ch, style: String(Math.min(6, Math.floor(t * 7))) };
    },
    (s) => `fill="${shades[+s]}"`,
  );
  return svg(
    `<rect width="${S}" height="${S}" fill="${C.bg}"/><g filter="url(#ph)">${body}</g>` + signature(),
    `<filter id="ph" x="0" y="0" width="100%" height="100%"><feGaussianBlur stdDeviation="1.6" result="b"/><feColorMatrix in="b" type="matrix" values="0 0 0 0 0.18  0 0 0 0 0.8  0 0 0 0 0.06  0 0 0 .45 0"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>`,
  );
}
