// Browser side of the pfp generator: decode a photo, frame it like the platform does (centred
// square crop, Pillow LANCZOS to 512, then BICUBIC to 256), render the ASCII SVG and rasterise it.
// Nothing here leaves the browser; only "Apply in Slack" uploads the finished PNG.
import fontUrl from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url";
import { ascii } from "./ascii";
import { resize } from "./pil";

const S = 512;
/** Larger photos are shrunk by the browser first so the exact (pure-JS) resampler stays quick. */
const MAX_EXACT_SIDE = 2048;
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

/** ImageOps.fit's centred crop box (centering 0.5, no bleed) for a square output. */
function fitBox(w: number, h: number): [number, number, number, number] {
  const side = Math.min(w, h);
  const left = (w - side) * 0.5;
  const top = (h - side) * 0.5;
  return [left, top, left + side, top + side];
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This browser can't draw images.");
  return { c, ctx };
}

/** First frame of any image the browser can decode, EXIF orientation applied, as RGB bytes. */
async function decode(blob: Blob): Promise<{ rgb: Uint8Array; w: number; h: number }> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    throw new Error("That file isn't an image this browser can open.");
  }
  const long = Math.max(bmp.width, bmp.height);
  const k = long > MAX_EXACT_SIDE ? MAX_EXACT_SIDE / long : 1;
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const { ctx } = canvas(w, h);
  // transparent areas become black, like PIL's convert('RGB')
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }
  return { rgb, w, h };
}

export type Prepared = {
  /** The 512×512 framed photo as JPEG: what's kept as the original when applying in Slack. */
  framedJpeg: Blob;
  svg: string;
};

/** Photo → framed 512 photo and the ASCII SVG. */
export async function prepare(photo: Blob): Promise<Prepared> {
  const { rgb, w, h } = await decode(photo);
  const framed = resize(rgb, w, h, 3, S, S, "lanczos", fitBox(w, h));
  const rgb256 = resize(framed, S, S, 3, 256, 256, "bicubic");
  const mask256 = new Uint8Array(256 * 256).fill(255);
  const svg = ascii({ rgb256, mask256 });

  const { c, ctx } = canvas(S, S);
  const img = ctx.createImageData(S, S);
  for (let i = 0, j = 0; j < framed.length; i += 4, j += 3) {
    img.data[i] = framed[j];
    img.data[i + 1] = framed[j + 1];
    img.data[i + 2] = framed[j + 2];
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const framedJpeg = await toBlob(c, "image/jpeg", 0.92);
  return { framedJpeg, svg };
}

function toBlob(c: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob>((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't encode the image."))), type, quality),
  );
}

/** The SVG asks for "Geist Mono"; the page loads the variable font under another name, so register it for the inline preview. */
export function usePageFont() {
  if (document.querySelector("style[data-pfp-font]")) return;
  const style = document.createElement("style");
  style.dataset.pfpFont = "";
  style.textContent = `@font-face{font-family:"Geist Mono";src:url(${fontUrl}) format("woff2");font-weight:100 900;}`;
  document.head.appendChild(style);
}

let fontCss: Promise<string> | null = null;
/** @font-face for Geist Mono as a data URI: an SVG drawn as an image can't load fonts from the page. */
function embeddedFont(): Promise<string> {
  fontCss ??= fetch(fontUrl)
    .then((r) => {
      if (!r.ok) throw new Error(`font ${r.status}`);
      return r.blob();
    })
    .then(
      (b) =>
        new Promise<string>((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result));
          fr.onerror = () => reject(fr.error);
          fr.readAsDataURL(b);
        }),
    )
    .then((uri) => `@font-face{font-family:"Geist Mono";src:url(${uri}) format("woff2");font-weight:100 900;}`)
    .catch((e) => {
      fontCss = null;
      throw e;
    });
  return fontCss;
}

/** Rasterise a 512 pfp SVG to a size×size PNG. */
export async function rasterize(svg: string, size = 1024): Promise<Blob> {
  const css = await embeddedFont();
  const withFont = svg.replace("<defs>", `<defs><style>${css}</style>`);
  const url = URL.createObjectURL(new Blob([withFont], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const { c, ctx } = canvas(size, size);
    ctx.drawImage(img, 0, 0, size, size);
    return await toBlob(c, "image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}
