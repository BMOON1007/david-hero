/**
 * MotionBackground — vanilla three.js port of voya's home-page first two
 * scroll-section animations, retargeted at the `M-o-t-i-o-n-.` GLBs in
 * `public/characters/*.glb`.
 *
 * Each Motion-letter glyph (M, o, t, i, o, n) is a soft-body BALLOON tied
 * to a rope, driven by Ammo.js (Bullet WASM). Mirrors the davidtidman.com
 * balloon sim that lives at `threejs-balloon/src/BalloonPhysics.js` —
 * pressure / stiffness / rope topology / kinematic anchor / poker logic
 * are all carried over. The wrinkle here is that we host SIX balloons in
 * one world, and we move their kinematic ground anchors per scroll
 * progress so the lineup → ring choreography drags the strings (and the
 * letters dangling off them) along.
 *
 * Hero.tsx talks to the scene through a single global API written here:
 *
 *   window.motionScene.setProgress(0..1)
 *   window.motionScene.reset()
 *
 * `window.motionVortex` is aliased to the same object so any leftover
 * references in older code paths continue to work without throwing.
 *
 * The previous build had a fullscreen ripple/water shader pipeline (ports
 * of the Testing Shader sandbox). It has been removed in this revision —
 * the balloon physics is the new visual centerpiece, and the ripple
 * distortion was muddying the rope detail on every glyph.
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
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import LetterBalloonPhysics from "./LetterBalloonPhysics";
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
	/** Per-letter offset (in body-local X/Y/Z) for where the rendered
	 *  rope's TOP attaches to the letter. Default is (0, 0, 0) — the
	 *  letter's bottom-centre. `n`'s bbox bottom-centre is the empty
	 *  space between its two legs, so we shift its rope onto the left
	 *  leg. Other glyphs whose bbox bottom-centre lands on actual
	 *  geometry (M's middle vertex, o's torus, t / i's stem, dot) don't
	 *  need any offset. */
	ropeAttachX?: number;
};

