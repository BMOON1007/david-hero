/**
 * Vortex shape — the original hourglass funnel used on the homepage.
 *
 * Strands spiral around a surface of revolution defined by three
 * spline-based profiles: radius(s), height(s), and angle(s).
 */

import { mkSpline, mkSplineLUT, sampleLUT, TAU } from '../math';
import type { Shape } from '../types';

export interface VortexShapeConfig {
  approachR: number;
  waistR: number;
  crownR: number;
  maxY: number;
  totalRotations: number;
  waistPosition: number;
}

export const VORTEX_DEFAULTS: VortexShapeConfig = {
  approachR: 15,
  waistR: 0.5,
  crownR: 5,
  maxY: 10,
  totalRotations: 5,
  waistPosition: 0.5,
};

export function createVortexShape(
  cfg: Partial<VortexShapeConfig> = {},
): Shape {
  const P = { ...VORTEX_DEFAULTS, ...cfg };
  const _T = P.totalRotations * TAU;

  // Radius: wide funnel → narrow waist → crown flare
  const sRLut = mkSplineLUT(
    mkSpline([
      [0, P.approachR], [0.12, 10], [0.25, 4.5], [0.38, 1.2],
      [P.waistPosition, P.waistR],
      [0.65, 1.0], [0.8, 2.2], [1, P.crownR],
    ]),
  );

  // Height: ground → gradual rise → top
  const sHLut = mkSplineLUT(
    mkSpline([
      [0, 0], [0.1, 0.2], [0.2, 0.8], [0.35, 2.0],
      [0.5, P.maxY * 0.38], [0.75, P.maxY * 0.7], [1, P.maxY],
    ]),
  );

  // Angle: more rotation at the bottom, fast middle, gentle finish
  const sALut = mkSplineLUT(
    mkSpline([
      [0, 0], [0.15, 0.15 * _T], [0.25, 0.25 * _T], [0.45, 0.55 * _T],
      [0.6, 0.7 * _T], [0.8, 0.88 * _T], [1, _T],
    ]),
  );

  return {
    flowMultiplier: 1,

    writePoint(out, off, s, lane, flow, wobbleAmt, wobblePhase, time) {
      const r = sampleLUT(sRLut, s);
      const y = sampleLUT(sHLut, s);
      const th = sampleLUT(sALut, s) + lane + flow;
      const w = Math.sin(s * 25 + wobblePhase + time * 0.3) * wobbleAmt * r;
      const rw = r + w;
      out[off] = Math.cos(th) * rw;
      out[off + 1] = y;
      out[off + 2] = Math.sin(th) * rw;
    },

    getLane(i, total) {
      return (i / total) * TAU;
    },

    getHeight(s) {
      return sampleLUT(sHLut, s);
    },
  };
}
