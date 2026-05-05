/**
 * PathBackground — reusable animated background system.
 *
 * This standalone bundle ships only the vortex shape (used by Hero).
 * The full motion.page repo also has helix / hillTrack / wave shapes —
 * copy from `apps/www/src/lib/pathBackground/shapes/` if you need them.
 */

export { createPathBackground } from "./engine";
export type { CreateOptions, CameraKeyframe } from "./engine";
export type { PathBackgroundConfig, PathBackgroundInstance, Shape } from "./types";
export { DEFAULTS, mergeConfig } from "./config";
export { createVortexShape } from "./shapes/vortex";
export type { VortexShapeConfig } from "./shapes/vortex";
