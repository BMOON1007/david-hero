/**
 * LogoPhysics — vanilla three.js + cannon-es, driven by the Motion.page SDK.
 *
 * Renders 19 partner-logo boxes in a WebGPU physics sandbox with mouse
 * repulsion, scroll-driven alignment into a logo formation, and click-to-feature
 * spotlight (extruded SVG version of the selected logo).
 *
 * Scroll behaviour is delegated to the Motion.page SDK (`pin: true`,
 * `scrub: 0.3`) — the section pins to the top, scroll progress (0→1) is
 * piped into the WebGPU scene's `setAlignment(progress)` so the physics
 * formation scrubs forward and backward with the user's scroll.
 *
 * The scene is hand-wired against the raw three.js and cannon-es APIs — no
 * @react-three/fiber, drei, or @react-three/rapier — which keeps the bundle
 * lean and avoids the reconciler / cast hacks those libraries require to work
 * on top of WebGPURenderer.
 */

import { useCallback, useEffect, useRef } from "react";
import * as THREE from "three";
import { WebGPURenderer, RectAreaLightNode } from "three/webgpu";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RectAreaLightTexturesLib } from "three/examples/jsm/lights/RectAreaLightTexturesLib.js";
import { SVGLoader } from "three/examples/jsm/loaders/SVGLoader.js";
import { Motion, type AnimationEntry } from "@motion.page/sdk";
import PinProgressBar, { type PinProgressBarHandle } from "../PinProgressBar/PinProgressBar";
import styles from "./LogoPhysics.module.css";

const PHYSICS_FIXED_DT = 1 / 60;
const PHYSICS_MAX_SUBSTEPS = 3;

const WALL_THICKNESS = 0.5;
const TARGET_VISIBLE_WIDTH = 28;

const DROP_BASE_Y = 10;
const DROP_STAGGER_Y = 0.9;
const DROP_SPREAD_X = 6;
const DROP_SPREAD_Z = 1.2;

const MOUSE_RADIUS = 3.0;
const MOUSE_BASE_STRENGTH = 0.045;
const MOUSE_VELOCITY_MULTIPLIER = 0.18;
const MOUSE_MAX_IMPULSE = 0.3;
const MOUSE_TORQUE_SCALE = 0.05;

const LOGO_COUNT = 19;

const TARGET_POSITIONS: ReadonlyArray<readonly [number, number, number]> = [
	[-2, -2, 0],
	[-2, -1, 0],
	[-2, 0, 0],
	[-2, 1, 0],
	[-2, 2, 0],
	[-2, 3, 0],

	[2, -2, 0],
	[2, -1, 0],
	[2, 0, 0],
	[2, 1, 0],
	[2, 2, 0],
	[2, 3, 0],

	[-1, 2, 0],
	[-0.5, 1, 0],
	[0, 0, 0],
	[0.5, 1, 0],
	[1, 2, 0],

	[3, -1.5, 0],
	[3, -2.5, 0],
];

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const _dropRng = mulberry32(0xc0ffee);
const _spread = (range: number) => (_dropRng() - 0.5) * range;

const INITIAL_POSITIONS: Array<[number, number, number]> = Array.from(
	{ length: LOGO_COUNT },
	(_, i): [number, number, number] => [
		_spread(DROP_SPREAD_X * 2),
		DROP_BASE_Y + i * DROP_STAGGER_Y,
		_spread(DROP_SPREAD_Z),
	],
);

const INITIAL_ROTATIONS: Array<[number, number, number]> = Array.from(
	{ length: LOGO_COUNT },
	(): [number, number, number] => [_dropRng(), _dropRng(), _dropRng()],
);

const LOGO_SRCS: readonly string[] = [
	"/logos/wordpress.svg",
	"/logos/react.svg",
	"/logos/vue.svg",
	"/logos/astro.svg",
	"/logos/elementor.svg",
	"/logos/html5.svg",
	"/logos/shopify.svg",
	"/logos/webflow.svg",
	"/logos/wix.svg",
	"/logos/bricks.svg",
	"/logos/claude.svg",
	"/logos/oxygen.svg",
	"/logos/nextjs.svg",
	"/logos/svelte.svg",
	"/logos/tailwind.svg",
	"/logos/nuxt.svg",
	"/logos/angular.svg",
	"/logos/framer.svg",
	"/logos/squarespace.svg",
];

const LOGO_COLORS: readonly string[] = [
	"#2b6cb0",
	"#61dafb",
	"#42b883",
	"#ff5d01",
	"#92003b",
	"#e44d26",
	"#96bf48",
	"#4353ff",
	"#0c6efc",
	"#e44a26",
	"#d97757",
	"#3ecf8e",
	"#ffffff",
	"#ff3e00",
	"#38bdf8",
	"#00dc82",
	"#dd0031",
	"#0055ff",
	"#ffffff",
];