// File names are lower-case on the new model set (m.glb, n.glb, …). On
// case-sensitive servers (Linux / Vercel preview) the previous upper-case
// urls 404'd silently, leaving the slots empty — that was the "models
// not showing on the page" symptom.
const SLOTS: Slot[] = [
	{ id: "M", url: "/characters/M.glb", color: "#ef4444" }, // pure red
	{ id: "o1", url: "/characters/o.glb", color: "#a855f7" }, // vivid purple
	{ id: "t", url: "/characters/t.glb", color: "#06b6d4" }, // deep cyan
	{ id: "i", url: "/characters/i.glb", color: "#eab308" }, // golden yellow
	{ id: "o2", url: "/characters/o.glb", color: "#ec4899" }, // hot pink
	// `n`'s bbox bottom-centre is the gap between its two legs, so the
	// rope was emerging from empty space. Shift the rope's top
	// attachment onto the left leg (≈ -0.7 in body-local X with our
	// 3-unit-tall letter normalisation) so the string visibly meets
	// the actual letter material.
	{ id: "n", url: "/characters/n.glb", color: "#22c55e", ropeAttachX: -0.7 }, // emerald green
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

// Section-0 spacing was 3.3 — felt cramped per the user. 4.0 gives every
// glyph ~1.5 units of clearance on either side; the lineup spans 24 world
// units which still fits inside the 16:9 frustum (half-width ≈ 16.2 at
// z=0 with CAM_FRONT at z=20, FOV 45°).
const HORIZONTAL_SPACING = 4.0;
const HORIZONTAL_POSITIONS: THREE.Vector3[] = SLOTS.map((slot, i) => {
	const center = (SLOTS.length - 1) / 2;
	const yOffset = slot.id === "dot" ? -0.95 : 0;
	return new THREE.Vector3((i - center) * HORIZONTAL_SPACING, yOffset, 0);
});

// Section-1 layout: letters are COLLECTED on the left side of the
// viewport, gathered around `RING_CENTER`. The seed offsets below are
// hand-picked NON-symmetric positions — one glyph slightly higher,
// another a bit lower, no two on the same row or column — so the pile
// reads as a casual bouquet of balloons clipped together rather than
// a deliberate Motion-word arrangement. All offsets are in the z=0
// plane (same depth, no overlap front-to-back), per the user's "one
// plan, one higher and one left or so" direction.
//
// Rigid-body collisions in physics push any too-close pairs apart, so
// the seed numbers don't have to be spaced perfectly — they just need
// to be visually distinct starting points.
const RING_CENTER = new THREE.Vector3(-9, 0, 0);
const COLLECTED_OFFSETS: THREE.Vector3[] = (() => {
	// Per-letter seed offsets relative to RING_CENTER. Order follows
	// SLOTS: M, o1, t, i, o2, n, dot. The dot is unused (it's a flat
	// plane managed separately) but kept in the array so indexing
	// stays in sync with `SLOTS`.
	//
	// Spacing is tuned so every pair of seeds is ≥ 2.5 units apart —
	// further than the largest letter's collision radius (≈1.5 for M
	// and o), so even with the wind/push forces nudging things, no
	// two letters end up overlapping at rest. Composition is one
	// "higher" cluster (n, o1, o2) and one "lower" cluster (M, i, t)
	// at slightly varied heights, which reads as a casually arranged
	// bouquet rather than a tidy grid.
	const seeds: ReadonlyArray<readonly [number, number]> = [
		[-2.7, -1.5],   // M  — large, sits low-left as the visual anchor
		[-0.5,  1.7],   // o1 — top middle-left
		[ 3.0, -0.8],   // t  — bottom right
		[ 0.7, -1.7],   // i  — narrow, tucks low between M and t
		[ 2.5,  1.5],   // o2 — top right
		[-3.0,  1.4],   // n  — top left
		[ 0,    0],     // dot (unused, placeholder)
	];
	return SLOTS.map((slot, i) => {
		if (slot.id === "dot") return new THREE.Vector3(0, 0, 0);
		const [x, y] = seeds[i];
		return new THREE.Vector3(x, y, 0);
	});
})();

const CAM_FRONT = new THREE.Vector3(0, 0, 20);
const CAM_TOP = new THREE.Vector3(0, 0, 22);

const LABEL_POS_S0 = new THREE.Vector3(0, -2.5, 0);
const LABEL_POS_S1 = RING_CENTER.clone();
const LABEL_SCALE_S0 = 1.0;
const LABEL_SCALE_S1 = 0.62;

/** Letters drift down past the camera near the end of the pin so the video
 *  showcase reveal has empty centre stage. -12 puts them just below the
 *  visible viewport bottom (~-8.3 at z=0 with our camera) — far enough
 *  to be invisible, close enough that scroll-back from section 2 doesn't
 *  whip them on the way home (the previous -25 caused fast-scroll
 *  reversal to slam the rigid bodies through the lineup with enough
 *  momentum to overshoot and bounce). */
const EXIT_Y = -12;

/** Vertical distance from a letter's BOTTOM-centre to its kinematic
 *  ground anchor (the bottom of its rope). With +Y world gravity, the
 *  balloon floats upward away from the anchor; the rope you see is the
 *  string holding the letter down. 6.5 units gives every glyph a
 *  generous, visible string between its bottom edge and its anchor. */
const STRING_LENGTH = 6.5;

/** Half the world-space height of a letter (after scaling). Letters
 *  are normalised so their vertical extent equals `TARGET_HEIGHT` (3.0
 *  in the loader), so half-height is 1.5. Used to convert from a letter's
 *  visual-centre position (what the layout keyframes track) to its
 *  bottom-centre position (where the rope attaches). */
const LETTER_HALF_HEIGHT = 1.5;

/* ── Easing ──────────────────────────────────────────────────────────────── */

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function stateBlend(p: number): number {
	if (p < 0.26) return 0;
	if (p < 0.48) return easeInOutCubic((p - 0.26) / 0.22);
	return 1;
}

const LETTER_STAGGER_STEP = 0.04;
function letterBlend(p: number, idx: number): number {
	const shifted = p - idx * LETTER_STAGGER_STEP * 0.5;
	return stateBlend(shifted);
}

function labelOpacity(p: number): number {
	// Section 0 (lineup): PAGE visible as a poster footer.
	// Section 1 onward (collected pile / video reveal): PAGE hidden.
	// User feedback was that the label cluttered the section-1
	// composition, so we now fade it out as the lineup→collected
	// transition begins (~p=0.20) and keep it hidden for the rest of
	// the timeline.
	if (p < 0.20) return 1;
	if (p < 0.32) return 1 - smooth((p - 0.20) / 0.12);
	return 0;
}

function exitFactor(p: number): number {
	if (p < 0.78) return 0;
	if (p < 0.95) return smooth((p - 0.78) / 0.17);
	return 1;
}

/* ── Procedural textures ────────────────────────────────────────────────── */

function createLabelTexture(text: string): THREE.CanvasTexture {
	const W = 1536;
	const H = 384;
	const c = document.createElement("canvas");
	c.width = W;
	c.height = H;
	const ctx = c.getContext("2d");
	if (!ctx) throw new Error("MotionBackground: no 2D context for label texture");

	ctx.clearRect(0, 0, W, H);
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

	ctx.shadowColor = "rgba(180, 215, 255, 0.5)";
	ctx.shadowBlur = 22;
	ctx.fillStyle = "rgba(255, 245, 232, 0.4)";
	drawText();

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

/* ── Helpers ────────────────────────────────────────────────────────────── */

/**
 * Wait for the global Ammo factory exposed by the <script> tag in
 * index.html, then call it (optionally with an Emscripten module-options
 * blob, e.g. `{ INITIAL_MEMORY }`).
 */
function waitForAmmo(
	moduleOpts?: Record<string, unknown>,
	timeoutMs = 8000,
): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const start = performance.now();
		const tick = () => {
			if (typeof window.Ammo === "function") {
				// Emscripten factories take an optional module-overrides object
				// as their first argument. Cast to `any` because the global
				// declaration only types it as a no-arg factory.
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				const factory = window.Ammo as any;
				resolve(moduleOpts ? factory(moduleOpts) : factory());
				return;
			}
			if (performance.now() - start > timeoutMs) {
				reject(new Error("Ammo.js failed to load"));
				return;
			}
			requestAnimationFrame(tick);
		};
		tick();
	});
}

