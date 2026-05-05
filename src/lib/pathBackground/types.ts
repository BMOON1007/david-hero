/**
 * Shape and config interfaces for the PathBackground engine.
 */

/** RGB color as normalized floats (0–1). */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

/**
 * A Shape defines how points are distributed in 3D space.
 *
 * The engine calls `writePoint` for every strand vertex, dot, and racer
 * position each frame. Shapes are the ONLY thing that changes between
 * pages — everything else (visual style, interactions) stays the same.
 */
export interface Shape {
  /**
   * Write a 3D position into `out` at byte offset `off`.
   *
   * @param out   - Target Float32Array (writes 3 floats: x, y, z)
   * @param off   - Index offset into `out`
   * @param s     - Progress along the path (0 → 1)
   * @param lane  - Lane parameter (shape-specific: angle for vortex, lateral offset for road)
   * @param flow  - Time-based flow/spin value (pre-computed by the engine)
   * @param wobbleAmt - Wobble amplitude
   * @param wobblePhase - Per-strand wobble phase offset
   * @param time  - Current elapsed time
   */
  writePoint(
    out: Float32Array,
    off: number,
    s: number,
    lane: number,
    flow: number,
    wobbleAmt: number,
    wobblePhase: number,
    time: number,
  ): void;

  /**
   * Compute a lane parameter for strand/dot index `i` out of `total`.
   * Vortex: evenly spaced angles around the circumference.
   * Road:   evenly spaced lateral offsets across the road width.
   */
  getLane(i: number, total: number): number;

  /**
   * Return the Y height at progress `s`. Used for glow sprite placement.
   */
  getHeight(s: number): number;

  /**
   * Multiplier applied to `spinSpeed` each frame.
   * Vortex uses this for rotation; road uses it for gentle flow animation.
   */
  flowMultiplier: number;
}

/**
 * Visual configuration — colors, counts, sizes, speeds.
 * One config object drives the entire engine regardless of shape.
 */
export interface PathBackgroundConfig {
  // ── Strands ─────────────────────────────────────────────────
  strandCount: number;
  strandSegments: number;
  strandBrightness: number;
  strandOpacity: number;
  strandColor: string;
  fadeZone: number;
  wobbleAmount: number;
  /** When true, all strands have uniform brightness and go full length.
   *  When false (default), strands get random brightness and 30% are partial. */
  uniformStrands: boolean;

  // ── Dots ────────────────────────────────────────────────────
  dotCount: number;
  dotSize: number;
  dotBrightness: number;
  dotEmissive: number;
  dotColor: string;

  // ── Racers ──────────────────────────────────────────────────
  racerCount: number;
  racerSpeed: number;
  racerBrightness: number;
  racerCooldown: number;
  racerTailLength: number;
  racerColor: string;

  // ── Connections / Constellations ─────────────────────────────
  connectionDist: number;
  connectionOpacity: number;
  connectionColor: string;
  triggerRadius: number;
  maxNeighbors: number;
  burstHold: number;
  burstShrink: number;
  burstCooldown: number;

  // ── Explosion / Ripple ──────────────────────────────────────
  rippleRadius: number;
  rippleStrength: number;

  // ── Flow / Animation ────────────────────────────────────────
  flowSpeed: number;

  // ── Glow ────────────────────────────────────────────────────
  glowIntensity: number;
  glowScale: number;
  glowColor: string;
  /** Position along the path (0–1) where the glow sits. */
  glowPosition: number;

  // ── Camera ──────────────────────────────────────────────────
  cameraFov: number;
  cameraPosition: [number, number, number];
  cameraLookAt: [number, number, number];

  // ── Renderer ────────────────────────────────────────────────
  clearColor: number;
  maxDPR: number;
  toneMapping: 'reinhard' | 'linear';
  toneMappingExposure: number;

  // ── Entrance timing ─────────────────────────────────────────
  entrance: {
    strandStart: number;
    strandEnd: number;
    dotStart: number;
    dotEnd: number;
    glowStart: number;
    glowEnd: number;
    racerStart: number;
    racerEnd: number;
  };
}

/** Result returned by `createPathBackground`. */
export interface PathBackgroundInstance {
  /** Set scroll progress (0–1) for camera animation. */
  setProgress: (p: number) => void;
  /** Reset scroll progress to 0. */
  reset: () => void;
  /** Tear down all GPU/JS resources. */
  dispose: () => void;
}