async function loadExtrudedSvg(
	src: string,
	targetSize: number,
	depth: number,
	fallbackColor: string,
): Promise<THREE.Group> {
	const text = await (await fetch(src)).text();
	const loader = new SVGLoader();
	const data = loader.parse(text);
	const inner = new THREE.Group();

	const EXTRUDE_DEPTH = 5;
	const Z_STACK_STEP = EXTRUDE_DEPTH * 0.05;
	let renderOrder = 0;

	for (const path of data.paths) {
		const style =
			(
				path.userData as
					| {
							style?: {
								fill?: string;
								fillOpacity?: number;
								stroke?: string;
								strokeOpacity?: number;
							};
					  }
					| undefined
			)?.style ?? {};

		const fillColor = style.fill;
		if (fillColor !== undefined && fillColor !== "none") {
			const opacity = style.fillOpacity ?? 1;
			const material = new THREE.MeshBasicMaterial({
				color: new THREE.Color().setStyle(fillColor),
				opacity,
				transparent: opacity < 1,
				side: THREE.FrontSide,
				toneMapped: false,
			});
			const shapes = SVGLoader.createShapes(path);
			for (const shape of shapes) {
				const geo = new THREE.ExtrudeGeometry(shape, {
					depth: EXTRUDE_DEPTH,
					bevelEnabled: false,
					curveSegments: 14,
				});
				const mesh = new THREE.Mesh(geo, material);
				mesh.position.z = renderOrder * Z_STACK_STEP;
				mesh.renderOrder = renderOrder++;
				inner.add(mesh);
			}
		}

		const strokeColor = style.stroke;
		if (strokeColor !== undefined && strokeColor !== "none") {
			const opacity = style.strokeOpacity ?? 1;
			const material = new THREE.MeshBasicMaterial({
				color: new THREE.Color().setStyle(strokeColor),
				opacity,
				transparent: opacity < 1,
				side: THREE.DoubleSide,
				toneMapped: false,
			});
			for (const subPath of path.subPaths) {
				const geo = SVGLoader.pointsToStroke(
					subPath.getPoints(),
					(path.userData as { style: Parameters<typeof SVGLoader.pointsToStroke>[1] }).style,
				);
				if (geo) {
					const mesh = new THREE.Mesh(geo, material);
					mesh.position.z = renderOrder * Z_STACK_STEP + EXTRUDE_DEPTH + 0.001;
					mesh.renderOrder = renderOrder++;
					inner.add(mesh);
				}
			}
		}
	}

	const box = new THREE.Box3().setFromObject(inner);
	const size = new THREE.Vector3();
	const center = new THREE.Vector3();
	box.getSize(size);
	box.getCenter(center);

	if (size.x < 1e-3 || size.y < 1e-3 || inner.children.length === 0) {
		const texture = await loadSvgTexture(src, 512, { fullBleed: true });

		let sideColor = new THREE.Color(fallbackColor || "#222");
		const sampleCanvas = texture.image as HTMLCanvasElement | undefined;
		if (sampleCanvas) {
			const sctx = sampleCanvas.getContext("2d");
			if (sctx) {
				const px = sctx.getImageData(0, 0, 1, 1).data;
				if (px[3] > 0) {
					sideColor = new THREE.Color(`rgb(${px[0]},${px[1]},${px[2]})`);
				}
			}
		}

		const rasterDepth = targetSize * 0.08;
		const geo = new THREE.BoxGeometry(targetSize, targetSize, rasterDepth);
		const sideMat = new THREE.MeshBasicMaterial({
			color: sideColor,
			toneMapped: false,
		});
		const faceMat = new THREE.MeshBasicMaterial({
			map: texture,
			toneMapped: false,
		});

		const mesh = new THREE.Mesh(geo, [sideMat, sideMat, sideMat, sideMat, faceMat, faceMat]);
		const wrapper = new THREE.Group();
		wrapper.add(mesh);
		return wrapper;
	}

	inner.position.set(-center.x, -center.y, -center.z);

	const maxDim = Math.max(size.x, size.y, 0.001);
	const s = targetSize / maxDim;

	const scaler = new THREE.Group();
	scaler.add(inner);
	scaler.scale.set(s, -s, s);
	return scaler;
}

async function loadSvgTexture(
	src: string,
	size = 256,
	options: { fullBleed?: boolean; background?: string } = {},
): Promise<THREE.CanvasTexture> {
	const svgText = await (await fetch(src)).text();
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("LogoPhysics: no 2D context");

	if (options.background) {
		ctx.fillStyle = options.background;
		ctx.fillRect(0, 0, size, size);
	}

	const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const img = new Image();
	img.crossOrigin = "anonymous";
	try {
		await new Promise<void>((resolve, reject) => {
			img.onload = () => resolve();
			img.onerror = reject;
			img.src = url;
		});

		const fit = options.fullBleed ? 1.0 : 0.6;
		const scale = Math.min((size * fit) / img.naturalWidth, (size * fit) / img.naturalHeight);
		const w = img.naturalWidth * scale;
		const h = img.naturalHeight * scale;
		ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
	} finally {
		URL.revokeObjectURL(url);
	}

	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	texture.needsUpdate = true;
	return texture;
}

interface SceneHandle {
	dispose: () => void;
	resume: () => void;
	pause: () => void;
	setAlignment: (factor: number) => void;
	setLayoutOffsetX: (worldX: number) => void;
	/** Set the world-space target for the featured (spotlit) cube. Lets the
	 *  React side align the spotlight with the header zone at runtime. */
	setFeaturedTarget: (x: number, y: number, z: number) => void;
	setSelectedIndex: (index: number | null) => void;
	onSelectionChange: (cb: (index: number | null) => void) => void;
}