/**
 * Pull every Mesh out of a loaded GLB scene, bake their world matrices,
 * and merge them into ONE BufferGeometry. Letter GLBs sometimes ship as
 * multi-mesh nodes (M has multiple strokes), so naively grabbing the first
 * mesh would silently drop pieces of the letter from the visual.
 *
 * Position is the only attribute we need to keep consistent across the
 * merge — UVs and per-mesh normals would block `mergeGeometries` (it
 * requires identical attribute sets on every input). Normals are
 * recomputed once on the merged result.
 */
function flattenSceneToGeometry(scene: THREE.Object3D): THREE.BufferGeometry {
	const parts: THREE.BufferGeometry[] = [];
	scene.updateMatrixWorld(true);
	scene.traverse((obj) => {
		const mesh = obj as THREE.Mesh;
		if (!mesh.isMesh || !mesh.geometry) return;
		const cloned = mesh.geometry.clone();
		const stripped = new THREE.BufferGeometry();
		stripped.setAttribute("position", cloned.getAttribute("position"));
		if (cloned.getIndex()) stripped.setIndex(cloned.getIndex());
		stripped.applyMatrix4(mesh.matrixWorld);
		// Snap subnormal floats from matrix multiplication to clean zeros.
		const arr = stripped.attributes.position.array as Float32Array;
		for (let i = 0; i < arr.length; i++) {
			if (Math.abs(arr[i]) < 1e-7) arr[i] = 0;
		}
		stripped.attributes.position.needsUpdate = true;
		// Convert non-indexed → indexed so mergeGeometries doesn't fall over.
		if (!stripped.getIndex()) {
			const count = (stripped.attributes.position.count) | 0;
			const idx = count < 65536 ? new Uint16Array(count) : new Uint32Array(count);
			for (let i = 0; i < count; i++) idx[i] = i;
			stripped.setIndex(new THREE.BufferAttribute(idx, 1));
		}
		parts.push(stripped);
	});

	if (parts.length === 0) {
		return new THREE.SphereGeometry(0.5, 16, 12);
	}
	const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
	if (!merged) return parts[0];
	merged.computeVertexNormals();
	merged.computeBoundingBox();
	return merged;
}

