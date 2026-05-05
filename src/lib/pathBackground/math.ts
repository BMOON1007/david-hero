/**
 * Shared math utilities for PathBackground engine.
 * Cubic Hermite splines, LUT sampling, color parsing.
 */

/** Cubic Hermite spline with Fritsch-Carlson tangent limiting (C1-smooth, no overshoot). */
export function mkSpline(pts: [number, number][]): (s: number) => number {
  const n = pts.length;
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++)
    d[i] = (pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]);

  const m = [d[0]];
  for (let i = 1; i < n - 1; i++)
    m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  m[n - 1] = d[n - 2];

  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) < 1e-12) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i],
      b = m[i + 1] / d[i],
      r = a * a + b * b;
    if (r > 9) {
      const c = 3 / Math.sqrt(r);
      m[i] = c * a * d[i];
      m[i + 1] = c * b * d[i];
    }
  }

  return function (s: number): number {
    if (s <= pts[0][0]) return pts[0][1];
    if (s >= pts[n - 1][0]) return pts[n - 1][1];
    let i = 0;
    while (i < n - 2 && pts[i + 1][0] < s) i++;
    const h = pts[i + 1][0] - pts[i][0],
      t = (s - pts[i][0]) / h,
      t2 = t * t,
      t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * pts[i][1] +
      (t3 - 2 * t2 + t) * h * m[i] +
      (-2 * t3 + 3 * t2) * pts[i + 1][1] +
      (t3 - t2) * h * m[i + 1]
    );
  };
}

/** Pre-compute a Float32Array LUT from a spline function for fast sampling. */
export function mkSplineLUT(fn: (s: number) => number, size = 1024): Float32Array {
  const values = new Float32Array(size);
  const last = size - 1;
  for (let i = 0; i < size; i++) values[i] = fn(i / last);
  return values;
}

/** Sample a pre-computed LUT with linear interpolation. */
export function sampleLUT(values: Float32Array, s: number): number {
  if (s <= 0) return values[0];
  const last = values.length - 1;
  if (s >= 1) return values[last];
  const x = s * last;
  const i = x | 0;
  const f = x - i;
  return values[i] + (values[i + 1] - values[i]) * f;
}

/** Parse a hex color string (#rrggbb) into normalized RGB. */
export function hexToRGB(h: string): { r: number; g: number; b: number } {
  const n = parseInt(h.slice(1), 16);
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
  };
}

/** Ease-out cubic entrance ramp. Returns 0 before start, 1 after end. */
export function entranceRamp(t: number, start: number, end: number): number {
  if (t <= start) return 0;
  if (t >= end) return 1;
  const raw = (t - start) / (end - start);
  return 1 - (1 - raw) * (1 - raw) * (1 - raw);
}

/** Linear interpolation. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Hermite smoothstep. */
export function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

export const TAU = Math.PI * 2;
