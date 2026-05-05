/**
 * MotionBackground — vanilla three.js port of voya's home-page first two
 * scroll-section animations, retargeted at the `M-o-t-i-o-n-.` GLBs in
 * `public/characters/*.glb`. Drop-in replacement for the original
 * VortexBackground.tsx that used to live here.
 *
 * Hand-wired against raw three.js (no @react-three/fiber, no drei) — same
 * pattern as `LogoPhysics.tsx` and the now-removed `VortexBackground.tsx`,
 * which keeps the bundle lean and matches the rest of this project.
 *
 * Hero.tsx talks to the scene through a single global API written here:
 *
 *   window.motionScene.setProgress(0..1)
 *   window.motionScene.reset()
 *
 * `window.motionVortex` is aliased to the same object so any leftover
 * references in older code paths continue to work without throwing.
 *
 * Scroll-progress phases (driven by Hero.tsx's pinned timeline):
 *   0.00 → 0.28   Section 0: horizontal lineup, cursor + repulsor active.
 *   0.28 → 0.45   Camera pitches up to a top-down view; letters fan out
 *                 into a circle; PAGE label fades in on the ground plane.
 *   0.45 → 0.62   Section 1 idle: ring spins slowly, label sits flat.
 *   0.62 → 0.78   Camera unwinds back to front view; letters return to the
 *                 horizontal lineup; label fades.
 *   0.78 → 1.00   Letters drift down off-camera so the Hero's video
 *                 showcase has a clean stage.
 */

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import {
	outputFragmentShader,
	outputVertexShader,
	simulationFragmentShader,
	simulationVertexShader,
} from "./RippleShaders";
import styles from "./MotionBackground.module.css";

interface MotionSceneAPI {
	setProgress: (progress: number) => void;
	reset: () => void;
}

declare global {
	interface Window {
		motionScene?: MotionSceneAPI;
		motionVortex?: MotionSceneAPI;
	}
}

interface SceneHandle {
	dispose: () => void;
	setProgress: (progress: number) => void;
	reset: () => void;
	resume: () => void;
	pause: () => void;
}

/* ── Slot table ──────────────────────────────────────────────────────────── */

/** A "slot" is one position in the M-o-t-i-o-n-. word. The replacement
 *  GLBs ship with baked diffuse maps that read very dark against the
 *  navy backdrop, so we override every mesh's material with a vibrant
 *  per-slot solid colour and a glossy clearcoat — same look as voya's
 *  V/O/Y/A glyphs against their purple background. */
type Slot = {
	id: string;
	url: string;
	/** Base colour for the glossy plastic material. Each letter gets its
	 *  own saturated hue so the word reads as a halo of separate light
	 *  sources instead of a uniform monochrome blob. */
	color: string;
	/** Per-letter size multiplier on top of the global TARGET_HEIGHT. Used
	 *  to shrink the trailing period glyph so it reads as a punctuation
	 *  mark and not another full-size character. */
	sizeMultiplier?: number;
};

// File names are lower-case on the new model set (m.glb, n.glb, …). On
// case-sensitive servers (Linux / Vercel preview) the previous upper-case
// urls 404'd silently, leaving the slots empty — that was the "models
// not showing on the page" symptom.
const SLOTS: Slot[] = [
	// Material-500 / Tailwind-500 palette. Earlier rounds picked
	// "saturated" hex codes but they all rendered pastel because the
	// pipeline (ACES tone mapping + lighting + IBL) was compressing
	// them toward grey. The fix this round is two-fold: (1) bolder hex
	// codes that read as vivid jewel tones, (2) bypass ACES so the
	// saturation actually reaches the framebuffer. See the material
	// override below — emissive is cranked to slot × 1.0 at intensity
	// 0.5 so the slot colour itself drives the surface brightness
	// instead of the lighting washing it toward white.
	{ id: "M", url: "/characters/M.glb", color: "#ef4444" }, // pure red
	{ id: "o1", url: "/characters/o.glb", color: "#a855f7" }, // vivid purple
	{ id: "t", url: "/characters/t.glb", color: "#06b6d4" }, // deep cyan
	{ id: "i", url: "/characters/i.glb", color: "#eab308" }, // golden yellow
	{ id: "o2", url: "/characters/o.glb", color: "#ec4899" }, // hot pink
	{ id: "n", url: "/characters/n.glb", color: "#22c55e" }, // emerald green
	{
		// Static 2D period anchor. Cream-white intentionally matches
		// the PAGE label below so the dot and PAGE read as a single
		// typographic anchor connecting the colourful Motion lineup
		// above to the poster label below.
		id: "dot",
		url: "",
		color: "#fff5e8",
		sizeMultiplier: 0.55,
	},
];

/* ── Layout keyframes ────────────────────────────────────────────────────── */

// Generous letter-to-letter padding — voya's lineup has clear gaps
// between each glyph and the user kept flagging the previous (2.6) as
// too cramped, especially the n + dot collision on the right. 3.3
// gives every letter ≈ 1 unit of clearance on either side so the
// outline of each glyph reads as its own object instead of merging
// into a single blob. Camera z is bumped to 16 to keep the wider word
// inside the visible frustum (≈ 23.5 units at 16:9).
const HORIZONTAL_SPACING = 3.3;
const HORIZONTAL_POSITIONS: THREE.Vector3[] = SLOTS.map((slot, i) => {
	const center = (SLOTS.length - 1) / 2;
	// The dot is half-size and centred on the line otherwise — drop it down
	// to roughly the typographic baseline so it reads as a period instead
	// of a floating bullet hovering at x-height.
	const yOffset = slot.id === "dot" ? -0.95 : 0;
	return new THREE.Vector3((i - center) * HORIZONTAL_SPACING, yOffset, 0);
});

/** Section 1 — split editorial layout. The Motion ring is now anchored on
 *  the LEFT half of the viewport with the PAGE label sitting at its dead
 *  centre as a still logo-mark. The HTML title + description live on the
 *  RIGHT half (positioned via Hero.module.css). Visually this reads as
 *  "logo on left / headline on right" — the same split-screen language
 *  voya, framer, and other animation-first marketing pages use.
 *
 *  CIRCLE_LOCAL stores ring positions in LOCAL space (centered at origin
 *  in their own coord system). At animate time we rotate around the
 *  local origin and THEN translate to RING_CENTER, so the ring orbits
 *  around (-4.5, 0, 0) without smearing.
 *  The dot fades out before this section starts so we only distribute
 *  the 6 visible slots evenly around the circle. */