/* ── Scene factory ──────────────────────────────────────────────────────── */

interface DotInstance {
	id: "dot";
	posGroup: THREE.Group;
	mesh: THREE.Mesh;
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
	// Match LogoPhysics' pixel-ratio cap.
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	// NoToneMapping — keeps the saturated palette vivid (ACES would
	// compress it back toward grey). Same reasoning as the previous build.
	renderer.toneMapping = THREE.NoToneMapping;

	const scene = new THREE.Scene();

	const camera = new THREE.PerspectiveCamera(45, initialW / initialH, 0.1, 200);
	camera.position.copy(CAM_FRONT);
	camera.lookAt(0, 0, 0);

	/* ── Environment map ─────────────────────────────────────────────────── */
	const pmremGen = new THREE.PMREMGenerator(renderer);
	pmremGen.compileEquirectangularShader();
	const envScene = new RoomEnvironment();
	const envTex = pmremGen.fromScene(envScene, 0.04).texture;
	scene.environment = envTex;
	pmremGen.dispose();

	/* ── Lighting ────────────────────────────────────────────────────────── */
	const hemiLight = new THREE.HemisphereLight(0xeaf2ff, 0x402a5c, 0.32);
	scene.add(hemiLight);

	const keyLight = new THREE.DirectionalLight(0xffffff, 0.45);
	keyLight.position.set(3, 7, 8);
	scene.add(keyLight);

	/* ── Boot Ammo + create the multi-balloon physics world ──────────────── */
	// Wait for the global Ammo factory loaded by the <script> tag in
	// index.html. The three.js build of `ammo.wasm.wasm` hard-caps its
	// memory import at 1024 pages (64 MB), so we DON'T pass an
	// `INITIAL_MEMORY` override — anything above the module's compiled
	// maximum throws a `LinkError` at instantiate time. 64 MB is enough
	// for our setup because letters are RIGID bodies (sphere shapes, a
	// few hundred bytes each) and only ropes are soft bodies (32-segment
	// each — well under a megabyte total for all six).
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const Ammo = await waitForAmmo() as any;
	const physics = new LetterBalloonPhysics(Ammo);
	physics.setCamera(camera);

	/* ── Load all GLBs ───────────────────────────────────────────────────── */
	const loader = new GLTFLoader();
	const TARGET_HEIGHT = 3.0;

	const slotResults = await Promise.all(
		SLOTS.map(async (slot) => {
			if (slot.id === "dot") return { slot, scene: null as THREE.Object3D | null };
			const gltf = await loader.loadAsync(slot.url);
			return { slot, scene: gltf.scene };
		}),
	);

	const dotInstances: DotInstance[] = [];

