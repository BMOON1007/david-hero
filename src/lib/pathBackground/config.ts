/**
 * Central configuration for PathBackground scenes.
 *
 * Each page can override any subset of these defaults.
 * Colors, counts, speeds, and timing are all in one place.
 */

import type { PathBackgroundConfig } from './types';

/** Default visual config — matches the original vortex aesthetic. */
export const DEFAULTS: PathBackgroundConfig = {
  // ── Strands ─────────────────────────────────────────────────
  strandCount: 200,
  strandSegments: 400,
  strandBrightness: 0.5,
  strandOpacity: 0.5,
  strandColor: '#349fe9',
  fadeZone: 0.15,
  wobbleAmount: 0.008,
  uniformStrands: false,

  // ── Dots ────────────────────────────────────────────────────
  dotCount: 2500,
  dotSize: 0.01,
  dotBrightness: 1,
  dotEmissive: 2.1,
  dotColor: '#ffffff',

  // ── Racers ──────────────────────────────────────────────────
  racerCount: 5,
  racerSpeed: 0.03,
  racerBrightness: 0.8,
  racerCooldown: 5,
  racerTailLength: 18,
  racerColor: '#e956e7',

  // ── Connections / Constellations ─────────────────────────────
  connectionDist: 3,
  connectionOpacity: 0.63,
  connectionColor: '#24bdbe',
  triggerRadius: 0.25,
  maxNeighbors: 1,
  burstHold: 3,
  burstShrink: 2.2,
  burstCooldown: 2.5,

  // ── Explosion / Ripple ──────────────────────────────────────
  rippleRadius: 2,
  rippleStrength: 0.5,

  // ── Flow / Animation ────────────────────────────────────────
  flowSpeed: 0.035,

  // ── Glow ────────────────────────────────────────────────────
  glowIntensity: 0.2,
  glowScale: 5,
  glowColor: '#ffffff',
  glowPosition: 0.5,

  // ── Camera ──────────────────────────────────────────────────
  cameraFov: 67,
  cameraPosition: [3.4, 4.4, 10],
  cameraLookAt: [0, 5, 0],

  // ── Renderer ────────────────────────────────────────────────
  clearColor: 0x010314,
  maxDPR: 1.5,
  toneMapping: 'reinhard',
  toneMappingExposure: 1.25,

  // ── Entrance timing ─────────────────────────────────────────
  entrance: {
    strandStart: 0,
    strandEnd: 2.0,
    dotStart: 1.2,
    dotEnd: 3.0,
    glowStart: 2.0,
    glowEnd: 3.8,
    racerStart: 3.0,
    racerEnd: 5.0,
  },
};

/**
 * Merge a partial config with defaults.
 * Handles nested `entrance` object.
 */
export function mergeConfig(
  overrides: Partial<PathBackgroundConfig> & {
    entrance?: Partial<PathBackgroundConfig['entrance']>;
  },
): PathBackgroundConfig {
  return {
    ...DEFAULTS,
    ...overrides,
    entrance: {
      ...DEFAULTS.entrance,
      ...(overrides.entrance ?? {}),
    },
  };
}