// Ring pushed further left (-7 → -7.5) and radius slightly trimmed
// (4.5 → 4.3) so the rightmost reach of any orbiting glyph
// (centre + radius + half-letter-width ≈ -2.1) sits at ~42% of the
// viewport, leaving the right ~58% open for the headline column.
// The 9-o-clock extreme stays inside the 16:9 frustum left edge
// (-13.25) at -7.5 - 4.3 - 1.125 = -12.925, so no clipping. The
// visible gutter between the ring's right edge and the headline's
// left edge is now ≈ 8-10% of viewport width (~80-100px on a 1024px
// window) — the deliberate editorial split the user asked for.
const RING_RADIUS = 4.3;
const RING_CENTER = new THREE.Vector3(-7.5, 0, 0);
const RING_VISIBLE_COUNT = SLOTS.filter((s) => s.id !== "dot").length;
const CIRCLE_LOCAL: THREE.Vector3[] = (() => {
	let visibleIdx = 0;
	return SLOTS.map((slot) => {
		if (slot.id === "dot") {
			// The dot is invisible in section 1 (scale fades to 0); its
			// ring slot doesn't matter, but we keep something authored to
			// match the SLOTS index layout.
			return new THREE.Vector3(0, 0, 0);
		}
		const a = (visibleIdx / RING_VISIBLE_COUNT) * Math.PI * 2 - Math.PI / 2;
		visibleIdx += 1;
		return new THREE.Vector3(Math.sin(a) * RING_RADIUS, Math.cos(a) * RING_RADIUS, 0);
	});
})();

// Camera pulled further back this round (16 → 20 / 18 → 22) for a
// more spacious, cinematic frame. Letters now take ~19% of viewport
// height in s0 (was ~24%) and the ring fills the left ~38% of frame
// in s1 (was ~45%). The extra negative space around both compositions
// gives the ripple shader room to breathe — droplets propagate
// noticeably further before damping at the edges of visible content.
const CAM_FRONT = new THREE.Vector3(0, 0, 20);
const CAM_TOP = new THREE.Vector3(0, 0, 22);

// PAGE label keyframes — the label is shared between sections 0 and 1.
// In s0 it sits below the lineup as a poster footer. As we transition
// to s1 (blend 0→1) it shrinks and slides into the centre of the ring
// at RING_CENTER, becoming a still logo-mark while the letters orbit
// around it.
const LABEL_POS_S0 = new THREE.Vector3(0, -2.5, 0);
const LABEL_POS_S1 = RING_CENTER.clone();
const LABEL_SCALE_S0 = 1.0;
// PAGE retuned for the slightly smaller ring (radius 4.3). Inner
// clearance window = ring_diameter (8.6) − 2 × letter_half_width
// (2 × 1.125) = 6.35. At scale 0.62 the plane is 6.2 × 1.55, fits
// inside that window with ~0.075 margin on each side — close enough
// to read as "PAGE anchored inside the orbit" without ever visually
// overlapping a letter at the 3- or 9-o-clock positions.
const LABEL_SCALE_S1 = 0.62;

/** Letters drift down past the camera near the end of the pin so the video
 *  showcase reveal has empty centre stage. */
const EXIT_Y = -25;

/* ── Easing ──────────────────────────────────────────────────────────────── */

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
/** Cubic ease-in-out — sharper than smoothstep, gives the section
 *  handoff a deliberate accelerate-then-decelerate feel. */
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Returns 0 (front lineup) → 1 (left-half ring) blend.
 *  ONE-WAY morph: once the lineup folds into the ring at progress 0.48
 *  the blend stays pinned at 1 for the rest of the timeline. Previously
 *  there was a back half that lerped 1 → 0 over 0.60 → 0.82, which
 *  caused the camera to swing back toward CAM_FRONT and the letters
 *  to re-morph into the lineup BEFORE the video reveal — the user saw
 *  this as "section 1 partially returns to section 0". By staying at
 *  ring formation through the exit phase, the letters drift straight
 *  down out of the ring (via exitFactor) and the video card rises
 *  into the centre — a clean, single-direction composition handoff. */
function stateBlend(p: number): number {
	if (p < 0.26) return 0;
	if (p < 0.48) return easeInOutCubic((p - 0.26) / 0.22);
	return 1;
}

/** Per-letter staggered blend. Each letter has a 0.04-progress lead so
 *  M starts moving first and n arrives last — gives the lineup-to-ring
 *  morph a sense of deliberate handoff instead of all six glyphs
 *  teleporting together. The stagger is small (max 6×0.04 = 24% of the
 *  transition window) so by mid-transition every letter is in motion. */
const LETTER_STAGGER_STEP = 0.04;
function letterBlend(p: number, idx: number): number {
	// idx 0 (M) gets a slight lead, idx 5 (n) lags. We shift the input
	// progress backward by `idx * step` and re-evaluate stateBlend so
	// each letter follows the same easing curve, just offset in time.
	const shifted = p - idx * LETTER_STAGGER_STEP * 0.5;
	return stateBlend(shifted);
}

/** PAGE label is now visible in BOTH sections — section 0 has it below
 *  the lineup, section 1 has it shrunk inside the ring. Position +
 *  scale are blended via the same `stateBlend` curve as the letters so
 *  the label slides + scales into the ring as the lineup folds out of
 *  it. The label only fades out when the letters drift down to clear
 *  the stage for the video reveal (exit phase). */
function labelOpacity(p: number): number {
	if (p < 0.78) return 1;
	if (p < 0.92) return 1 - smooth((p - 0.78) / 0.14);
	return 0;
}

/** Returns 0 (in-stage) → 1 (drifting offscreen) for the video-reveal hand-off. */
function exitFactor(p: number): number {
	if (p < 0.78) return 0;
	if (p < 0.95) return smooth((p - 0.78) / 0.17);
	return 1;
}

/* ── Procedural textures ────────────────────────────────────────────────── */

/** Renders the PAGE label into a CanvasTexture so we don't have to ship a
 *  custom font — JetBrains Mono is already loaded by global.css and falls
 *  back to system mono if the woff2 hasn't reached us yet. */