async function createScene(canvas: HTMLCanvasElement): Promise<SceneHandle> {
	const CANNON = await import("cannon-es");

	const renderer = new WebGPURenderer({
		canvas,
		antialias: true,
		alpha: true,
		powerPreference: "high-performance",
	});
	const initialW = canvas.clientWidth || 1;
	const initialH = canvas.clientHeight || 1;
	renderer.setSize(initialW, initialH, false);
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
	renderer.toneMapping = THREE.NoToneMapping;
	await renderer.init();

	RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());

	const scene = new THREE.Scene();
	scene.background = null;
	const camera = new THREE.PerspectiveCamera(55, initialW / initialH, 0.1, 500);
	camera.position.set(0, -1, 54);
	camera.lookAt(0, 0, 0);

	const envSize = 128;
	const envData = new Float32Array(envSize * envSize * 4);
	for (let y = 0; y < envSize; y++) {
		const t = y / (envSize - 1);
		const r = 0.02 + t * 0.18;
		const g = 0.01 + t * 0.1;
		const b = 0.06 + t * 0.35;
		for (let x = 0; x < envSize; x++) {
			const idx = (y * envSize + x) * 4;
			const xt = x / (envSize - 1);
			const highlight = Math.exp(-Math.pow((xt - 0.5) * 3, 2)) * 0.15;
			envData[idx] = r + highlight;
			envData[idx + 1] = g + highlight * 0.6;
			envData[idx + 2] = b + highlight;
			envData[idx + 3] = 1.0;
		}
	}
	const envTexture = new THREE.DataTexture(envData, envSize, envSize, THREE.RGBAFormat, THREE.FloatType);
	envTexture.mapping = THREE.EquirectangularReflectionMapping;
	envTexture.needsUpdate = true;
	scene.environment = envTexture;
	scene.environmentIntensity = 0.8;

	scene.add(new THREE.AmbientLight(0x0a0a1a, 0.1));

	const keyLight = new THREE.DirectionalLight(0xe0e0ff, 0.4);
	keyLight.position.set(2, 8, 5);
	scene.add(keyLight);

	const rectLights: THREE.RectAreaLight[] = [
		(() => {
			const l = new THREE.RectAreaLight(0x7c3aed, 4, 8, 8);
			l.position.set(-8, 2, 4);
			l.rotation.set(0, Math.PI / 3, 0);
			return l;
		})(),
		(() => {
			const l = new THREE.RectAreaLight(0x6366f1, 3, 8, 8);
			l.position.set(8, 3, 4);
			l.rotation.set(0, -Math.PI / 3, 0);
			return l;
		})(),
		(() => {
			const l = new THREE.RectAreaLight(0x8b5cf6, 5, 16, 10);
			l.position.set(0, 2, -6);
			return l;
		})(),
		(() => {
			const l = new THREE.RectAreaLight(0x4f46e5, 2, 12, 6);
			l.position.set(0, -6, 2);
			l.rotation.set(-Math.PI / 2, 0, 0);
			return l;
		})(),
	];
	for (const l of rectLights) scene.add(l);

	const [textures, extrudedGroups] = await Promise.all([
		Promise.all(LOGO_SRCS.map((src) => loadSvgTexture(src))),

		Promise.all(
			LOGO_SRCS.map((src, i) => loadExtrudedSvg(src, 1.9, 2.9, LOGO_COLORS[i % LOGO_COLORS.length])),
		),
	]);

	const boxMaterials: THREE.MeshPhysicalMaterial[] = LOGO_COLORS.map((hex) => {
		return new THREE.MeshPhysicalMaterial({
			color: "#000000",
			metalness: 0.95,
			roughness: 0.03,
			clearcoat: 1.0,
			clearcoatRoughness: 0.005,
			envMapIntensity: 4.5,
			reflectivity: 1.0,
			specularIntensity: 2.5,
			specularColor: new THREE.Color(hex).multiplyScalar(0.6),
		});
	});
	const boxGeometry = new RoundedBoxGeometry(2.0, 2.0, 2.0, 4, 0.25);

	const logoMaterials: THREE.MeshBasicMaterial[] = textures.map(
		(map) =>
			new THREE.MeshBasicMaterial({
				map,
				transparent: true,
				toneMapped: false,
				depthWrite: false,
			}),
	);

	const frontBackPlane = new THREE.PlaneGeometry(1.2, 1.2);
	const sidePlane = new THREE.PlaneGeometry(1.0, 1.0);

	const world = new CANNON.World({
		gravity: new CANNON.Vec3(0, -7.8, 0),
	});

	world.defaultContactMaterial.restitution = 0.35;
	world.defaultContactMaterial.friction = 0.25;

	const makeStaticBox = (x: number, y: number, z: number, hx: number, hy: number, hz: number) => {
		const body = new CANNON.Body({
			mass: 0,
			position: new CANNON.Vec3(x, y, z),
			shape: new CANNON.Box(new CANNON.Vec3(hx, hy, hz)),
		});
		world.addBody(body);
		return body;
	};

	const initialHalfW = TARGET_VISIBLE_WIDTH / 2;
	const initialHalfH = initialHalfW / ((canvas.clientWidth || 1) / (canvas.clientHeight || 1));
	const initialFloorY = -initialHalfH + 1;
	const floorBody = makeStaticBox(0, initialFloorY, 0, initialHalfW + 2, WALL_THICKNESS, 4);

	const leftWallBody = makeStaticBox(-(initialHalfW + WALL_THICKNESS), 15, 0, WALL_THICKNESS, 40, 2);
	const rightWallBody = makeStaticBox(initialHalfW + WALL_THICKNESS, 15, 0, WALL_THICKNESS, 40, 2);

	makeStaticBox(0, 15, -3, initialHalfW + 2, 40, WALL_THICKNESS);
	makeStaticBox(0, 15, 3, initialHalfW + 2, 40, WALL_THICKNESS);

	const syncBounds = () => {
		const targetHalfW = TARGET_VISIBLE_WIDTH / 2;
		const targetHalfH = targetHalfW / camera.aspect;
		camera.fov = 2 * Math.atan(targetHalfH / camera.position.z) * THREE.MathUtils.RAD2DEG;
		camera.updateProjectionMatrix();

		const visBottomY = -targetHalfH;
		floorBody.position.y = visBottomY + 1;

		leftWallBody.position.x = -(targetHalfW + WALL_THICKNESS);
		rightWallBody.position.x = targetHalfW + WALL_THICKNESS;

		const floorBox = floorBody.shapes[0] as InstanceType<typeof CANNON.Box>;
		floorBox.halfExtents.x = targetHalfW + 2;
		floorBody.updateBoundingRadius();
	};

	syncBounds();

	interface LogoInstance {
		body: InstanceType<typeof CANNON.Body>;
		mesh: THREE.Group;
		collider: InstanceType<typeof CANNON.Box>;
		cubeChildren: THREE.Object3D[];
		extruded: THREE.Group;
		engagement: number;
	}
	const instances: LogoInstance[] = [];
	const _tmpQuat = new THREE.Quaternion();

	const FREE_HALF = 1.0;
	// Half-extent at full alignment. Slot-to-slot spacing in TARGET_POSITIONS
	// is ~1 world unit (× outlineScale ≈ 1.0–2.0 depending on aspect), so a
	// half-extent of 0.6 makes the cube ~1.2 world units across — large
	// enough to read as a solid M letterform with a small visible gap.
	const LOCKED_HALF = 0.6;

	for (let i = 0; i < LOGO_COUNT; i++) {
		const pos = INITIAL_POSITIONS[i % INITIAL_POSITIONS.length];
		const rot = INITIAL_ROTATIONS[i % INITIAL_ROTATIONS.length];
		_tmpQuat.setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));

		const collider = new CANNON.Box(new CANNON.Vec3(FREE_HALF, FREE_HALF, FREE_HALF));
		const body = new CANNON.Body({
			mass: 0.4,
			position: new CANNON.Vec3(pos[0], pos[1], pos[2]),
			quaternion: new CANNON.Quaternion(_tmpQuat.x, _tmpQuat.y, _tmpQuat.z, _tmpQuat.w),
			shape: collider,
			linearDamping: 0.15,
			angularDamping: 0.2,
		});
		body.material = new CANNON.Material({ restitution: 0.4, friction: 0.2 });
		world.addBody(body);

		const group = new THREE.Group();
		const cubeMesh = new THREE.Mesh(boxGeometry, boxMaterials[i % boxMaterials.length]);
		group.add(cubeMesh);

		const logoMat = logoMaterials[i % logoMaterials.length];
		const decals: THREE.Mesh[] = [];

		{
			const m = new THREE.Mesh(frontBackPlane, logoMat);
			m.position.set(0, 0, 1.01);
			group.add(m);
			decals.push(m);
		}
		{
			const m = new THREE.Mesh(frontBackPlane, logoMat);
			m.position.set(0, 0, -1.01);
			m.rotation.set(0, Math.PI, 0);
			group.add(m);
			decals.push(m);
		}
		{
			const m = new THREE.Mesh(sidePlane, logoMat);
			m.position.set(1.01, 0, 0);
			m.rotation.set(0, Math.PI / 2, 0);
			group.add(m);
			decals.push(m);
		}
		{
			const m = new THREE.Mesh(sidePlane, logoMat);
			m.position.set(-1.01, 0, 0);
			m.rotation.set(0, -Math.PI / 2, 0);
			group.add(m);
			decals.push(m);
		}
		{
			const m = new THREE.Mesh(sidePlane, logoMat);
			m.position.set(0, 1.01, 0);
			m.rotation.set(-Math.PI / 2, 0, 0);
			group.add(m);
			decals.push(m);
		}
		{
			const m = new THREE.Mesh(sidePlane, logoMat);
			m.position.set(0, -1.01, 0);
			m.rotation.set(Math.PI / 2, 0, 0);
			group.add(m);
			decals.push(m);
		}

		const extruded = extrudedGroups[i % extrudedGroups.length].clone();
		extruded.visible = false;
		group.add(extruded);

		group.position.set(pos[0], pos[1], pos[2]);
		group.quaternion.copy(_tmpQuat);

		group.userData.logoIndex = i;
		group.traverse((child) => {
			child.userData.logoIndex = i;
		});
		scene.add(group);
		instances.push({
			body,
			mesh: group,
			collider,
			cubeChildren: [cubeMesh, ...decals],
			extruded,
			engagement: 0,
		});
	}

	const raycaster = new THREE.Raycaster();
	const ndc = new THREE.Vector2(999, 999);
	const mouseWorld = new THREE.Vector3();
	const prevMouseWorld = new THREE.Vector3();
	const mouseVelocity = new THREE.Vector2();
	const intersectPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
	let mouseActive = false;
	let hasMovedOnce = false;

	const onPointerMove = (e: PointerEvent) => {
		const rect = canvas.getBoundingClientRect();
		ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
		ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
		mouseActive = true;
	};
	const onPointerLeave = () => {
		mouseActive = false;
		hasMovedOnce = false;
	};
	canvas.addEventListener("pointermove", onPointerMove);
	canvas.addEventListener("pointerleave", onPointerLeave);

	const _pickRay = new THREE.Raycaster();
	let downX = 0,
		downY = 0,
		downT = 0;
	const onPointerDown = (e: PointerEvent) => {
		downX = e.clientX;
		downY = e.clientY;
		downT = performance.now();
	};
	const onPointerUp = (e: PointerEvent) => {
		const dt = performance.now() - downT;
		const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
		if (dt > 350 || moved > 6) return;

		if (alignment < 0.3) {
			if (selectedIndex !== null) applySelection(null);
			return;
		}

		const rect = canvas.getBoundingClientRect();
		const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
		const ny = -((e.clientY - rect.top) / rect.height) * 2 + 1;
		_pickRay.setFromCamera(new THREE.Vector2(nx, ny), camera);
		const hits = _pickRay.intersectObjects(
			instances.map((it) => it.mesh),
			true,
		);
		if (hits.length === 0) {
			applySelection(null);
			return;
		}

		let obj: THREE.Object3D | null = hits[0].object;
		while (obj && obj.userData.logoIndex === undefined) obj = obj.parent;
		if (!obj) return;
		const idx = obj.userData.logoIndex as number;
		applySelection(idx === selectedIndex ? null : idx);
	};
	canvas.addEventListener("pointerdown", onPointerDown);
	canvas.addEventListener("pointerup", onPointerUp);

	const ro = new ResizeObserver(() => {
		const w = canvas.clientWidth;
		const h = canvas.clientHeight;
		if (w === 0 || h === 0) return;
		camera.aspect = w / h;
		renderer.setSize(w, h, false);
		syncBounds();
	});
	ro.observe(canvas);

	const timer = new THREE.Timer();
	timer.connect(document);
	let physicsAccumulator = 0;
	// Wall-clock seconds elapsed since the scene started running. Drives the
	// idle float applied to the formed M letter while the section is held
	// at full alignment.
	let elapsedSec = 0;

	let alignmentTarget = 0;
	let alignment = 0;
	let prevAlignment = 0;
	// The SDK scroll trigger already smooths progress via `scrub: 0.3`, so
	// keep this internal smoothing tight — just enough to dampen sub-frame
	// jitter without compounding the SDK's smoothing into laggy motion.
	const ALIGNMENT_SMOOTH_TAU = 0.08;

	let layoutOffsetXTarget = 0;

	// Mutable featured-cube target — overridable from React via setFeaturedTarget
	// so the spotlight aligns with the header zone at any viewport size.
	// Defaults are a sensible right-of-center fallback if no override is set.
	let featuredTargetX = 4.5;
	let featuredTargetY = -2.2;
	let featuredTargetZ = 2;

	let selectedIndex: number | null = null;
	let selectionEngaged = 0;
	const FEATURED_HALF_EXTENT = 1.25;
	const FEATURED_SPIN_RAD_S = 0.9;
	let selectionListeners: Array<(idx: number | null) => void> = [];

	const returningIndices = new Set<number>();

	const applySelection = (next: number | null) => {
		if (next === selectedIndex) return;
		if (selectedIndex !== null && instances[selectedIndex]) {
			returningIndices.add(selectedIndex);
		}
		if (next !== null && instances[next]) {
			instances[next].body.collisionResponse = false;
			returningIndices.delete(next);
		}
		selectedIndex = next;
		selectionListeners.forEach((cb) => cb(next));
	};

	const targetSlots: Array<readonly [number, number, number]> = TARGET_POSITIONS.slice(0, LOGO_COUNT);

	const _targetVec = new CANNON.Vec3();
	const _identityQuat = new CANNON.Quaternion(0, 0, 0, 1);
	const _errQuat = new CANNON.Quaternion();
	const _invQuat = new CANNON.Quaternion();

	const updateMouseState = () => {
		if (!mouseActive) return;
		raycaster.setFromCamera(ndc, camera);
		raycaster.ray.intersectPlane(intersectPlane, mouseWorld);
		if (hasMovedOnce) {
			mouseVelocity.set(mouseWorld.x - prevMouseWorld.x, mouseWorld.y - prevMouseWorld.y);
		} else {
			mouseVelocity.set(0, 0);
			hasMovedOnce = true;
		}
		prevMouseWorld.copy(mouseWorld);
	};

	const _impulseVec = new CANNON.Vec3();

	const applyMouseForces = () => {
		if (!mouseActive) return;

		// Mouse always has *some* effect, even at full alignment, so cubes
		// stay reactive in the M formation. Strength tapers from 1.0 (free)
		// down to 0.5 (locked) — enough to displace and spin a cube briefly
		// before the magnet pulls it back.
		const mouseScale = Math.max(0.5, 1 - alignment * 0.5);
		const mouseSpeed = mouseVelocity.length() * 60;

		for (const { body } of instances) {
			const p = body.position;
			const dx = p.x - mouseWorld.x;
			const dy = p.y - mouseWorld.y;
			const dist = Math.sqrt(dx * dx + dy * dy);
			if (dist >= MOUSE_RADIUS || dist <= 0.01) continue;

			const falloff = 1 - dist / MOUSE_RADIUS;
			const proximity = falloff * falloff;
			const strength = (MOUSE_BASE_STRENGTH + mouseSpeed * MOUSE_VELOCITY_MULTIPLIER) * mouseScale;
			const impulse = Math.min(strength * proximity, MOUSE_MAX_IMPULSE * mouseScale);

			const nx = dx / dist;
			const ny = dy / dist;
			let pushX = nx;
			let pushY = ny;
			if (mouseSpeed > 2) {
				const mvLen = mouseVelocity.length();
				if (mvLen > 0.001) {
					const blend = Math.min(mouseSpeed / 20, 0.6);
					pushX = nx * (1 - blend) + (mouseVelocity.x / mvLen) * blend;
					pushY = ny * (1 - blend) + (mouseVelocity.y / mvLen) * blend;
					const pLen = Math.sqrt(pushX * pushX + pushY * pushY);
					if (pLen > 0.001) {
						pushX /= pLen;
						pushY /= pLen;
					}
				}
			}

			if (body.sleepState === CANNON.Body.SLEEPING) {
				body.wakeUp();
			}
			_impulseVec.set(pushX * impulse, pushY * impulse, 0);
			body.applyImpulse(_impulseVec);

			if (mouseSpeed > 0.5 && alignment > 0.05) {
				const swipeDir = Math.sign(mouseVelocity.x) || 1;
				const spinKick = swipeDir * Math.min(mouseSpeed * 0.45, 12) * proximity * mouseScale;
				body.angularVelocity.y += spinKick;
			}

			if (mouseSpeed > 1) {
				const torqueZ = (pushX * ny - pushY * nx) * impulse * MOUSE_TORQUE_SCALE;
				body.angularVelocity.z += torqueZ / body.mass;
			}
		}
	};

	const applyMagnetForces = (dt: number) => {
		if (alignment <= 0.001 && selectedIndex === null) return;

		// Position spring — pulls cubes to slot positions. Stays strong at
		// full alignment so cubes always recover to the M formation.
		const k = 60 * alignment;
		const c = 14 * alignment;

		// Rotation spring — peaks during the lock-in transition, then tapers
		// past alignment 0.85 so cubes can spin freely from mouse interaction
		// once the M is formed (their slot keeps them in place; their rotation
		// is free). Without this taper, kr=35 snaps cubes to identity rotation
		// almost instantly and makes the formation feel frozen.
		const ROT_PEAK_AT = 0.85;
		const ROT_FLOOR = 0.05;
		const rotLock =
			alignment <= ROT_PEAK_AT
				? alignment
				: ROT_PEAK_AT - (alignment - ROT_PEAK_AT) * ((ROT_PEAK_AT - ROT_FLOOR) / (1 - ROT_PEAK_AT));
		const kr = 35 * rotLock;
		const cr = 9 * rotLock;

		const targetHalfH = TARGET_VISIBLE_WIDTH / 2 / camera.aspect;
		// Clamp lifted to 3.5 (was 2.0) so portrait viewports — where the
		// formula naturally yields much larger values — can grow the M well
		// past the desktop landscape size. Desktop landscape still resolves
		// to ~1.46 from the formula, so the clamp is inert there.
		const outlineScale = Math.min(3.5, (targetHalfH * 0.65) / 3.5);

		const magnetPhasing = alignment > 0.05;

		// Idle float — gentle drift applied to the whole formation once the M
		// is fully formed. Two off-frequency sine waves on X and Y make the
		// letter look alive without ever leaving its slot. Strength fades in
		// past alignment 0.85 so it doesn't muddle the lock-in animation.
		const floatStrength = Math.max(0, (alignment - 0.85) / 0.15);
		const floatX = Math.sin(elapsedSec * 0.4) * 0.45 * floatStrength;
		const floatY = Math.cos(elapsedSec * 0.55) * 0.3 * floatStrength;

		for (let i = 0; i < instances.length; i++) {
			const { body } = instances[i];
			const slot = targetSlots[i];
			const isFeatured = i === selectedIndex;

			if (!isFeatured && !returningIndices.has(i)) {
				body.collisionResponse = !magnetPhasing;
			}

			let tx = slot[0] * outlineScale + layoutOffsetXTarget * alignment + floatX;
			let ty = slot[1] * outlineScale + floatY;
			let tz = slot[2];
			if (isFeatured) {
				// Use the (potentially React-overridden) featured target so the
				// spotlit cube aligns with the header zone at any viewport size.
				tx = featuredTargetX;
				ty = featuredTargetY;
				tz = featuredTargetZ;
			}
			_targetVec.set(tx, ty, tz);

			if (body.sleepState === CANNON.Body.SLEEPING) body.wakeUp();

			const kk = isFeatured ? 38 : k;
			const cc = isFeatured ? 11 : c;

			const ax = kk * (_targetVec.x - body.position.x) - cc * body.velocity.x;
			const ay = kk * (_targetVec.y - body.position.y) - cc * body.velocity.y;
			const az = kk * (_targetVec.z - body.position.z) - cc * body.velocity.z;
			body.velocity.x += ax * dt;
			body.velocity.y += ay * dt;
			body.velocity.z += az * dt;

			if (isFeatured) {
				body.angularVelocity.x *= Math.max(0, 1 - 8 * dt);
				body.angularVelocity.z *= Math.max(0, 1 - 8 * dt);
				body.angularVelocity.y += (FEATURED_SPIN_RAD_S - body.angularVelocity.y) * Math.min(1, 6 * dt);
				continue;
			}

			if (alignment <= 0.001) continue;

			_invQuat.copy(body.quaternion);
			_invQuat.conjugate(_invQuat);
			_errQuat.copy(_identityQuat);
			_errQuat.mult(_invQuat, _errQuat);

			let w = _errQuat.w;
			if (w < 0) {
				_errQuat.x = -_errQuat.x;
				_errQuat.y = -_errQuat.y;
				_errQuat.z = -_errQuat.z;
				w = -w;
			}
			const sinHalf = Math.sqrt(Math.max(0, 1 - w * w));
			const angle = 2 * Math.atan2(sinHalf, w);
			let axX = 0,
				axY = 0,
				axZ = 0;
			if (sinHalf > 1e-4) {
				axX = _errQuat.x / sinHalf;
				axY = _errQuat.y / sinHalf;
				axZ = _errQuat.z / sinHalf;
			}
			const torqueX = kr * angle * axX - cr * body.angularVelocity.x;
			const torqueY = kr * angle * axY - cr * body.angularVelocity.y;
			const torqueZ = kr * angle * axZ - cr * body.angularVelocity.z;
			body.angularVelocity.x += torqueX * dt;
			body.angularVelocity.y += torqueY * dt;
			body.angularVelocity.z += torqueZ * dt;
		}
	};

	const animate = () => {
		timer.update();
		const dt = Math.min(timer.getDelta(), 0.5);
		elapsedSec += dt;

		const aBlend = 1 - Math.exp(-dt / ALIGNMENT_SMOOTH_TAU);
		alignment += (alignmentTarget - alignment) * aBlend;

		const alignmentDelta = alignment - prevAlignment;
		if (alignmentDelta < -0.002 && alignment < 0.85 && prevAlignment > 0.05) {
			const kick = Math.min(-alignmentDelta * 14, 0.6);
			for (const inst of instances) {
				const p = inst.body.position;
				const dx = p.x;
				const dy = p.y;
				const d = Math.sqrt(dx * dx + dy * dy) || 1;

				const nx = dx / d;
				const ny = dy / d + 0.4;
				inst.body.velocity.x += nx * kick * (0.6 + Math.random() * 0.4);
				inst.body.velocity.y += ny * kick * (0.6 + Math.random() * 0.4);
				inst.body.angularVelocity.x += (Math.random() - 0.5) * kick * 4;
				inst.body.angularVelocity.z += (Math.random() - 0.5) * kick * 4;
				if (inst.body.sleepState === CANNON.Body.SLEEPING) inst.body.wakeUp();
			}
		}
		prevAlignment = alignment;

		if (selectedIndex !== null && alignment < 0.15) {
			applySelection(null);
		}

		world.gravity.y = -7.8 * (1 - alignment);

		updateMouseState();
		applyMouseForces();
		applyMagnetForces(dt);

		physicsAccumulator += dt;
		let substeps = 0;
		while (physicsAccumulator >= PHYSICS_FIXED_DT && substeps < PHYSICS_MAX_SUBSTEPS) {
			world.step(PHYSICS_FIXED_DT);
			physicsAccumulator -= PHYSICS_FIXED_DT;
			substeps++;
		}
		if (substeps >= PHYSICS_MAX_SUBSTEPS) physicsAccumulator = 0;

		const selBlend = 1 - Math.exp(-dt / 0.32);
		selectionEngaged += ((selectedIndex !== null ? 1 : 0) - selectionEngaged) * selBlend;

		for (let i = 0; i < instances.length; i++) {
			const inst = instances[i];
			const target = i === selectedIndex ? 1 : 0;
			inst.engagement += (target - inst.engagement) * selBlend;
		}

		if (returningIndices.size > 0) {
			const targetHalfH = TARGET_VISIBLE_WIDTH / 2 / camera.aspect;
			// Clamp lifted to 3.7 (was 2.2) — must scale alongside the
			// applyMagnetForces clamp so returning cubes use the same slot
			// positions when re-engaging the formation on portrait viewports.
			const outlineScale = Math.min(3.7, (targetHalfH * 0.7) / 3);
			for (const idx of returningIndices) {
				const inst = instances[idx];
				if (!inst) {
					returningIndices.delete(idx);
					continue;
				}
				const slot = targetSlots[idx];
				const tx = slot[0] * outlineScale + layoutOffsetXTarget * alignment;
				const ty = slot[1] * outlineScale;
				const tz = slot[2];
				const d2 =
					(inst.body.position.x - tx) * (inst.body.position.x - tx) +
					(inst.body.position.y - ty) * (inst.body.position.y - ty) +
					(inst.body.position.z - tz) * (inst.body.position.z - tz);

				if (d2 < 0.16) {
					inst.body.collisionResponse = true;
					returningIndices.delete(idx);
				}
			}
		}

		// Per-frame slot scaling — derived from the same formula as the
		// magnet force loop so the cube size stays proportional to the
		// slot spacing across viewports. Reference 1.5 is the typical
		// desktop-landscape value; portrait viewports clamp at the higher
		// outlineScale ceiling above, so cubes grow accordingly.
		const _frameTargetHalfH = TARGET_VISIBLE_WIDTH / 2 / camera.aspect;
		const _frameOutlineScale = Math.min(3.5, (_frameTargetHalfH * 0.65) / 3.5);
		const _slotSizeRatio = _frameOutlineScale / 1.5;
		const lockedHalfNow = LOCKED_HALF * _slotSizeRatio;
		const featuredHalfNow = FEATURED_HALF_EXTENT * _slotSizeRatio;

		for (let i = 0; i < instances.length; i++) {
			const inst = instances[i];
			const { body, mesh, collider, cubeChildren, extruded, engagement } = inst;
			mesh.position.set(body.position.x, body.position.y, body.position.z);
			mesh.quaternion.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);

			let halfExtent = FREE_HALF + (lockedHalfNow - FREE_HALF) * alignment;
			if (engagement > 0.001) {
				halfExtent = halfExtent + (featuredHalfNow - halfExtent) * engagement;
			}
			mesh.scale.setScalar(halfExtent / FREE_HALF);
			collider.halfExtents.set(halfExtent, halfExtent, halfExtent);
			collider.updateConvexPolyhedronRepresentation();
			body.updateBoundingRadius();

			const showExtruded = engagement > 0.5;
			if (extruded.visible !== showExtruded) {
				extruded.visible = showExtruded;
				for (const c of cubeChildren) c.visible = !showExtruded;
			}
		}
		renderer.render(scene, camera);
	};

	let running = false;
	const resume = () => {
		if (running) return;
		running = true;
		renderer.setAnimationLoop(animate);
	};
	const pause = () => {
		if (!running) return;
		running = false;
		renderer.setAnimationLoop(null);
	};

	const dispose = () => {
		pause();
		ro.disconnect();
		canvas.removeEventListener("pointermove", onPointerMove);
		canvas.removeEventListener("pointerleave", onPointerLeave);
		canvas.removeEventListener("pointerdown", onPointerDown);
		canvas.removeEventListener("pointerup", onPointerUp);
		selectionListeners = [];
		timer.dispose();

		for (const l of rectLights) scene.remove(l);
		scene.remove(keyLight);
		for (const { mesh, extruded } of instances) {
			scene.remove(mesh);
			extruded.traverse((obj) => {
				if ((obj as THREE.Mesh).isMesh) {
					const m = obj as THREE.Mesh;
					m.geometry.dispose();
				}
			});
		}

		for (const g of extrudedGroups) {
			g.traverse((obj) => {
				if ((obj as THREE.Mesh).isMesh) {
					const m = obj as THREE.Mesh;
					m.geometry.dispose();
					const mat = m.material as THREE.Material | THREE.Material[];
					if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose());
					else mat.dispose();
				}
			});
		}

		boxGeometry.dispose();
		for (const m of boxMaterials) m.dispose();
		frontBackPlane.dispose();
		sidePlane.dispose();
		for (const m of logoMaterials) m.dispose();
		for (const t of textures) t.dispose();
		scene.environment = null;
		envTexture.dispose();

		while (world.bodies.length > 0) {
			world.removeBody(world.bodies[0]);
		}

		renderer.dispose();
	};

	return {
		dispose,
		resume,
		pause,
		setAlignment: (f: number) => {
			alignmentTarget = Math.max(0, Math.min(1, f));
		},
		setLayoutOffsetX: (x: number) => {
			layoutOffsetXTarget = x;
		},
		setFeaturedTarget: (x: number, y: number, z: number) => {
			featuredTargetX = x;
			featuredTargetY = y;
			featuredTargetZ = z;
		},
		setSelectedIndex: (idx: number | null) => {
			if (idx !== null && (idx < 0 || idx >= instances.length)) return;
			applySelection(idx);
		},
		onSelectionChange: (cb) => {
			selectionListeners.push(cb);
		},
	};
}