	for (let i = 0; i < SLOTS.length; i++) {
		const slot = SLOTS[i];
		const gltfScene = slotResults[i].scene;

		if (slot.id === "dot") {
			// Static 2D period — flat plane, NOT a soft body. Sits at its
			// horizontal slot and fades out as the lineup folds into the
			// section-1 ring.
			const dotTex = createDotTexture(slot.color);
			const dotMat = new THREE.MeshBasicMaterial({
				map: dotTex,
				transparent: true,
				depthWrite: false,
				toneMapped: false,
			});
			const dotMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), dotMat);
			dotMesh.userData.dotTexture = dotTex;
			const sizeMult = slot.sizeMultiplier ?? 1;
			dotMesh.scale.setScalar(TARGET_HEIGHT * sizeMult);
			const posGroup = new THREE.Group();
			posGroup.add(dotMesh);
			posGroup.position.copy(HORIZONTAL_POSITIONS[i]);
			scene.add(posGroup);
			dotInstances.push({ id: "dot", posGroup, mesh: dotMesh });
			continue;
		}

		// Letter — collapse the GLB into a single triangle list and
		// normalise its extent to TARGET_HEIGHT (Y-anchored so wide and
		// narrow glyphs read at the same depth).
		if (!gltfScene) continue;
		const flat = flattenSceneToGeometry(gltfScene);
		flat.computeBoundingBox();
		const bbox = flat.boundingBox!;
		const size = new THREE.Vector3();
		const center = new THREE.Vector3();
		bbox.getSize(size);
		bbox.getCenter(center);
		const sizeMult = slot.sizeMultiplier ?? 1;
		const scaleFactor = (TARGET_HEIGHT * sizeMult) / Math.max(size.y, 1e-3);
		// Translate geometry so its X/Z are centred on origin and the
		// BOTTOM of its bounding box lands at y=0 in the mesh's local
		// frame. Combined with the body-position offset below, this puts
		// the rigid body's origin (= rope attachment point) at the
		// letter's bottom-centre, exactly where you'd tie a string to a
		// real balloon. The previous code used `bbox.center.y` here,
		// which put the body origin at the geometric centre — strings
		// emerged from the middle of each glyph, which read as the rope
		// passing through the model.
		flat.translate(-center.x, -bbox.min.y, -center.z);
		flat.scale(scaleFactor, scaleFactor, scaleFactor);
		flat.computeVertexNormals();

		// Per-slot vivid plastic — same look as before, but on a soft body
		// (so the surface highlights now follow the real-time deformation).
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
			side: THREE.DoubleSide,
		});

		// Body sits at the letter's BOTTOM-centre, not its visual centre.
		// Geometry was translated above so its bottom is at local y=0,
		// which means content extends UP from the body origin by
		// `letterHeight`. To keep the visible letter centred on its
		// lineup slot, the body is placed half-letter-height BELOW that
		// slot's y. The rope's top end then attaches at the bottom of
		// the visible glyph (= body origin), and the rope hangs straight
		// down from there to its kinematic ground anchor STRING_LENGTH
		// further below.
		const letterHeight = TARGET_HEIGHT * sizeMult;
		const halfHeight = letterHeight * 0.5;
		const targetPos = HORIZONTAL_POSITIONS[i].clone();
		targetPos.y -= halfHeight;
		const anchorPos = targetPos.clone();
		anchorPos.y -= STRING_LENGTH;

		physics.addBalloon({
			id: slot.id,
			geometry: flat,
			material,
			basePosition: anchorPos,
			balloonStartPosition: targetPos,
			ropeAttachOffset: slot.ropeAttachX
				? new THREE.Vector3(slot.ropeAttachX, 0, 0)
				: undefined,
		});
	}

	// Add every balloon mesh + rope mesh to the scene in one shot.
	for (const obj of physics.getMeshes()) scene.add(obj);

	// Pre-warm the simulation so the first visible frame is at mechanical
	// equilibrium. Without this every page load showed each letter spring
	// from its naive starting height up to its true rope-tension resting
	// position — a noticeable 1–2 s "bounce-in" on top of any scroll-
	// triggered motion. settle() blocks for ≈1 simulated second of physics
	// (sub-millisecond per sub-step on the WASM side) and once it returns
	// the rope-letter chain is already at rest, so the first animate()
	// frame snaps cleanly into the lineup layout.
	physics.settle();

	/* ── PAGE label ──────────────────────────────────────────────────────── */
	const labelTex = createLabelTexture("PAGE");
	const labelMat = new THREE.MeshBasicMaterial({
		map: labelTex,
		transparent: true,
		opacity: 0,
		toneMapped: false,
		depthWrite: false,
	});
	const labelGeom = new THREE.PlaneGeometry(10, 2.5);
	const labelMesh = new THREE.Mesh(labelGeom, labelMat);
	labelMesh.position.set(0, -2.5, 0);
	scene.add(labelMesh);

	/* ── State ───────────────────────────────────────────────────────────── */
	let progressTarget = 0;
	let progress = 0;

	// Hoisted up so the click handler can read it without hitting the TDZ.
	const raycaster = new THREE.Raycaster();
	const pointerNDC = new THREE.Vector2(0, 0);
	let hasMouseMoved = false;

	const onPointerMove = (e: PointerEvent) => {
		const rect = canvas.getBoundingClientRect();
		pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
		pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
		hasMouseMoved = true;
	};
	window.addEventListener("pointermove", onPointerMove, { passive: true });

	// Click → punch whichever letter the cursor is over with an impulse.
	// `pointer-events` on `.bg` is `none` so the clicks pass through normally;
	// we attach to `window` for the same reason cursor tracking does. Hero
	// CTAs sit on top of the same hit area, so we early-out on clicks
	// outside the canvas rect AND on clicks that don't hit a letter mesh.
	const _clickNDC = new THREE.Vector2();
	const _clickDir = new THREE.Vector3();
	const onPointerDown = (e: PointerEvent) => {
		const rect = canvas.getBoundingClientRect();
		if (
			e.clientX < rect.left || e.clientX > rect.right ||
			e.clientY < rect.top || e.clientY > rect.bottom
		) return;
		_clickNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
		_clickNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
		raycaster.setFromCamera(_clickNDC, camera);
		const hits = raycaster.intersectObjects(physics.getBalloonMeshes(), false);
		if (!hits.length) return;
		// Impulse direction = camera ray. The letter swings away from the
		// camera (like a real balloon getting flicked from in front of it).
		_clickDir.copy(raycaster.ray.direction);
		physics.pokeAt(hits[0].point, _clickDir);
	};
	window.addEventListener("pointerdown", onPointerDown);

	const onPointerLeave = () => {
		hasMouseMoved = false;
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
	});
	ro.observe(canvas);

	/* ── Animation loop ──────────────────────────────────────────────────── */
	const _tmp = new THREE.Vector3();
	const _collectedPos = new THREE.Vector3();
	const _anchorPos = new THREE.Vector3();
	const _targetPos = new THREE.Vector3();
	const _camLook = new THREE.Vector3(0, 0, 0);
	const _labelPos = new THREE.Vector3();
	// Shared bunch point — every visible rope is rendered as a curve
	// converging at this single world-space position. Lerps from below
	// the lineup centre (section 0) to below the ring centre (section 1)
	// so the bouquet's "hand" tracks whichever layout is active.
	const _bunchPoint = new THREE.Vector3();
	// Cursor plane and intersection scratch. Letters live on z=0, so we
	// intersect the cursor ray with the z=0 plane to get a defined world
	// position to feed into the physics push force. `Plane(normal=+Z, 0)`
	// means "the plane through origin facing camera". The intersect call
	// returns null when the ray is parallel to the plane (never happens
	// with our perspective camera).
	const _cursorPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
	const _cursorWorld = new THREE.Vector3();

	let prevTime = performance.now();
	let running = false;
	let raf = 0;

	const animate = () => {
		if (!running) return;
		const now = performance.now();
		const delta = Math.min((now - prevTime) / 1000, 0.1);
		prevTime = now;

		progress = progressTarget;

		const blend = stateBlend(progress);
		const labelA = labelOpacity(progress);
		const exit = exitFactor(progress);
		const time = now * 0.001;

		/* Camera — direct assignment, no per-frame lerp. */
		_tmp.copy(CAM_FRONT).lerp(CAM_TOP, blend);
		camera.position.copy(_tmp);
		camera.lookAt(_camLook);
		camera.updateMatrixWorld();

		/* Drive each balloon's KINEMATIC ground anchor along the layout
		 *  curve. In section 0 the anchor sits below each letter's
		 *  lineup slot; in section 1 every anchor converges around
		 *  RING_CENTER (with the per-letter `COLLECTED_OFFSETS` jitter
		 *  to seed the cluster) so the rigid-body collision spheres
		 *  push the letters into a non-overlapping pile. The previous
		 *  rotating ring formation has been removed at the user's
		 *  request — letters are now COLLECTED at the left, packed by
		 *  physics, with no orbit. */
		for (let i = 0; i < SLOTS.length; i++) {
			const slotEntry = SLOTS[i];
			if (slotEntry.id === "dot") continue;
			const lBlend = letterBlend(progress, i);

			// Section-1 collected slot: a small per-letter offset
			// (`COLLECTED_OFFSETS[i]`) added to RING_CENTER. Each
			// letter targets a distinct seed position so the physics
			// solver has a non-degenerate starting point; rigid-body
			// collisions then refine the actual final layout.
			_collectedPos.copy(COLLECTED_OFFSETS[i]).add(RING_CENTER);
			_targetPos.copy(HORIZONTAL_POSITIONS[i]).lerp(_collectedPos, lBlend);
			_targetPos.y += EXIT_Y * exit;

			// Anchor sits a full LETTER_HALF_HEIGHT + STRING_LENGTH below
			// the letter's visual-centre target, so the rope attaches at
			// the letter's bottom edge and hangs STRING_LENGTH from there.
			// The previous per-frame anchor sine-wobble was removed —
			// `LetterBalloonPhysics.update()` now applies an ambient
			// wind force directly to each letter rigid body, which
			// gives a more natural "balloons drifting in air" feel
			// (and avoids the frame-1 jolt the anchor-wobble used to
			// cause if the wobble ramp wasn't tuned just right).
			_anchorPos.copy(_targetPos);
			_anchorPos.y -= LETTER_HALF_HEIGHT + STRING_LENGTH;

			physics.setBaseAnchor(slotEntry.id, _anchorPos);
		}

		/* Bunch point — single world position every visible rope
		 *  converges toward. Lerps along the same `blend` curve as the
		 *  letters: at the lineup centre (x=0) in section 0, at the
		 *  ring centre in section 1. Y is set well below the visible
		 *  viewport (≈ -12, vs ~-8.3 visible-bottom at z=0 with our
		 *  camera) so the "hand" where the strings converge is OFF-
		 *  SCREEN — every visible rope just exits the bottom of the
		 *  frame and looks like it continues forever. EXIT_Y carries
		 *  the bunch point even further off-stage with the letters
		 *  during the video reveal.  Each rope's TOP end uses
		 *  `ropeAttachOffset` (configured per letter in SLOTS) to land
		 *  on actual geometry instead of any negative space at the
		 *  letter's bottom-centre. */
		const bunchX = THREE.MathUtils.lerp(0, RING_CENTER.x, blend);
		const bunchY = -12 + EXIT_Y * exit;
		_bunchPoint.set(bunchX, bunchY, 0);
		physics.setBunchPoint(_bunchPoint);

		/* Dot (static 2D period) — keeps the original behaviour. Sized
		 *  so it fades out as the lineup folds into the ring. */
		for (const dot of dotInstances) {
			const dotIdx = SLOTS.findIndex((s) => s.id === "dot");
			const targetScale = Math.max(0, 1 - blend * 1.8);
			_targetPos.copy(HORIZONTAL_POSITIONS[dotIdx]);
			_targetPos.y += EXIT_Y * exit;
			dot.posGroup.position.copy(_targetPos);
			dot.posGroup.scale.setScalar(targetScale);
		}

		/* PAGE label — same blend curve as the letters. */
		labelMat.opacity = labelA;
		_labelPos.copy(LABEL_POS_S0).lerp(LABEL_POS_S1, blend);
		labelMesh.position.copy(_labelPos);
		labelMesh.position.y += Math.sin(time * 0.8) * 0.06 + EXIT_Y * exit;
		const labelBaseScale = THREE.MathUtils.lerp(LABEL_SCALE_S0, LABEL_SCALE_S1, blend);
		const labelBreath = 1 + Math.sin(time * 1.4) * 0.02 * blend;
		labelMesh.scale.setScalar(labelBaseScale * labelBreath);

		/* Hover + cursor push detection — single raycast feeds both:
		 *
		 *   1) hover scale + emissive bloom: triggered when the cursor
		 *      ray actually intersects a letter mesh (raycaster does
		 *      precise mesh-vs-ray intersection).
		 *
		 *   2) cursor push: triggered for any letter within radius of
		 *      the cursor's projection onto the letter plane (z=0).
		 *      Uses the SAME ray, but intersected with a flat plane
		 *      instead of meshes, so we get a defined cursor world
		 *      position even when the cursor is between glyphs. The
		 *      physics module handles the per-letter falloff and
		 *      central-force application — see `applyCentralForce`
		 *      loop in `LetterBalloonPhysics.update()`.
		 *
		 *   `exit < 0.5` gate: during the section-2 → video-reveal
		 *   transition the letters drift off-camera; suppressing both
		 *   effects there avoids a flash of hover/push as they
		 *   disappear. */
		let hoveredId: string | null = null;
		let cursorWorld: THREE.Vector3 | null = null;
		if (hasMouseMoved && exit < 0.5) {
			raycaster.setFromCamera(pointerNDC, camera);
			const hits = raycaster.intersectObjects(physics.getBalloonMeshes(), false);
			if (hits.length) {
				hoveredId = physics.getBalloonIdFromMesh(hits[0].object);
			}
			// Project the cursor ray onto the letter plane (z=0) so the
			// physics module has a defined cursor position to push from
			// even when the ray doesn't hit any glyph mesh.
			if (raycaster.ray.intersectPlane(_cursorPlane, _cursorWorld)) {
				cursorWorld = _cursorWorld;
			}
		}
		physics.setHovered(hoveredId);
		physics.setCursor(cursorWorld);
		document.body.style.cursor = hoveredId ? "pointer" : "auto";

		/* Step the world & sync letter / rope vertices. */
		physics.update(delta);

		renderer.render(scene, camera);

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
	const dispose = () => {
		running = false;
		cancelAnimationFrame(raf);
		ro.disconnect();
		window.removeEventListener("pointermove", onPointerMove);
		window.removeEventListener("pointerdown", onPointerDown);
		canvas.removeEventListener("pointerleave", onPointerLeave);

		physics.dispose();

		for (const dot of dotInstances) {
			scene.remove(dot.posGroup);
			(dot.mesh.geometry as THREE.BufferGeometry).dispose();
			const m = dot.mesh.material as THREE.Material & {
				map?: THREE.Texture;
			};
			m.map?.dispose();
			m.dispose();
		}

		scene.remove(labelMesh);
		labelGeom.dispose();
		labelMat.dispose();
		labelTex.dispose();

		scene.remove(hemiLight);
		scene.remove(keyLight);

		scene.environment = null;
		envTex.dispose();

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