function createLabelTexture(text: string): THREE.CanvasTexture {
	const W = 1536;
	const H = 384;
	const c = document.createElement("canvas");
	c.width = W;
	c.height = H;
	const ctx = c.getContext("2d");
	if (!ctx) throw new Error("MotionBackground: no 2D context for label texture");

	ctx.clearRect(0, 0, W, H);

	// Two-pass label render so the glyph stays crisp:
	//   1) blurred halo pass — narrow cool-ice glow (was 56px, way too
	//      soft, made the whole label look fuzzy).
	//   2) crisp white pass — no shadow, drawn on top so PAGE is sharp.
	// User feedback: "make the page label more clear". Single-pass big
	// shadow blur was the culprit.
	ctx.font = "900 260px 'JetBrains Mono', 'Roboto Mono', monospace";
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";

	const chars = text.split("");
	const charSpacing = 90;
	let widthSum = 0;
	const widths: number[] = [];
	for (const ch of chars) {
		const w = ctx.measureText(ch).width;
		widths.push(w);
		widthSum += w;
	}
	const total = widthSum + (chars.length - 1) * charSpacing;

	const drawText = () => {
		let x = (W - total) / 2;
		for (let i = 0; i < chars.length; i++) {
			ctx.fillText(chars[i], x + widths[i] / 2, H / 2);
			x += widths[i] + charSpacing;
		}
	};

	// Pass 1 — soft halo
	ctx.shadowColor = "rgba(180, 215, 255, 0.5)";
	ctx.shadowBlur = 22;
	ctx.fillStyle = "rgba(255, 245, 232, 0.4)";
	drawText();

	// Pass 2 — crisp pure-white text
	ctx.shadowColor = "transparent";
	ctx.shadowBlur = 0;
	ctx.fillStyle = "#ffffff";
	drawText();

	const tex = new THREE.CanvasTexture(c);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = 8;
	tex.needsUpdate = true;
	return tex;
}

/** Soft radial circle used as the static period anchor at the end of
 *  "Motion." Replaces the previous 3D sphere — the user wanted a fixed
 *  flat marker that visually connects the lineup to the PAGE label
 *  below, not another wobbling 3D body. The gradient is hand-tuned so
 *  the centre is solid and the edge feathers into transparency, giving
 *  the dot a soft glow halo without needing the bloom pass to fake one. */