// ──────────────────────────────────────────────────────────────────────────────
// React island — Motion SDK pin/scrub + WebGPU lifecycle + Astro swap cleanup.
// ──────────────────────────────────────────────────────────────────────────────

const MOTION_NAME = "logo-physics";

/**
 * How far the section pins for. `+=200%` means: while pinned, the user has
 * to scroll two viewport heights to take the timeline from 0 → 1. The
 * extra budget creates room for a hold at the start (cubes drop and settle
 * before the M starts forming) and another hold at the end (the formed M
 * floats subtly before unpinning).
 */
const PIN_END = "+=200%";

/**
 * Hold-animate-hold remapping curve for raw scroll progress (0 → 1).
 *   0       → HOLD_START : alignment = 0     (cubes drop / bounce / settle)
 *   HOLD_START → HOLD_END : alignment = 0 → 1 (M forms + slides into place)
 *   HOLD_END → 1          : alignment = 1     (M holds with idle float)
 * The middle phase uses smoothstep so the lock-in eases in and out.
 */
const HOLD_START = 0.2;
const HOLD_END = 0.8;
function remapAlignment(p: number): number {
	if (p <= HOLD_START) return 0;
	if (p >= HOLD_END) return 1;
	const t = (p - HOLD_START) / (HOLD_END - HOLD_START);
	return t * t * (3 - 2 * t);
}

