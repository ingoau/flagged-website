// Pillow's Image.resize (BICUBIC / LANCZOS, float source box), bit-exact for 8-bit images. Copied
// from the platform (src/lib/server/profile/pfp/pil.ts) so pfps here are framed exactly like there.
// Images are row-major Uint8Arrays with 1 (L) or 3 (RGB) interleaved channels.

export type Resample = 'bicubic' | 'lanczos';

const PRECISION_BITS = 32 - 8 - 2;
const SCALE = 1 << PRECISION_BITS;

const FILTERS: Record<Resample, { support: number; fn: (x: number) => number }> = {
	bicubic: {
		support: 2,
		fn: (x) => {
			const a = -0.5;
			if (x < 0) x = -x;
			if (x < 1) return ((a + 2) * x - (a + 3)) * x * x + 1;
			if (x < 2) return (((x - 5) * x + 8) * x - 4) * a;
			return 0;
		}
	},
	lanczos: {
		support: 3,
		fn: (x) => (-3 <= x && x < 3 ? sinc(x) * sinc(x / 3) : 0)
	}
};

function sinc(x: number) {
	if (x === 0) return 1;
	x *= Math.PI;
	return Math.sin(x) / x;
}

/** Resample.c precompute_coeffs + normalize_coeffs_8bpc: per output pixel, first source index, tap count and fixed-point weights. */
function coeffs(inSize: number, in0: number, in1: number, outSize: number, filter: Resample) {
	const f = FILTERS[filter];
	const scale = Math.fround(in1 - in0) / outSize;
	const filterscale = Math.max(scale, 1);
	const support = f.support * filterscale;
	const ksize = Math.ceil(support) * 2 + 1;
	const bounds = new Int32Array(outSize * 2);
	const kk = new Int32Array(outSize * ksize);
	const w = new Float64Array(ksize);
	const ss = 1 / filterscale;
	for (let xx = 0; xx < outSize; xx++) {
		const center = in0 + (xx + 0.5) * scale;
		const xmin = Math.max(0, Math.trunc(center - support + 0.5));
		const xmax = Math.min(inSize, Math.trunc(center + support + 0.5)) - xmin;
		let ww = 0;
		for (let x = 0; x < xmax; x++) {
			w[x] = f.fn((x + xmin - center + 0.5) * ss);
			ww += w[x];
		}
		for (let x = 0; x < xmax; x++) {
			const k = ww !== 0 ? w[x] / ww : w[x];
			kk[xx * ksize + x] = k < 0 ? Math.trunc(-0.5 + k * SCALE) : Math.trunc(0.5 + k * SCALE);
		}
		bounds[xx * 2] = xmin;
		bounds[xx * 2 + 1] = xmax;
	}
	return { ksize, bounds, kk };
}

function clip8(ss: number) {
	const v = Math.floor(ss / SCALE);
	return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * Image.resize(size, resample, box): separable two-pass resample (horizontal first, 8-bit
 * intermediate), exactly as Pillow does it. `box` is the source region (floats, like PIL).
 */
export function resize(
	src: Uint8Array,
	w: number,
	h: number,
	channels: number,
	outW: number,
	outH: number,
	filter: Resample,
	box: [number, number, number, number] = [0, 0, w, h]
): Uint8Array {
	const [bx0, by0, bx1, by1] = box.map(Math.fround);
	if (outW === w && outH === h && bx0 === 0 && by0 === 0 && bx1 === w && by1 === h) return src.slice();
	const needH = outW !== w || bx0 !== 0 || bx1 !== outW;
	const needV = outH !== h || by0 !== 0 || by1 !== outH;
	const hz = coeffs(w, bx0, bx1, outW, filter);
	const vt = coeffs(h, by0, by1, outH, filter);
	const half = 1 << (PRECISION_BITS - 1);

	let img = src;
	let iw = w;
	const vb = vt.bounds.slice();
	if (needH) {
		const yFirst = vb[0];
		const yLast = vb[outH * 2 - 2] + vb[outH * 2 - 1];
		for (let i = 0; i < outH; i++) vb[i * 2] -= yFirst;
		const th = yLast - yFirst;
		const tmp = new Uint8Array(outW * th * channels);
		for (let y = 0; y < th; y++) {
			const row = (y + yFirst) * w * channels;
			for (let xx = 0; xx < outW; xx++) {
				const xmin = hz.bounds[xx * 2];
				const xmax = hz.bounds[xx * 2 + 1];
				const k = xx * hz.ksize;
				for (let c = 0; c < channels; c++) {
					let ss = half;
					for (let x = 0; x < xmax; x++) ss += src[row + (x + xmin) * channels + c] * hz.kk[k + x];
					tmp[(y * outW + xx) * channels + c] = clip8(ss);
				}
			}
		}
		img = tmp;
		iw = outW;
	}
	if (!needV) return img === src ? src.slice() : img;
	const out = new Uint8Array(iw * outH * channels);
	for (let yy = 0; yy < outH; yy++) {
		const ymin = vb[yy * 2];
		const ymax = vt.bounds[yy * 2 + 1];
		const k = yy * vt.ksize;
		for (let xx = 0; xx < iw; xx++) {
			for (let c = 0; c < channels; c++) {
				let ss = half;
				for (let y = 0; y < ymax; y++) ss += img[((y + ymin) * iw + xx) * channels + c] * vt.kk[k + y];
				out[(yy * iw + xx) * channels + c] = clip8(ss);
			}
		}
	}
	return out;
}