function createDotTexture(hex: string): THREE.CanvasTexture {
	const SIZE = 256;
	const c = document.createElement("canvas");
	c.width = SIZE;
	c.height = SIZE;
	const ctx = c.getContext("2d");
	if (!ctx) throw new Error("MotionBackground: no 2D context for dot texture");

	const color = new THREE.Color(hex);
	const r = Math.round(color.r * 255);
	const g = Math.round(color.g * 255);
	const b = Math.round(color.b * 255);

	const grad = ctx.createRadialGradient(SIZE / 2, SIZE / 2, 0, SIZE / 2, SIZE / 2, SIZE / 2);
	// Firmer core, softer halo. The disc reads as a solid punctuation
	// dot up to ~50 % of the radius (no muddy mid-tone) and then fades
	// into a wide transparent halo so the period feels grounded
	// without a hard edge — the user wanted "fixed in that position
	// with proper colors" and the firm core is what sells "fixed".
	grad.addColorStop(0, `rgba(255, 255, 240, 1)`);
	grad.addColorStop(0.22, `rgba(${r}, ${g}, ${b}, 1)`);
	grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, 0.95)`);
	grad.addColorStop(0.65, `rgba(${r}, ${g}, ${b}, 0.55)`);
	grad.addColorStop(0.85, `rgba(${r}, ${g}, ${b}, 0.12)`);
	grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
	ctx.fillStyle = grad;
	ctx.fillRect(0, 0, SIZE, SIZE);

	const tex = new THREE.CanvasTexture(c);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = 4;
	tex.needsUpdate = true;
	return tex;
}

/* ── Scene factory ──────────────────────────────────────────────────────── */

interface SlotInstance {
	id: string; // matches Slot.id, used at animate-time to single out the dot
	posGroup: THREE.Group; // outer — scroll-driven layout tween
	spinGroup: THREE.Group; // kept in the chain but no longer rotated; the ring orbits as a whole now
	repulseGroup: THREE.Group; // inner — cursor-avoidance offset
	floatGroup: THREE.Group; // innermost — per-frame bobbing (replaces drei <Float>)
	floatPhase: number;
}

async function createScene(canvas: HTMLCanvasElement): Promise<SceneHandle> {
	const renderer = new THREE.WebGLRenderer({
		canvas,
		alpha: true,
		antialias: true,
		powerPreference: "high-performance",
	});
	const initialW = canvas.clientWidth || 1;
	const initialH = canvas.clientHeight || 1;
	renderer.setSize(initialW, initialH, false);
	// Match LogoPhysics' pixel-ratio cap. With 7 emissive letters at full
	// retina the GPU spends most frames in fragment shading; 1.5 is the
	// sweet spot where the soft glow still reads cleanly.
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	// NoToneMapping — ACES was the actual reason the saturated palettes
	// kept rendering pastel. ACES is designed to compress highlights
	// toward white for cinematic/photorealistic shading, but it ALSO
	// compresses saturated colour bands toward grey, so #ef4444 was
	// landing somewhere around #ff8888 after ACES processing. Bypassing
	// the tone mapper means whatever the linear shader writes is what
	// the framebuffer gets (modulo sRGB encoding in OutputPass), so
	// vivid jewel tones stay vivid. Bloom still works because it
	// operates on linear-space brightness BEFORE the OutputPass picks
	// up the no-tone-mapping setting.
	renderer.toneMapping = THREE.NoToneMapping;

	const scene = new THREE.Scene();

	const camera = new THREE.PerspectiveCamera(45, initialW / initialH, 0.1, 200);
	camera.position.copy(CAM_FRONT);
	camera.lookAt(0, 0, 0);

	/* ── Environment map ─────────────────────────────────────────────────── */
	// PMREM-generated indoor environment. Without this the clearcoat on
	// the letter materials has nothing to reflect — even with a strong
	// key light the surfaces look like flat painted plastic. RoomEnvironment
	// gives a soft, hand-painted indoor IBL that lets the clearcoat
	// catch real reflections, which is what voya's letters actually
	// have (you can see the highlight gradient slide down the curve of
	// each O / V).
	const pmremGen = new THREE.PMREMGenerator(renderer);
	pmremGen.compileEquirectangularShader();
	const envScene = new RoomEnvironment();
	const envTex = pmremGen.fromScene(envScene, 0.04).texture;
	scene.environment = envTex;
	pmremGen.dispose();

	/* ── Lighting ────────────────────────────────────────────────────────── */
	// Lights are intentionally dialled DOWN this round. With emissive
	// pushed to slot × 0.5 above, the slot colour is already supplying
	// 50% of the surface brightness on its own — adding strong lights
	// on top of that would push surfaces above the bloom threshold and
	// wash the colour with white again. These intensities give just
	// enough shape (key from upper-front, hemi for ambient lift)
	// without overpowering the emissive-driven colour.
	// Rim light removed entirely — it was the source of the warm
	// "outlined background lights" the user kept seeing on the back
	// edge of each letter. With matte clearcoat + slight opacity the
	// emissive does all the colour work and the key + hemi just add
	// gentle shape.
	const hemiLight = new THREE.HemisphereLight(0xeaf2ff, 0x402a5c, 0.32);
	scene.add(hemiLight);

	const keyLight = new THREE.DirectionalLight(0xffffff, 0.45);
	keyLight.position.set(3, 7, 8);
	scene.add(keyLight);

	/* ── Load all GLBs ───────────────────────────────────────────────────── */
	const loader = new GLTFLoader();
	// Global target size — every letter is normalised so its vertical
	// extent (Y) lands at this many world units. 3.0 keeps each glyph
	// at roughly 28% of viewport height with the camera at z=14 — the
	// previous 4.0 was too dominant and was bleeding off the edges.
	const TARGET_HEIGHT = 3.0;

	const instances: SlotInstance[] = [];

	const slotResults = await Promise.all(
		SLOTS.map(async (slot, i) => {
			if (slot.id === "dot") {
				// Static 2D period — a flat plane carrying a soft radial-
				// glow CanvasTexture, sized so its diameter matches the
				// slot's `sizeMultiplier` after the bounding-box scale
				// pass below normalises it. Doesn't bob, doesn't repulse,
				// doesn't take a clearcoat material override (it's a
				// fixed marker, exactly what the user asked for as the
				// "anchor" between the M-o-t-i-o-n word and the PAGE
				// label below). Marked with `userData.isStaticDot` so
				// the per-slot loop knows to skip the material override.
				const dotGroup = new THREE.Group();
				const dotTex = createDotTexture(slot.color);
				const dotMat = new THREE.MeshBasicMaterial({
					map: dotTex,
					transparent: true,
					depthWrite: false,
					toneMapped: false,
				});
				const dotMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), dotMat);
				dotMesh.userData.isStaticDot = true;
				dotMesh.userData.dotTexture = dotTex;
				dotGroup.add(dotMesh);
				return { i, slot, model: dotGroup };
			}
			const gltf = await loader.loadAsync(slot.url);
			return { i, slot, model: gltf.scene };
		}),
	);

	for (const { i, slot, model } of slotResults) {
		// Per-slot orientation corrections used to live here (a previous
		// asset set shipped `t` upside-down). The user has now confirmed
		// the current GLBs are authored correctly and asked us to keep
		// every glyph in its native orientation — no geometry-level
		// rotateX/Y/Z. If a future asset swap re-introduces an upside-
		// down letter, prefer fixing it on the asset side.

		// Normalise scale + centre on origin. The authored GLBs come from a
		// "Motion." word layout with arbitrary origins; without this the
		// section-1 spin would wobble around the original word's centre.
		const box = new THREE.Box3().setFromObject(model);
		const size = new THREE.Vector3();
		const center = new THREE.Vector3();
		box.getSize(size);
		box.getCenter(center);

		// Scale every glyph so its VERTICAL extent (Y) lands at TARGET_HEIGHT
		// times its slot multiplier. Using `max(x,y,z)` was making wide
		// glyphs (M, n) render shorter than narrow ones (i, t) — the user
		// noticed they looked like they were at different depths because
		// of that mismatch. Y-anchoring puts every letter on the same
		// baseline regardless of how wide its bake is.
		const slotMultiplier = slot.sizeMultiplier ?? 1;
		const scaleFactor = (TARGET_HEIGHT * slotMultiplier) / Math.max(size.y, 1e-3);

		// Per-slot vivid plastic — toned down this round. User said the
		// previous setup looked "too gliming" with the lights pinging
		// hard off every clearcoat highlight, so:
		//   • clearcoat 0.85 → 0.45  (less glassy specular sheen)
		//   • clearcoatRoughness 0.18 → 0.45 (softer, broader highlight)
		//   • envMapIntensity 0.35 → 0.08 (PMREM barely contributes)
		//   • roughness 0.32 → 0.55 (matte-plastic vs. wet-plastic)
		//   • opacity 0.94 + transparent (slight see-through, lets the
		//     navy backdrop sit through the surface a touch — the
		//     "more transparent so light doesn't affect too much" the
		//     user asked for)
		// Emissive intensity stays at 0.5 because that's what's giving
		// the saturated colour now that bloom is gone.
		// Skipped for the static 2D dot, which keeps its CanvasTexture
		// MeshBasicMaterial from the loader phase.
		const slotColor = new THREE.Color(slot.color);
		const material = new THREE.MeshPhysicalMaterial({
			color: slotColor,
			emissive: slotColor.clone(),
			emissiveIntensity: 0.5,
			roughness: 0.55,
			metalness: 0.0,
			clearcoat: 0.45,
			clearcoatRoughness: 0.45,
			envMapIntensity: 0.08,
			transparent: true,
			opacity: 0.94,
		});

		model.traverse((child) => {
			const mesh = child as THREE.Mesh;
			if (!mesh.isMesh) return;
			mesh.castShadow = false;
			mesh.receiveShadow = false;
			// Disable frustum culling on the inner meshes — some of the GLBs
			// have authored bounds tighter than the actual geometry, which
			// caused individual letter strokes to flicker out at certain
			// camera angles in section 1.
			mesh.frustumCulled = false;
			// Static dot keeps its glow texture; everything else gets the
			// glossy plastic override.
			if (!mesh.userData.isStaticDot) {
				mesh.material = material;
			}
		});

		model.scale.setScalar(scaleFactor);
		model.position.copy(center).multiplyScalar(-scaleFactor);

		const floatGroup = new THREE.Group();
		floatGroup.add(model);

		const repulseGroup = new THREE.Group();
		repulseGroup.add(floatGroup);

		const spinGroup = new THREE.Group();
		spinGroup.add(repulseGroup);

		const posGroup = new THREE.Group();
		posGroup.add(spinGroup);
		posGroup.position.copy(HORIZONTAL_POSITIONS[i]);

		scene.add(posGroup);

		instances.push({
			id: slot.id,
			posGroup,
			spinGroup,
			repulseGroup,
			floatGroup,
			floatPhase: i * 0.7,
		});
	}

	/* ── Cursor tracking (no visible mesh) ────────────────────────────────
	 *  The previous build rendered a small yellow sphere + glow halo at
	 *  the cursor's projected world position so the user could see the
	 *  magnet they were dragging. The user explicitly asked to remove
	 *  that visible cursor — the magnetic repulse effect on the letters
	 *  is enough on its own — so we only keep the math (pointer NDC,
	 *  raycaster, camera-perpendicular plane) for the repulsor below.
	 *  No scene-side cursor object exists any more. */

	/* ── PAGE label ──────────────────────────────────────────────────────── */
	// Was a flat ground-plane label sitting under a top-down ring. Now it
	// stands vertically below the horizontal letter lineup, facing the
	// front camera, sandwiched between the 3D word and the HTML CTA row.
	const labelTex = createLabelTexture("PAGE");
	const labelMat = new THREE.MeshBasicMaterial({
		map: labelTex,
		transparent: true,
		opacity: 0,
		toneMapped: false,
		depthWrite: false,
	});
	// Plane geometry — sized so PAGE reads as a poster label while
	// leaving room for both the lineup above and the CTA row below.
	const labelGeom = new THREE.PlaneGeometry(10, 2.5);
	const labelMesh = new THREE.Mesh(labelGeom, labelMat);
	// Lifted from y=-3.0 to y=-2.5: the user's CTA row was just below
	// the previous PAGE position. With CTAs now hugging the viewport
	// bottom (Hero.module.css padding cuts) and PAGE one half-unit
	// higher, the layout reads as M-o-t-i-o-n / dot / PAGE / buttons
	// in clearly separated horizontal bands.
	labelMesh.position.set(0, -2.5, 0);
	scene.add(labelMesh);

	/* ── Postprocessing pipeline ──────────────────────────────────────────
	 *  Three-stage chain that adds a wave-equation ripple distortion on
	 *  top of the 3D scene (ported from the Testing Shader sandbox):
	 *
	 *    1) `composer`  — renders the Motion 3D scene (lineup / ring) to
	 *       its internal write buffer. `renderToScreen = false` keeps
	 *       the result in a texture we can sample in the next stage.
	 *       OutputPass was removed; the linear → sRGB conversion now
	 *       happens in the ripple output shader so we can avoid double
	 *       encoding.
	 *
	 *    2) `simScene`  — fullscreen quad with `simMaterial`. Each frame
	 *       it reads `rtA` (last frame's ripple state), advances the
	 *       wave equation, and writes to `rtB`. Then we swap rtA/rtB
	 *       for ping-pong simulation.
	 *
	 *    3) `outputScene` — fullscreen quad with `outputMaterial`. Reads
	 *       the latest ripple state (rtB) and the 3D scene capture, and
	 *       writes the distorted + specular-lit result to the canvas.
	 */
	const composer = new EffectComposer(renderer);
	composer.setPixelRatio(renderer.getPixelRatio());
	composer.setSize(initialW, initialH);
	composer.renderToScreen = false;
	const renderPass = new RenderPass(scene, camera);
	composer.addPass(renderPass);

	/* ── Ripple simulation state ─────────────────────────────────────────── */
	// Orthographic camera + fullscreen quad geometry shared by both ripple
	// passes. Plane is 2x2 in NDC because the ortho camera spans (-1,1).
	const rippleCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
	const fullscreenGeom = new THREE.PlaneGeometry(2, 2);

	// Ping-pong render targets for the wave simulation. HalfFloat keeps GPU
	// memory reasonable (vs FloatType in the original Testing Shader) while
	// still giving enough precision for stable wave propagation.
	const dpr = renderer.getPixelRatio();
	const ripplePointer = new THREE.Vector2(0, 0); // canvas px, y-up; (0,0) = "no pointer"
	const simResolution = new THREE.Vector2(initialW * dpr, initialH * dpr);
	const rippleRTOptions = {
		format: THREE.RGBAFormat,
		type: THREE.HalfFloatType,
		minFilter: THREE.LinearFilter,
		magFilter: THREE.LinearFilter,
		depthBuffer: false,
		stencilBuffer: false,
	} as const;
	let rtA = new THREE.WebGLRenderTarget(simResolution.x, simResolution.y, rippleRTOptions);
	let rtB = new THREE.WebGLRenderTarget(simResolution.x, simResolution.y, rippleRTOptions);
	let rippleFrame = 0;

	const simMaterial = new THREE.ShaderMaterial({
		uniforms: {
			textureA: { value: null },
			mouse: { value: ripplePointer },
			resolution: { value: simResolution },
			time: { value: 0 },
			frame: { value: 0 },
		},
		vertexShader: simulationVertexShader,
		fragmentShader: simulationFragmentShader,
	});
	const simScene = new THREE.Scene();
	const simQuad = new THREE.Mesh(fullscreenGeom, simMaterial);
	simScene.add(simQuad);

	const outputMaterial = new THREE.ShaderMaterial({
		uniforms: {
			textureA: { value: null },
			textureB: { value: null },
			// Distortion strength of the gradient → UV offset. 0.3 matches
			// the original Testing Shader; lower values make the effect
			// feel like a soft caustic, higher values exaggerate the warp.
			distortionAmount: { value: 0.3 },
			// Specular highlight strength — controls the white sheen on
			// ripple peaks. Set to 1.0 for the original "water on glass"
			// feel; we ramp this down during the exit phase so the video
			// reveal isn't fighting the shader for attention.
			specularStrength: { value: 1.0 },
		},
		vertexShader: outputVertexShader,
		fragmentShader: outputFragmentShader,
		transparent: true,
		// We do colourspace conversion in the shader; don't let three.js
		// chunk-inject another one over the top.
		toneMapped: false,
	});
	const outputScene = new THREE.Scene();
	const outputQuad = new THREE.Mesh(fullscreenGeom, outputMaterial);
	outputScene.add(outputQuad);

	/* ── State ───────────────────────────────────────────────────────────── */
	let progressTarget = 0;
	// `progress` mirrors `progressTarget` exactly now (the redundant
	// internal smoothing was removed). Kept as a separate slot only so the
	// snapshot used inside `animate` is consistent within a single frame
	// even if `setProgress` fires between animation frames.
	let progress = 0;

	let hasMouseMoved = false;
	const pointerNDC = new THREE.Vector2(0, 0); // -1..1
	const cursorPos = new THREE.Vector3();

	const onPointerMove = (e: PointerEvent) => {
		const rect = canvas.getBoundingClientRect();
		pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
		pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
		hasMouseMoved = true;
		// Ripple shader expects mouse in the simulation's pixel space with
		// (0,0) at the BOTTOM-LEFT (it samples mouseUV = mouse / resolution
		// and y in UV is also bottom-up). Multiply by the renderer's pixel
		// ratio so the radius constant in the shader (0.02 in UV) scales
		// consistently across DPR.
		const r = renderer.getPixelRatio();
		const px = (e.clientX - rect.left) * r;
		const py = (rect.height - (e.clientY - rect.top)) * r;
		ripplePointer.set(px, py);
	};
	window.addEventListener("pointermove", onPointerMove, { passive: true });

	const onPointerLeave = () => {
		hasMouseMoved = false;
		// Sentinel: shader skips pressure injection when mouse.x <= 0.
		// Existing ripples keep propagating until they damp out.
		ripplePointer.set(0, 0);
	};
	canvas.addEventListener("pointerleave", onPointerLeave);

	/* ── Resize ──────────────────────────────────────────────────────────── */
	const ro = new ResizeObserver(() => {
		const w = canvas.clientWidth;
		const h = canvas.clientHeight;
		if (w === 0 || h === 0) return;
		camera.aspect = w / h;
		camera.updateProjectionMatrix();
		renderer.setSize(w, h, false);
		// Composer carries the 3D scene capture target — must follow the
		// canvas so the texture we sample in the ripple output pass isn't
		// resampled at the wrong resolution.
		composer.setSize(w, h);
		// Ripple simulation runs at canvas pixel size × DPR so the wave
		// physics texel resolution matches what's on screen. `setSize` on
		// the render targets reallocates them at the new dimensions.
		const r = renderer.getPixelRatio();
		const rw = w * r;
		const rh = h * r;
		rtA.setSize(rw, rh);
		rtB.setSize(rw, rh);
		simResolution.set(rw, rh);
		// Reset the simulation so the resize doesn't leave stale pressure
		// in the wrong-size buffer (which would smear when re-sampled).
		rippleFrame = 0;
		simMaterial.uniforms.frame.value = 0;
	});
	ro.observe(canvas);

	/* ── Animation loop ──────────────────────────────────────────────────── */
	const _tmp = new THREE.Vector3();
	const _tmp2 = new THREE.Vector3();
	const _tmp3 = new THREE.Vector3();
	const _zero = new THREE.Vector3(0, 0, 0);
	const _camLook = new THREE.Vector3(0, 0, 0);

	// Cursor projection: instead of hard-coding a z=0 plane (which only made
	// sense in section 0) we ray-cast through a plane that's perpendicular
	// to the camera and passes through the origin. As the camera tilts from
	// front to top-down, that plane rotates with it — so the cursor naturally
	// lands on z=0 in section 0 and y=0 in section 1, which is exactly where
	// the letters live in each section. Smooth, magnet-like, no jumps.
	const raycaster = new THREE.Raycaster();
	const cursorPlane = new THREE.Plane();
	const cursorPlaneNormal = new THREE.Vector3();
	const cursorTarget = new THREE.Vector3();

	/** Tightest reasonable repulsor radius. With the wider HORIZONTAL_SPACING
	 *  this is a hair tighter than before so only the truly-adjacent glyph
	 *  reacts when the cursor passes through. */
	const REPULSE_RADIUS = 2.7;
	/** Max world-units a letter can be displaced by the repulsor — bounded
	 *  so a hard cursor-on-letter overlap can't push it into its neighbour
	 *  (the wider spacing leaves ~0.5 units of clearance on either side, so
	 *  we cap displacement well below half the spacing). */
	const REPULSE_MAX = 1.15;

	/** Whole-ring orbit accumulator for section 1. The ring now lives on
	 *  the XY plane (front view), so the orbit axis is Z — i.e. the axis
	 *  pointing into the screen — and every glyph traces the same circle
	 *  around the title + subtitle stack. */
	let ringRotation = 0;
	const _ringAxis = new THREE.Vector3(0, 0, 1);
	const _ringPos = new THREE.Vector3();
	const _labelPos = new THREE.Vector3();

	let prevTime = performance.now();
	let running = false;
	let raf = 0;

	const animate = () => {
		if (!running) return;
		const now = performance.now();
		const delta = Math.min((now - prevTime) / 1000, 0.1);
		prevTime = now;

		// Drive directly from the Motion SDK's already-scrubbed progress.
		// Earlier we layered an internal exp-decay smoother on top of this
		// AND lerped camera/letter positions per frame — that compounded into
		// 200–400 ms of input latency, which is what the user was feeling as
		// "slow and laggy". Nothing here lerps the scroll output any more;
		// only mouse-driven things (cursor + repulsor) ease, because pointer
		// input is sampled discretely and needs the smoothing.
		progress = progressTarget;

		const blend = stateBlend(progress);
		const labelA = labelOpacity(progress);
		const exit = exitFactor(progress);
		const time = now * 0.001;

		/* Camera — direct assignment, no per-frame lerp. */
		_tmp.copy(CAM_FRONT).lerp(CAM_TOP, blend);
		camera.position.copy(_tmp);
		camera.lookAt(_camLook);
		// Make sure the matrix the raycaster will read below is in sync —
		// `lookAt` only mutates rotation, not the world matrix that
		// `Raycaster.setFromCamera` actually walks.
		camera.updateMatrixWorld();

		/* Cursor world target — ray-cast through a plane perpendicular to
		 *  the camera and passing through the origin. In section 0 that
		 *  plane is z=0 (matches letter z); in section 1 it's y=0 (matches
		 *  ring y). The transition rotates the plane with the camera so
		 *  the cursor never jumps. */
		camera.getWorldDirection(cursorPlaneNormal);
		// Plane normal points back toward the camera (so the ray hits its
		// front face) and the plane passes through origin.
		cursorPlaneNormal.negate();
		cursorPlane.setFromNormalAndCoplanarPoint(cursorPlaneNormal, _camLook);
		raycaster.setFromCamera(pointerNDC, camera);
		const cursorHit = raycaster.ray.intersectPlane(cursorPlane, cursorTarget) !== null;

		/* Whole-ring orbit. Drives the entire Motion glyph chain around the
		 *  centre as a single rigid body in section 1. Rotation rate
		 *  reduced from 0.45 → 0.16 rad/s so the ring orbits at a
		 *  cinematic pace rather than spinning — the letters take ~40s
		 *  for one full revolution, slow enough to read each glyph as
		 *  it passes the 12-o-clock position. At blend ≈ 0 the speed is
		 *  zero so it doesn't smear while the lineup is reforming into
		 *  the ring. */
		ringRotation += 0.16 * delta * blend;

		/* Letters — direct assignment for scroll-driven layout. Each
		 *  letter uses its OWN staggered blend so the lineup-to-ring
		 *  morph reads as a choreographed handoff (M leads, n trails)
		 *  instead of all six glyphs teleporting together. The dot
		 *  keeps the un-staggered master blend so it fades out cleanly
		 *  during the first half of the transition window. */
		for (let i = 0; i < instances.length; i++) {
			const inst = instances[i];
			const lBlend = inst.id === "dot" ? blend : letterBlend(progress, i);

			// Section-1 ring slot: take the LOCAL circle position (centered
			// on its own origin), rotate around z (screen-perpendicular
			// axis), THEN translate to RING_CENTER so the orbit happens
			// around the offset centre rather than the world origin. This
			// keeps the entire ring on the LEFT half of the viewport.
			_ringPos
				.copy(CIRCLE_LOCAL[i])
				.applyAxisAngle(_ringAxis, ringRotation)
				.add(RING_CENTER);
			_tmp2.copy(HORIZONTAL_POSITIONS[i]).lerp(_ringPos, lBlend);
			_tmp2.y += EXIT_Y * exit;
			inst.posGroup.position.copy(_tmp2);

			// No per-character spin any more — the spinGroup is left at
			// identity (kept in the chain to preserve repulse pivot semantics).
			inst.spinGroup.rotation.y = 0;

			// Per-glyph scale: the dot fades out as we enter section 1 (the
			// ring is "Motion." in section 0 and just "Motion" in section 1),
			// and every other glyph shrinks ~25% so the HTML title fits
			// cleanly alongside the ring without colliding with the letters.
			let targetScale: number;
			if (inst.id === "dot") {
				targetScale = Math.max(0, 1 - lBlend * 1.8);
			} else {
				targetScale = 1 - lBlend * 0.25;
			}
			inst.posGroup.scale.setScalar(targetScale);

			// Float bob — drop-in replacement for voya's drei `<Float>`.
			// SKIPPED for the static dot, which the user wants to stay
			// pinned at its slot as a fixed period anchor between the
			// Motion lineup above and the PAGE label below.
			if (inst.id === "dot") {
				inst.floatGroup.position.set(0, 0, 0);
				inst.floatGroup.rotation.set(0, 0, 0);
			} else {
				// Gentle float — keeps the position bob (gives the hand-
				// drawn aliveness the user originally wanted) but cuts
				// the rotation amplitudes to ±3°. Dampened by `floatDamp`
				// in section 1 so the orbiting glyphs move steadily
				// around the ring instead of stacking float wobble on
				// top of the orbital rotation (much more polished — the
				// ring reads as a deliberate composition rather than
				// jittering letters in a spinning halo).
				const phase = inst.floatPhase + time * 0.85;
				const floatDamp = 1 - blend * 0.55; // 1.0 in s0, 0.45 in s1
				const yBob = Math.sin(phase) * 0.18 * floatDamp;
				const xBob = Math.sin(phase * 0.7) * 0.045 * floatDamp;
				inst.floatGroup.position.set(xBob, yBob, 0);
				inst.floatGroup.rotation.set(
					Math.sin(phase * 0.6) * 0.05 * floatDamp,
					Math.sin(phase * 0.5) * 0.05 * floatDamp,
					Math.sin(phase * 0.4) * 0.03 * floatDamp,
				);
			}
		}

		/* Cursor — invisible, but the world position still has to track
		 *  the pointer so the repulsor below has somewhere to push the
		 *  letters away from. Pointer is sampled discretely so this still
		 *  lerps, just without rendering anything. */
		const cursorActive = hasMouseMoved && exit < 0.5 && cursorHit;
		if (cursorActive) {
			cursorPos.lerp(cursorTarget, Math.min(0.5, delta * 16));
		}

		/* Repulsor — voya's `vRefRocketAvoider` math, in both sections.
		 *  Spring-back uses a gentler lerp than the push-away so letters
		 *  glide back to their slot without overshoot or visible bouncing
		 *  (the user explicitly didn't want a springy wobble). The
		 *  static dot is skipped — it stays pinned regardless of where
		 *  the cursor is. */
		const pushLerp = Math.min(0.45, delta * 14);
		const returnLerp = Math.min(0.18, delta * 4);
		for (let i = 0; i < instances.length; i++) {
			const inst = instances[i];
			if (inst.id === "dot") {
				inst.repulseGroup.position.set(0, 0, 0);
				continue;
			}
			if (cursorActive) {
				inst.posGroup.getWorldPosition(_tmp3);
				const dist = _tmp3.distanceTo(cursorPos);
				if (dist < REPULSE_RADIUS) {
					_tmp.subVectors(_tmp3, cursorPos).normalize();
					// Magnitude scales with proximity but is capped at
					// REPULSE_MAX, so the letter dodges noticeably without
					// ever crossing into its neighbour's slot.
					const mag = Math.min((REPULSE_RADIUS - dist) * 0.55, REPULSE_MAX);
					_tmp.multiplyScalar(mag);
					// Both sections now use a front-facing camera with
					// glyphs anchored at z=0 (lineup OR ring), so the
					// repulse offset stays on the z=0 plane in every state.
					_tmp.z = 0;
					inst.repulseGroup.position.lerp(_tmp, pushLerp);
				} else {
					inst.repulseGroup.position.lerp(_zero, returnLerp);
				}
			} else {
				inst.repulseGroup.position.lerp(_zero, returnLerp);
			}
		}

		/* PAGE label — lives in BOTH sections. Position + scale lerp along
		 *  the `stateBlend` curve, so as the lineup folds into the ring
		 *  on the left, the label simultaneously slides from its s0
		 *  poster footer position (0, -2.5) to the ring centre (-7, 0)
		 *  and shrinks to 65% so it nests cleanly inside the orbiting
		 *  glyphs. During the exit phase the label drifts DOWN with the
		 *  letters (same EXIT_Y) so PAGE never gets visually orphaned at
		 *  the centre of an empty ring after the glyphs leave for the
		 *  video reveal. A small idle bob + a subtle s1 breath keep the
		 *  still logo-mark feeling alive while it's on stage. */
		labelMat.opacity = labelA;
		_labelPos.copy(LABEL_POS_S0).lerp(LABEL_POS_S1, blend);
		labelMesh.position.copy(_labelPos);
		labelMesh.position.y += Math.sin(time * 0.8) * 0.06 + EXIT_Y * exit;
		const labelBaseScale = THREE.MathUtils.lerp(LABEL_SCALE_S0, LABEL_SCALE_S1, blend);
		// Subtle breath in s1 only — ±2% scale so the label feels alive
		// at the centre of the orbit without the wobble being visible
		// in s0 (where the label is a static poster).
		const labelBreath = 1 + Math.sin(time * 1.4) * 0.02 * blend;
		labelMesh.scale.setScalar(labelBaseScale * labelBreath);

		/* ── Render pipeline ─────────────────────────────────────────────────
		 *  Three sequential passes per frame (the Testing Shader pattern):
		 *
		 *    1) composer.render() — draws the Motion 3D scene into the
		 *       composer's internal write buffer. `renderToScreen = false`
		 *       so the result lands in a sampleable texture rather than the
		 *       canvas. After the call, that texture is exposed as
		 *       `composer.readBuffer.texture`.
		 *
		 *    2) Simulation pass — bind rtB as the render target and draw
		 *       the simQuad. simMaterial samples rtA (last frame's ripple
		 *       state), advances the wave equation, and writes new state
		 *       into rtB.
		 *
		 *    3) Output pass — bind the canvas (renderTarget = null) and
		 *       draw the outputQuad. outputMaterial samples rtB (ripple
		 *       state) and the 3D scene texture, applies UV distortion +
		 *       specular, and writes the result to the canvas. Linear →
		 *       sRGB conversion happens inside the shader because the
		 *       composer no longer carries an OutputPass.
		 *
		 *  Finally swap rtA / rtB so the next frame's simulation reads
		 *  what we just wrote. The ripple intensity is also throttled
		 *  during the exit phase so the video reveal isn't fighting the
		 *  shader effect for visual attention. */
		composer.render();
		const sceneTexture = composer.readBuffer.texture;

		simMaterial.uniforms.time.value = rippleFrame++;
		simMaterial.uniforms.frame.value = rippleFrame;
		simMaterial.uniforms.textureA.value = rtA.texture;
		renderer.setRenderTarget(rtB);
		renderer.clear();
		renderer.render(simScene, rippleCamera);

		// Ripple intensity ramps down during the exit phase so the video
		// card rising into the centre doesn't have to compete with strong
		// distortion + sheen on top of it.
		const rippleStrength = 1 - exit;
		outputMaterial.uniforms.distortionAmount.value = 0.3 * rippleStrength;
		outputMaterial.uniforms.specularStrength.value = 1.0 * rippleStrength;
		outputMaterial.uniforms.textureA.value = rtB.texture;
		outputMaterial.uniforms.textureB.value = sceneTexture;
		renderer.setRenderTarget(null);
		renderer.render(outputScene, rippleCamera);

		const rippleSwap = rtA;
		rtA = rtB;
		rtB = rippleSwap;

		raf = requestAnimationFrame(animate);
	};

	const resume = () => {
		if (running) return;
		running = true;
		prevTime = performance.now();
		raf = requestAnimationFrame(animate);
	};
	const pause = () => {
		if (!running) return;
		running = false;
		cancelAnimationFrame(raf);
	};

	resume();

	/* ── Cleanup ─────────────────────────────────────────────────────────── */
	const disposeMaterial = (mat: THREE.Material) => {
		// The GLBs own their materials + textures now. Walk every property
		// of the material and dispose anything that's a THREE.Texture
		// (map, normalMap, roughnessMap, metalnessMap, …) before disposing
		// the material itself.
		for (const key of Object.keys(mat) as (keyof THREE.Material)[]) {
			const value = mat[key] as unknown;
			if (value && typeof value === "object" && (value as THREE.Texture).isTexture) {
				(value as THREE.Texture).dispose();
			}
		}
		mat.dispose();
	};

	const dispose = () => {
		running = false;
		cancelAnimationFrame(raf);
		ro.disconnect();
		window.removeEventListener("pointermove", onPointerMove);
		canvas.removeEventListener("pointerleave", onPointerLeave);

		for (const inst of instances) {
			scene.remove(inst.posGroup);
			inst.posGroup.traverse((obj) => {
				const mesh = obj as THREE.Mesh;
				if (!mesh.isMesh) return;
				if (mesh.geometry) mesh.geometry.dispose();
				const m = mesh.material;
				if (Array.isArray(m)) m.forEach(disposeMaterial);
				else if (m) disposeMaterial(m);
			});
		}

		// Cursor visual mesh + halo were removed at the user's request —
		// pointer tracking lives in module state, no scene objects left
		// to dispose for that subsystem.

		scene.remove(labelMesh);
		labelGeom.dispose();
		labelMat.dispose();
		labelTex.dispose();

		scene.remove(hemiLight);
		scene.remove(keyLight);

		// Release the PMREM environment map (kept on the scene itself).
		scene.environment = null;
		envTex.dispose();

		// Composer owns its render targets; disposing it releases the
		// internal write/read buffers and the RenderPass program.
		composer.dispose();

		// Ripple pipeline — the ping-pong targets are GPU memory hogs
		// (HalfFloat × canvas × DPR × 2) and the materials carry shader
		// programs. Both must be released explicitly because they're not
		// owned by the composer.
		rtA.dispose();
		rtB.dispose();
		simMaterial.dispose();
		outputMaterial.dispose();
		fullscreenGeom.dispose();

		renderer.dispose();
	};

	return {
		dispose,
		resume,
		pause,
		setProgress: (p: number) => {
			progressTarget = clamp01(p);
		},
		reset: () => {
			progressTarget = 0;
			progress = 0;
		},
	};
}

/* ── React island ───────────────────────────────────────────────────────── */

export default function MotionBackground() {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const hostRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		const host = hostRef.current;
		if (!canvas || !host) return;

		let cancelled = false;
		let handle: SceneHandle | null = null;
		let io: IntersectionObserver | null = null;

		const exposeApi = (h: SceneHandle) => {
			const api: MotionSceneAPI = { setProgress: h.setProgress, reset: h.reset };
			window.motionScene = api;
			// Back-compat alias for any caller still referencing the old
			// vortex global by name.
			window.motionVortex = api;
		};

		createScene(canvas)
			.then((res) => {
				if (cancelled) {
					res.dispose();
					return;
				}
				handle = res;
				exposeApi(res);

				// Pause the rAF loop the instant the hero scrolls offscreen —
				// same trick LogoPhysics uses. Without this we'd keep
				// rendering 7 emissive letters under whatever the user is
				// looking at next, which steals frames from LogoPhysics' own
				// WebGPU loop and is the second-biggest source of jitter.
				io = new IntersectionObserver(
					([entry]) => {
						if (entry.isIntersecting) handle?.resume();
						else handle?.pause();
					},
					{ rootMargin: "200px" },
				);
				io.observe(host);
			})
			.catch((err) => {
				// eslint-disable-next-line no-console
				console.error("MotionBackground: scene setup failed", err);
			});

		return () => {
			cancelled = true;
			io?.disconnect();
			handle?.dispose();
			handle = null;
			if (window.motionScene) window.motionScene = undefined;
			if (window.motionVortex) window.motionVortex = undefined;
		};
	}, []);

	return (
		<div id="motion-bg" ref={hostRef} className={styles.bg}>
			<canvas id="motion-canvas" ref={canvasRef} className={styles.canvas} />
			<div className={`${styles.fade} ${styles.fadeBottom}`} aria-hidden="true" />
			<div className={`${styles.fade} ${styles.fadeLeft}`} aria-hidden="true" />
			<div className={`${styles.fade} ${styles.fadeRight}`} aria-hidden="true" />
		</div>
	);
}