/** DOM ids for the layout zone markers inside the container. */
const CANVAS_ZONE_ID = "lp-canvas-zone";
const HEADER_ZONE_ID = "lp-header-zone";

export default function LogoPhysics() {
	const sectionRef = useRef<HTMLElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const scrubLayerRef = useRef<HTMLDivElement>(null);
	const headerRef = useRef<HTMLDivElement>(null);
	const progressBarRef = useRef<PinProgressBarHandle>(null);

	// ── Pin progress bar skip handlers ──────────────────────────────────────
	// Use the SDK's pin spacer (parent of pinned element) for reliable position
	// since the pinned element itself is position:fixed during a pin.
	const handleSkipToStart = useCallback(() => {
		const section = sectionRef.current;
		const spacer = section?.parentElement?.hasAttribute("data-scrolltrigger-spacer")
			? section.parentElement
			: section;
		if (!spacer) return;
		const top = spacer.getBoundingClientRect().top + window.scrollY;
		window.scrollTo({ top, behavior: "smooth" });
	}, []);

	const handleSkipToEnd = useCallback(() => {
		const section = sectionRef.current;
		const spacer = section?.parentElement?.hasAttribute("data-scrolltrigger-spacer")
			? section.parentElement
			: section;
		if (!spacer) return;
		const bottom = spacer.getBoundingClientRect().bottom + window.scrollY + 10;
		window.scrollTo({ top: bottom, behavior: "smooth" });
	}, []);

	useEffect(() => {
		const canvas = canvasRef.current;
		const section = sectionRef.current;
		if (!canvas || !section) return;

		let cancelled = false;
		let handle: SceneHandle | null = null;
		let io: IntersectionObserver | null = null;
		const onAstroSwap = () => handle?.dispose();

		const headerEl = headerRef.current;
		const scrubLayerEl = scrubLayerRef.current;
		const canvasZone = section.querySelector<HTMLElement>(`#${CANVAS_ZONE_ID}`);
		const headerZone = section.querySelector<HTMLElement>(`#${HEADER_ZONE_ID}`);

		// ── Layout target measurement ────────────────────────────────────────
		// Read at runtime so the layout respects the design-system container's
		// max-width and gutters at every viewport size. Updated on resize.
		//
		// We translate (not scale) — the canvas stays full-bleed for crisp
		// WebGPU output, and the formation is shifted in WORLD coordinates.
		// The header is shifted in PIXEL coordinates via translateX.
		// The featured (spotlit) cube target is computed in WORLD coordinates
		// to align horizontally with the header zone center, so a clicked
		// logo sits directly under the lifted text — not off to the side.
		let formationOffsetWorldX = 0;
		let headerOffsetPx = 0;
		let featuredWorldX = 4.5;
		// Featured cube sits well below center so there's clear breathing
		// room between the lifted header text and the top of the cube.
		// (Cube top is at Y + FEATURED_HALF_EXTENT ≈ Y + 1.25, so this
		// places the cube top around 58 % of viewport height on a 16:9
		// screen — comfortably below the text block.)
		const featuredWorldY = -2.5;
		const featuredWorldZ = 2;

		const measureLayout = () => {
			if (canvasZone) {
				const rect = canvasZone.getBoundingClientRect();
				const centerX = rect.left + rect.width / 2;
				// NDC-X (-1 = viewport left, +1 = viewport right)
				const ndcX = (centerX / window.innerWidth) * 2 - 1;
				// World-X — the camera always shows TARGET_VISIBLE_WIDTH
				// horizontally, so half-width × NDC-X gives world units.
				formationOffsetWorldX = ndcX * (TARGET_VISIBLE_WIDTH / 2);
			}
			if (headerZone) {
				const rect = headerZone.getBoundingClientRect();
				const zoneCenterX = rect.left + rect.width / 2;
				const viewportCenterX = window.innerWidth / 2;
				headerOffsetPx = zoneCenterX - viewportCenterX;

				// Featured cube X = header zone center, in world coordinates.
				const ndcX = (zoneCenterX / window.innerWidth) * 2 - 1;
				featuredWorldX = ndcX * (TARGET_VISIBLE_WIDTH / 2);
				handle?.setFeaturedTarget(featuredWorldX, featuredWorldY, featuredWorldZ);
			}
		};
		measureLayout();
		const ro = new ResizeObserver(measureLayout);
		ro.observe(section);

		// ── Motion SDK timeline ──────────────────────────────────────────────
		// One entry on the section pins it AND drives every per-frame update:
		//   • handle.setAlignment(progress) — formation scrub
		//   • handle.setLayoutOffsetX(...)  — shift formation into left zone
		//   • header --content-x / --content-opacity CSS vars
		//   • PinProgressBar fill + show/hide
		//
		// `pin: true` resolves to the entry's target (the section).
		// `scrub: 0.3` smooths the scroll-driven progress.
		const entries: AnimationEntry[] = [
			{
				target: section,
				from: { opacity: 1 },
				to: { opacity: 1 },
				duration: 1,
				position: 0,
				onUpdate: (p: number) => {
					const progress = Math.max(0, Math.min(1, p));

					// Remap raw scroll progress to alignment using the
					// hold-animate-hold curve. Drives both the formation
					// (cubes) and the header text translation, so the text
					// also stays put during the opening hold and only slides
					// when the cubes start forming.
					const a = remapAlignment(progress);

					handle?.setAlignment(a);
					handle?.setLayoutOffsetX(formationOffsetWorldX * a);

					if (scrubLayerEl) {
						scrubLayerEl.style.setProperty("--content-x", `${headerOffsetPx * a}px`);
						scrubLayerEl.style.setProperty("--content-opacity", String(1 - a * 0.1));
					}

					// Progress bar tracks the RAW scroll progress so the
					// indicator reflects the user's full traversal of the
					// pinned section (including both holds).
					const bar = progressBarRef.current;
					if (bar) {
						bar.setProgress(progress);
						if (progress > 0.02 && progress < 0.98) bar.show();
						else bar.hide();
					}
				},
			},
		];

		Motion(MOTION_NAME, entries).onScroll({
			target: section,
			pin: true,
			scrub: 0.3,
			start: "top top",
			end: PIN_END,
		});

		// ── WebGPU scene lifecycle ───────────────────────────────────────────
		createScene(canvas)
			.then((result) => {
				if (cancelled) {
					result.dispose();
					return;
				}
				handle = result;

				// Initial layout was measured before the scene resolved, so
				// push the featured target now that the scene exists.
				handle.setFeaturedTarget(featuredWorldX, featuredWorldY, featuredWorldZ);

				handle.onSelectionChange((idx) => {
					if (!headerEl) return;
					const selected = idx !== null;
					headerEl.classList.toggle(styles.headerSpotlight, selected);

					// Header lifts up to make room for the featured cube. Lives
					// on a separate transform layer (.header) from the scroll-X
					// translation (.scrubLayer) so its CSS transition can animate
					// independently without lagging the scrub.
					const liftPx = -window.innerHeight * 0.12;
					headerEl.style.setProperty("--content-y", selected ? `${liftPx}px` : "0px");
				});

				io = new IntersectionObserver(
					([entry]) => {
						if (entry.isIntersecting) handle?.resume();
						else handle?.pause();
					},
					{ rootMargin: "600px" },
				);
				io.observe(section);

				// Astro view transitions swap the DOM — tear down eagerly.
				document.addEventListener("astro:before-swap", onAstroSwap, { once: true });
			})
			.catch((err) => {
				// eslint-disable-next-line no-console
				console.error("LogoPhysics: scene setup failed", err);
			});

		return () => {
			cancelled = true;
			ro.disconnect();
			io?.disconnect();
			document.removeEventListener("astro:before-swap", onAstroSwap);
			Motion(MOTION_NAME).kill();
			Motion.cleanup();
			handle?.dispose();
			handle = null;
		};
	}, []);

	return (
		<>
			<PinProgressBar
				ref={progressBarRef}
				id="logo-physics-pin-progress"
				label="Stack alignment"
				startLabel="Start"
				endLabel="Skip"
				onSkipToStart={handleSkipToStart}
				onSkipToEnd={handleSkipToEnd}
			/>

			<section ref={sectionRef} className={`section ${styles.section}`}>
				{/* Layout zones — invisible anchors inside the design-system
				    container. Their bounding rects are read at runtime to
				    drive the formation's world offset and the header's
				    translateX, so placement respects max-width and gutters
				    at every viewport size. */}
				<div className={`container ${styles.zones}`} aria-hidden="true">
					<div className={styles.zoneCol}>
						<div id={CANVAS_ZONE_ID} className={styles.canvasZone} />
					</div>
					<div className={styles.zoneCol}>
						<div id={HEADER_ZONE_ID} className={styles.headerZone} />
					</div>
				</div>

				{/* Canvas — always full-bleed for crisp WebGPU output. */}
				<div className={styles.canvasWrap}>
					<canvas ref={canvasRef} style={{ background: "transparent" }} />
				</div>

				{/* Top gradient fade — masks cubes flying past the section's
				    upper edge into the background colour. */}
				<div className={styles.canvasFadeTop} aria-hidden="true" />

				{/* Header overlay — two transform layers stacked:
				    .scrubLayer drives translateX (no CSS transition,
				    written every frame from the scrub timeline) and
				    .header drives translateY for the spotlight lift
				    (smoothly animated via CSS transition). Splitting
				    them keeps each axis from lagging the other. */}
				<div className={styles.contentOverlay}>
					<div ref={scrubLayerRef} className={styles.scrubLayer}>
						{/* IMPORTANT: keep `${styles.header}` on this element —
						    its CSS-module rule owns the spotlight transform
						    (`translateY(var(--content-y))`) + transition.
						    Without it, the selection callback writes
						    `--content-y` to a no-op. */}
						<div ref={headerRef} className={`section-header centered ${styles.header}`}>
							<span className="eyebrow mb-xs">Your stack, covered</span>
							<h2 className="section-title">
								Plays nice with
								<br />
								<span className="light-italic">everything</span>
							</h2>
							<p className="subtitle">
								WordPress, React, Astro, Webflow, Shopify, vanilla HTML — Motion.page drops into your existing
								stack. No rewrites, no adapter layers.
							</p>
						</div>
					</div>
				</div>

				<div className={styles.canvasFade} aria-hidden="true" />
			</section>
		</>
	);
}
