/**
 * LetterBalloonPhysics
 * --------------------
 * Multi-balloon adaptation of the davidtidman.com balloon-on-a-string sim
 * that ships in `threejs-balloon/src/BalloonPhysics.js`. We host N balloons
 * (one per Motion-letter glyph) inside a single Ammo
 * `btSoftRigidDynamicsWorld` so the cost of stepping and dispatch is paid
 * once per frame, regardless of how many letters are on screen.
 *
 * Key adaptation vs the reference sim
 * -----------------------------------
 * The reference balloon sim simulates the BALLOON itself as a soft body so
 * its stylised low-poly mesh can deform when poked. We can't do that for
 * Motion's letters: the GLB letter geometries (M, o, t, …) ship with tens
 * of thousands of vertices each, which both (a) blows past Ammo's default
 * 64 MB WASM heap and (b) doesn't deform into anything that still reads as
 * a letter — soft-body inflation turns "M" into an unreadable blob.
 *
 * So here, each LETTER is a RIGID body (sphere shape sized to the glyph's
 * bounding box) and the ROPE is still a soft body. The visual "balloon
 * effect" comes from:
 *
 *   1. a 50-segment soft rope hanging from a kinematic ground anchor up
 *      to the letter — same topology as the reference sim. Ropes still
 *      carry the bulk of the visible motion: they swing, slack and snap
 *      taut as the letter bobs on the end.
 *
 *   2. positive +Y world gravity, so the letter rigid body floats UPWARD
 *      from the (lower) anchor and tugs its string taut. This is what
 *      makes the glyphs read as helium balloons rather than pendulums.
 *
 *   3. the kinematic ground anchor — exposed via `setBaseAnchor(id, vec3)`
 *      — so the host scene can drive the lineup → ring choreography by
 *      moving the anchors per scroll progress; the letters then drift
 *      along on their strings with the right amount of physics-induced
 *      lag and wobble.
 *
 *   4. a click-to-poke impulse: we raycast against the letter rigid
 *      bodies, and on click apply an impulse along the camera ray so the
 *      letter swings on its rope.
 *
 * Public API:
 *   const physics = new LetterBalloonPhysics(Ammo);
 *   physics.setCamera(camera);
 *   physics.addBalloon({ id, geometry, material, basePosition, balloonStartPosition });
 *   scene.add(...physics.getMeshes());      // letter meshes + rope meshes
 *   // each frame:
 *   physics.update(dt, hoverWorldVec3 | null);
 *   physics.setBaseAnchor("M", newWorldVec3);  // drive scroll choreography
 *   // on click:
 *   physics.pokeAt(worldHitPoint, cameraDirection);
 */

import * as THREE from "three";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AmmoNS = any;
type AmmoBody = any;

/** Tiny stable hash → [0, 1). Used to give each balloon a different but
 *  deterministic sway phase offset based on its string id. */
function hashString(s: string): number {
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return ((h >>> 0) % 10000) / 10000;
}

export interface BalloonOptions {
	/** Stable letter id, used to look up the kinematic ground anchor later. */
	id: string;
	/** Visual mesh geometry — drawn straight, NOT used for soft-body sim. */
	geometry: THREE.BufferGeometry;
	/** Material applied to the letter mesh. */
	material: THREE.Material;
	/** World position of the rope's BOTTOM end (the kinematic ground anchor). */
	basePosition: THREE.Vector3;
	/** World position the letter is placed at when the sim starts. */
	balloonStartPosition: THREE.Vector3;
	/**
	 * Optional per-letter offset (in body-local space) that shifts the
	 * RENDERED rope's top attachment point. Default (0, 0, 0) attaches at
	 * the rigid body's origin — which sits at the geometry's bottom-
	 * centre. For glyphs where the bbox bottom-centre falls in negative
	 * space (the gap between `n`'s two legs, for instance), pass a small
	 * X offset to land the rope's top on the actual letter material
	 * instead of the empty interior. Body position itself is not
	 * affected — this is purely a render hint for the bunched-rope path.
	 */
	ropeAttachOffset?: THREE.Vector3;
	/** Override defaults if a letter needs a different feel. */
	balloonMass?: number;
	stringMass?: number;
	ropeSegments?: number;
	stringColor?: number;
	stringOpacity?: number;
}

interface BalloonRecord {
	id: string;
	mesh: THREE.Mesh;          // visual letter (rigid-body driven)
	rope: THREE.LineSegments;
	body: AmmoBody;            // letter rigid body
	rope_body: AmmoBody;       // rope soft body
	groundBody: AmmoBody;      // KINEMATIC base anchor (we move this per scroll)
	ropeNodeCount: number;
	stringLength: number;
	/** Per-letter rope-top render offset — see BalloonOptions.ropeAttachOffset. */
	ropeAttachOffset: THREE.Vector3;
	// Squish animation state — ms timestamp of the most recent poke and
	// the world-space direction the impulse came from. The animate loop
	// uses these to drive a volume-preserving directional scale pulse on
	// the mesh (compresses along impactDir, expands perpendicular). This
	// is what stands in for the soft-body deformation the reference
	// balloon sim has — we can't real-soft-body the high-poly letter
	// geometries within Ammo's 64 MB heap, so we fake the visual with a
	// per-frame mesh scale pulse instead.
	impactTime: number;
	impactDir: THREE.Vector3;
	// Host-controlled base scale. Squish multiplies into this so a
	// bigger letter still squishes proportionally on poke.
	baseScale: number;
	// Per-letter sway phase offset, used by the bunched-rope renderer
	// to give every string an independent micro-wobble — without it the
	// six ropes would visibly wobble in lockstep.
	swayPhase: number;
	// Smoothed hover factor in [0, 1]. Eased toward 1 when the host
	// reports this letter as the cursor target, eased toward 0
	// otherwise. Drives the emissive bloom and scale boost so the
	// hover effect fades in/out instead of snapping.
	hoverFactor: number;
	// Material's emissive intensity at rest — captured at addBalloon
	// time so the hover boost can return to it cleanly when the cursor
	// moves off. Stored per-record because each letter ships its own
	// material instance.
	baseEmissiveIntensity: number;
}

const DEFAULTS = {
	balloonMass: 4,
	stringMass: 0.4,
	ropeSegments: 32,
	stringColor: 0xfff5e8,
	stringOpacity: 0.65,
	velocityIterations: 14,
	positionIterations: 14,
	gravity: new THREE.Vector3(0, 2.6, 0),
	collisionMargin: 0.05,
	// Linear damping at 0.6 — bumped from 0.45 so scroll-section
	// transitions and the section-2 → reverse-back-to-section-1 swing
	// don't reintroduce visible bouncing. 0.6 is still under the
	// over-damped regime (clicks recover snappily) but lets the rope-
	// letter system bleed velocity fast enough that fast scroll input
	// doesn't whip the chain.
	bodyLinearDamping: 0.6,
	bodyAngularDamping: 0.9,
	// Friction lowered from 0.4 → 0.08 so the section-1 cluster slides
	// freely when letters push each other apart. Higher friction made
	// adjacent collision spheres "stick" together, which read as the
	// pile being grippy / unnatural. Low friction + restitution=0
	// gives smooth contact-and-slide behaviour.
	bodyFriction: 0.08,
	// Rope damping bumped 0.08 → 0.10 for the same reason as body
	// damping — kills scroll-transition wobble independently of body.
	ropeDamping: 0.10,
};

export default class LetterBalloonPhysics {
	private Ammo: AmmoNS;
	private world!: AmmoBody;
	private softBodyHelpers!: AmmoBody;
	private aux!: { transform: AmmoBody; vec3: AmmoBody; quat: AmmoBody };
	// Pre-allocated btVector3 instances reused across hot-path calls.
	// Ammo wrappers leak WASM heap memory if `new`'d every frame.
	private _impulseVec!: AmmoBody;
	private _relVec!: AmmoBody;
	// Reused for the ambient wind + cursor-push central forces fired each
	// frame from `update()`.
	private _forceVec!: AmmoBody;
	private balloons = new Map<string, BalloonRecord>();
	private ordered: BalloonRecord[] = [];

	// Bunch point — when set, every visible rope is rendered as a smooth
	// curve from this shared world position up to the corresponding
	// letter, regardless of where the physics rope's actual nodes are.
	// The physics ropes still exist & still constrain each letter to its
	// individual anchor (that's what keeps M / o1 / t / … at their
	// per-letter layout positions instead of stacking above one shared
	// point). This is purely a render override that gives the visual
	// "bouquet of balloons held at one hand" look the user wants.
	private bunchPoint: THREE.Vector3 | null = null;

	// Currently hovered letter id (set by host's raycast each frame), or
	// null when the cursor isn't on any letter. The per-frame `update()`
	// loop eases each letter's `hoverFactor` toward 1 if its id matches
	// this, toward 0 otherwise — drives the polished hover-in / hover-
	// out animation (emissive bloom + scale boost).
	private hoveredId: string | null = null;

	// Cursor world position projected onto the letter plane (z=0). Set
	// by host every frame from `pointerNDC` → ray → plane intersection.
	// `null` when the cursor isn't active or has left the canvas. Used
	// by the cursor-push force loop in `update()`.
	private cursorWorldPos: THREE.Vector3 | null = null;
	// Previous frame's cursor position — owned (deep-copied), used for
	// computing the per-frame motion delta the directional push reads
	// from. Separate from `cursorWorldPos` because that field stores a
	// reference to the host's mutable vector and can't track history.
	private cursorPrevPos = new THREE.Vector3();
	private hasCursorPrev = false;
	// Smoothed cursor motion vector (world units per frame). Drives the
	// directional component of the cursor push: when the mouse sweeps
	// through letters, this vector points along the sweep direction and
	// scales with sweep speed, so each affected letter is pushed the
	// way the mouse moved instead of merely outward from a centre point.
	// Smoothed via exp moving average so high-frequency mouse jitter
	// doesn't translate into letter twitching.
	private cursorVelocityVec = new THREE.Vector3();

	private camera: THREE.Camera | null = null;
	private gravity = DEFAULTS.gravity.clone();

	constructor(Ammo: AmmoNS) {
		this.Ammo = Ammo;
		this._initWorld();
	}

	private _initWorld() {
		const Ammo = this.Ammo;
		const collisionConfig = new Ammo.btSoftBodyRigidBodyCollisionConfiguration();
		const dispatcher = new Ammo.btCollisionDispatcher(collisionConfig);
		const broadphase = new Ammo.btDbvtBroadphase();
		const solver = new Ammo.btSequentialImpulseConstraintSolver();
		const softSolver = new Ammo.btDefaultSoftBodySolver();
		this.world = new Ammo.btSoftRigidDynamicsWorld(
			dispatcher, broadphase, solver, collisionConfig, softSolver,
		);

		// Bump constraint-solver iterations from the default 10 → 16.
		// Rigid letters now collide with each other in section 1 (the
		// "collected pile"), and 10 iterations occasionally let two
		// glyphs settle with their collision spheres slightly inter-
		// penetrating before the pressure built up enough to separate
		// them. 16 gives enough headroom to resolve six simultaneous
		// rigid-rigid contacts cleanly per frame.
		this.world.getSolverInfo().set_m_numIterations(16);

		const g = this.gravity;
		this.world.setGravity(new Ammo.btVector3(g.x, g.y, g.z));
		this.world.getWorldInfo().set_m_gravity(new Ammo.btVector3(g.x, g.y, g.z));

		this.softBodyHelpers = new Ammo.btSoftBodyHelpers();
		this.aux = {
			transform: new Ammo.btTransform(),
			vec3: new Ammo.btVector3(),
			quat: new Ammo.btQuaternion(0, 0, 0, 1),
		};
		this._impulseVec = new Ammo.btVector3();
		this._relVec = new Ammo.btVector3();
		this._forceVec = new Ammo.btVector3();
	}

	setCamera(camera: THREE.Camera) {
		this.camera = camera;
	}

	/**
	 * Build a single letter balloon. Call once per glyph that should behave
	 * as a balloon. The dot is NOT added through this API — it's a static
	 * 2D plane in the host scene.
	 */
	addBalloon(opts: BalloonOptions) {
		const Ammo = this.Ammo;
		const {
			id,
			geometry,
			material,
			basePosition,
			balloonStartPosition,
			ropeAttachOffset = new THREE.Vector3(0, 0, 0),
			balloonMass = DEFAULTS.balloonMass,
			stringMass = DEFAULTS.stringMass,
			ropeSegments = DEFAULTS.ropeSegments,
			stringColor = DEFAULTS.stringColor,
			stringOpacity = DEFAULTS.stringOpacity,
		} = opts;

		// 1. Visual letter mesh ------------------------------------------
		// Geometry was baked by the host so its bottom is at local y=0
		// and its X/Z are centred. The body's origin therefore sits at
		// the letter's bottom-centre — that's where the rope attaches.
		// `halfHeight` is the distance from the body origin up to the
		// letter's visual centre; we use it to OFFSET the collision
		// sphere so the hit/contact volume wraps the visible silhouette
		// instead of clinging to the bottom edge.
		geometry.computeBoundingBox();
		const bbox = geometry.boundingBox!;
		const size = new THREE.Vector3();
		bbox.getSize(size);
		const halfHeight = size.y * 0.5;
		// Collision radius matches the larger of the visible X/Z half-
		// extents (×1.0 — no inset). The previous 0.85 multiplier
		// shrunk the sphere INSIDE the visible glyph, which let
		// neighbouring letters in the section-1 cluster overlap on
		// screen before their collision spheres touched. Sizing the
		// sphere to the visible silhouette means two letters reach
		// contact-collision exactly when their rendered surfaces meet,
		// so the cluster reads as a tight pile of touching balloons
		// with zero visual overlap.
		const collisionRadius = Math.max(size.x, size.z) * 0.5;

		const mesh = new THREE.Mesh(geometry, material);
		mesh.frustumCulled = false;
		mesh.userData.balloonId = id;
		mesh.position.copy(balloonStartPosition);

		// 2. Letter rigid body -------------------------------------------
		// Use a COMPOUND shape so the inner collision sphere can be
		// offset from the body origin. Body origin = bottom-centre
		// (rope anchor); inner sphere is shifted +halfHeight in Y so
		// it sits at the letter's visual centre. Without this offset,
		// two adjacent letters' spheres only touch at their bases and
		// the upper portions of the glyphs slide through each other
		// during the section-1 cluster.
		const compound = new Ammo.btCompoundShape();
		const innerShape = new Ammo.btSphereShape(collisionRadius);
		innerShape.setMargin(DEFAULTS.collisionMargin);
		const innerXform = new Ammo.btTransform();
		innerXform.setIdentity();
		innerXform.setOrigin(new Ammo.btVector3(0, halfHeight, 0));
		innerXform.setRotation(new Ammo.btQuaternion(0, 0, 0, 1));
		compound.addChildShape(innerXform, innerShape);
		compound.setMargin(DEFAULTS.collisionMargin);

		const xform = new Ammo.btTransform();
		xform.setIdentity();
		xform.setOrigin(new Ammo.btVector3(
			balloonStartPosition.x, balloonStartPosition.y, balloonStartPosition.z,
		));
		xform.setRotation(new Ammo.btQuaternion(0, 0, 0, 1));
		const motion = new Ammo.btDefaultMotionState(xform);
		const inertia = new Ammo.btVector3(0, 0, 0);
		compound.calculateLocalInertia(balloonMass, inertia);
		const info = new Ammo.btRigidBodyConstructionInfo(
			balloonMass, motion, compound, inertia,
		);
		const body = new Ammo.btRigidBody(info);
		body.setFriction(DEFAULTS.bodyFriction);
		body.setRestitution(0); // no bounce on collision — letters slide, don't ping-pong
		body.setDamping(DEFAULTS.bodyLinearDamping, DEFAULTS.bodyAngularDamping);
		body.setActivationState(4); // DISABLE_DEACTIVATION
		// Lock all rotation. Letters need to stay readable: free 3D
		// tumbling on poke produced unreadable upside-down M / n in
		// previous iterations, and a freshly-spun letter never settled
		// back to its original orientation because rope tugs at the CoM
		// don't apply restoring torque. Pinning angular motion to zero
		// means letters can only TRANSLATE — they swing on their ropes
		// like a pendulum, get punched away on click, get pulled back
		// by the rope, and always read the right way up.
		this.aux.vec3.setValue(0, 0, 0);
		body.setAngularFactor(this.aux.vec3);
		this.world.addRigidBody(body);

		// 3. Rope soft body ----------------------------------------------
		const top = balloonStartPosition.clone();
		const positions: number[] = [];
		const indices: number[] = [];
		for (let i = 0; i <= ropeSegments; i++) {
			const t = i / ropeSegments;
			positions.push(
				basePosition.x + (top.x - basePosition.x) * t,
				basePosition.y + (top.y - basePosition.y) * t,
				basePosition.z + (top.z - basePosition.z) * t,
			);
		}
		for (let i = 0; i < ropeSegments; i++) indices.push(i, i + 1);
		const ropeGeo = new THREE.BufferGeometry();
		ropeGeo.setIndex(new THREE.BufferAttribute(new Uint16Array(indices), 1));
		ropeGeo.setAttribute(
			"position",
			new THREE.BufferAttribute(new Float32Array(positions), 3),
		);
		ropeGeo.computeBoundingSphere();
		const ropeMesh = new THREE.LineSegments(
			ropeGeo,
			new THREE.LineBasicMaterial({
				color: stringColor,
				transparent: true,
				opacity: stringOpacity,
			}),
		);
		ropeMesh.frustumCulled = false;
		ropeMesh.userData.balloonId = id;

		const ropeBody = this.softBodyHelpers.CreateRope(
			this.world.getWorldInfo(),
			new Ammo.btVector3(basePosition.x, basePosition.y, basePosition.z),
			new Ammo.btVector3(top.x, top.y, top.z),
			ropeSegments - 1,
			0,
		);
		const ropeCfg = ropeBody.get_m_cfg();
		ropeCfg.set_viterations(DEFAULTS.velocityIterations);
		ropeCfg.set_piterations(DEFAULTS.positionIterations);
		// Rope-internal damping — see DEFAULTS.ropeDamping. Without this
		// the rope's springiness is lossless and a single anchor move
		// reverberates through every link forever.
		ropeCfg.set_kDP(DEFAULTS.ropeDamping);
		ropeBody.setTotalMass(stringMass, false);
		Ammo.castObject(ropeBody, Ammo.btCollisionObject)
			.getCollisionShape()
			.setMargin(0);
		this.world.addSoftBody(ropeBody, 1, -1);
		ropeBody.setActivationState(4);
		ropeMesh.userData.physicsBody = ropeBody;

		// 4. Kinematic ground anchor — host scene drives this every frame
		//    via setBaseAnchor() to choreograph the lineup → ring layout.
		const groundBody = this._createKinematicBox(0.05, basePosition);
		ropeBody.appendAnchor(0, groundBody, false, 1);

		// 5. Anchor rope's TOP node directly to the letter rigid body —
		//    soft ropes can pin to rigid bodies via the same appendAnchor
		//    call the reference sim uses for the top-of-rope ball.
		ropeBody.appendAnchor(ropeSegments, body, false, 1);

		const stringLength = basePosition.distanceTo(balloonStartPosition);

		// Capture the material's resting emissive intensity so the hover
		// effect can boost it cleanly and return to baseline. Falls back
		// to 1 if the material isn't a Standard/Physical variant — those
		// don't carry the property and the hover-emissive write will be
		// a no-op anyway.
		const matWithEmissive = material as THREE.Material & {
			emissiveIntensity?: number;
		};
		const baseEmissiveIntensity = matWithEmissive.emissiveIntensity ?? 1;

		const record: BalloonRecord = {
			id,
			mesh,
			rope: ropeMesh,
			body,
			rope_body: ropeBody,
			groundBody,
			ropeNodeCount: ropeSegments + 1,
			stringLength,
			ropeAttachOffset: ropeAttachOffset.clone(),
			impactTime: -Infinity,
			impactDir: new THREE.Vector3(0, 0, -1),
			baseScale: 1,
			// Hash the id to a stable phase offset in [0, 2π) so each
			// letter's bunched-rope sway is desynchronised. Without this
			// every rope would oscillate identically (because the same
			// time + segment-index drive their sway phase).
			swayPhase: hashString(id) * Math.PI * 2,
			hoverFactor: 0,
			baseEmissiveIntensity,
		};
		this.balloons.set(id, record);
		this.ordered.push(record);
	}

	/**
	 * Set the shared "bunch point" — when non-null, every rope is
	 * re-rendered each frame as a curve from this world position to its
	 * letter (overriding the soft-body rope's own node positions). Pass
	 * null to fall back to native physics-rope rendering.
	 */
	setBunchPoint(point: THREE.Vector3 | null) {
		this.bunchPoint = point;
	}

	/**
	 * Per-letter base scale. The squish-pulse animation multiplies into
	 * this, so a letter at baseScale 1.4 still squishes proportionally on
	 * poke. Used to oversize specific glyphs per layout section.
	 */
	setBaseScale(id: string, scale: number) {
		const rec = this.balloons.get(id);
		if (rec) rec.baseScale = scale;
	}

	/**
	 * Tell the physics module which letter the cursor is currently over.
	 * Call this every frame from the host's raycast loop. The internal
	 * `update()` loop will smoothly ease that letter's `hoverFactor`
	 * toward 1 (and every other letter's toward 0), driving the polished
	 * hover-in / hover-out animation.
	 */
	setHovered(id: string | null) {
		this.hoveredId = id;
	}

	/**
	 * Set the world-space cursor position (projected onto the letter
	 * plane). Drives the cursor-push force in `update()`: any letter
	 * within push radius gets a force composed of (1) a directional
	 * push along the cursor's recent motion direction — that's what
	 * makes letters "follow" the mouse as it sweeps through them — and
	 * (2) a small radial repulsion so a stationary cursor still nudges
	 * adjacent letters. Pass `null` when the cursor isn't active so
	 * no force is applied.
	 */
	setCursor(worldPos: THREE.Vector3 | null) {
		if (worldPos) {
			if (this.hasCursorPrev) {
				// Smooth the per-frame delta into the velocity field. 0.4
				// is the lerp factor — high enough to track fast sweeps
				// within a few frames, low enough to filter pointer
				// micro-jitter. Lower = smoother but laggier; higher =
				// more responsive but jitterier.
				const dx = worldPos.x - this.cursorPrevPos.x;
				const dy = worldPos.y - this.cursorPrevPos.y;
				const dz = worldPos.z - this.cursorPrevPos.z;
				this.cursorVelocityVec.x += (dx - this.cursorVelocityVec.x) * 0.4;
				this.cursorVelocityVec.y += (dy - this.cursorVelocityVec.y) * 0.4;
				this.cursorVelocityVec.z += (dz - this.cursorVelocityVec.z) * 0.4;
			} else {
				// First frame after the cursor became active — no prior
				// position to compute a delta against, so velocity stays
				// at zero (no spurious push from a non-existent move).
				this.cursorVelocityVec.set(0, 0, 0);
			}
			this.cursorPrevPos.copy(worldPos);
			this.hasCursorPrev = true;
			this.cursorWorldPos = worldPos;
		} else {
			this.cursorWorldPos = null;
			this.hasCursorPrev = false;
			this.cursorVelocityVec.set(0, 0, 0);
		}
	}

	/**
	 * Move a letter's kinematic ground anchor to a new world position. Host
	 * scene calls this every frame to make the balloons drift along the
	 * scroll-driven layout (lineup → ring → exit).
	 */
	setBaseAnchor(id: string, worldPos: THREE.Vector3) {
		const rec = this.balloons.get(id);
		if (!rec) return;
		this._writeKinematicTransform(rec.groundBody, worldPos);
	}

	/**
	 * Apply a click impulse at `hitPoint` to the nearest letter. We use
	 * `applyCentralImpulse` (force at the CoM, zero torque) — combined
	 * with the angular factor of 0 set in `addBalloon`, this guarantees
	 * the letter only translates on click and never spins. Strength is
	 * tuned to give a satisfying swing-on-string visual: large enough to
	 * see the letter punch away from the camera, small enough that the
	 * rope's tension snaps it back inside ~1 s.
	 *
	 * Also seeds the per-letter squish animation: the next 1.2 s of
	 * `update()` will modulate the mesh's scale to compress along the
	 * impact direction and bulge perpendicular — that's the "balloon
	 * deformation" the reference sim gets from real soft-body physics.
	 */
	pokeAt(hitPoint: THREE.Vector3, direction: THREE.Vector3) {
		let nearest: BalloonRecord | null = null;
		let nearestDist = Infinity;
		for (const rec of this.ordered) {
			const d = rec.mesh.position.distanceTo(hitPoint);
			if (d < nearestDist) {
				nearestDist = d;
				nearest = rec;
			}
		}
		if (!nearest) return;

		// 4.5 × mass → ~Δv 4.5 m/s on click. Previous 9× was double the
		// distance the letter could travel before the rope yanked it
		// back, which made the round-trip last almost two full seconds.
		// At 4.5× the letter punches a visible amount, the rope catches
		// it within ~0.4 s, and it's settled around the lineup again
		// inside ~0.7 s — short enough that rapid clicks chain cleanly
		// instead of stacking up half-completed swings.
		const mag = 4.5 * DEFAULTS.balloonMass;
		this._impulseVec.setValue(
			direction.x * mag,
			direction.y * mag,
			direction.z * mag,
		);
		nearest.body.activate(true);
		nearest.body.applyCentralImpulse(this._impulseVec);

		// Squish trigger — direction is normalised so the directional
		// scale math in update() can dot it cleanly against axis vectors.
		nearest.impactTime = performance.now();
		nearest.impactDir.copy(direction).normalize();
	}

	/**
	 * Step the world repeatedly without touching the visual meshes, so
	 * the rope-letter system reaches mechanical equilibrium BEFORE the
	 * first render frame. Without this, every fresh page load shows a
	 * "bounce-in" where each letter springs from its starting height to
	 * its true resting height.
	 *
	 * Two-stage settle:
	 *   1) Temporarily crank linear damping to 0.95 on every letter so
	 *      oscillations bleed off in a few simulated tenths of a second
	 *      rather than the multiple seconds runtime damping (0.45) takes.
	 *      Without this boost we'd need ~5 seconds of synchronous
	 *      simulation to reach a clean rest state — too long for an
	 *      acceptable page-load pause.
	 *   2) After 180 steps (~3 simulated s with crank damping), zero
	 *      every letter's linear + angular velocity so any residual
	 *      micro-momentum is wiped, then restore runtime damping. The
	 *      first animate frame inherits a clean rest state.
	 */
	settle(steps = 180) {
		const Ammo = this.Ammo;
		// 1. Crank damping for fast convergence.
		for (const rec of this.ordered) {
			rec.body.setDamping(0.95, 0.95);
		}
		for (let i = 0; i < steps; i++) {
			this.world.stepSimulation(1 / 60, 4);
		}
		// 2. Wipe residual velocity + restore runtime damping.
		const zero = new Ammo.btVector3(0, 0, 0);
		for (const rec of this.ordered) {
			rec.body.setLinearVelocity(zero);
			rec.body.setAngularVelocity(zero);
			rec.body.setDamping(
				DEFAULTS.bodyLinearDamping,
				DEFAULTS.bodyAngularDamping,
			);
		}
	}

	getMeshes(): THREE.Object3D[] {
		const out: THREE.Object3D[] = [];
		for (const rec of this.ordered) {
			out.push(rec.mesh, rec.rope);
		}
		return out;
	}

	/** Iterable list of letter meshes — host raycasts against these. */
	getBalloonMeshes(): THREE.Mesh[] {
		return this.ordered.map((r) => r.mesh);
	}

	getBalloonIdFromMesh(mesh: THREE.Object3D): string | null {
		const id = mesh.userData?.balloonId;
		return typeof id === "string" ? id : null;
	}

	/** Step the world & sync all visual meshes. */
	update(delta: number) {
		const tSec = performance.now() * 0.001;

		// ── Ambient wind ────────────────────────────────────────────
		// Per-letter, per-frame central force composed of three slow
		// sinusoids (X-sway dominates, Y-bob and Z-drift are subtler).
		// Each letter has its own `swayPhase` offset so the six glyphs
		// don't sway in lockstep — that's what reads as a real breeze
		// touching every balloon a fraction of a second apart instead
		// of a single rigid system. Frequencies are well below the
		// rope's natural pendulum period (~10 s with our gravity +
		// rope-length), so the motion is gentle and never resonant.
		// Magnitudes are tiny (sub-1 N on a 4 kg letter) — visible at
		// the surface but small enough not to fight the cursor push or
		// click impulse.
		for (const rec of this.ordered) {
			const phase = rec.swayPhase + tSec * 0.6;
			const windX = (Math.sin(phase) + 0.45 * Math.sin(phase * 2.3 + 1.3)) * 0.55;
			const windY = Math.sin(phase * 1.1 + 1.7) * 0.22;
			const windZ = Math.cos(phase * 0.9 + 0.7) * 0.32;
			this._forceVec.setValue(windX, windY, windZ);
			rec.body.activate(true);
			rec.body.applyCentralForce(this._forceVec);
		}

		// ── Cursor push ─────────────────────────────────────────────
		// Two-part force on every letter within push radius:
		//
		//   (a) Directional push along the cursor's recent motion
		//       direction. This is what makes the mouse FEEL like it's
		//       sweeping the letters along — drag right, letters drift
		//       right; drag up, letters bob up; etc. Magnitude scales
		//       with cursor speed (so a still mouse contributes nothing
		//       here) and with the per-letter falloff factor.
		//
		//   (b) Small radial repulsion away from the cursor. Keeps a
		//       parked cursor still feeling tactile on a nearby letter
		//       (subtle nudge instead of nothing) and prevents the
		//       letter from drifting INTO the cursor when (a) is zero.
		//
		// Falloff is quadratic (1 − d/R)² — soft taper, no hard cliff
		// at the radius boundary. Vertical component on both parts is
		// dampened (×0.55) so the dominant motion is sideways, which
		// reads better as a wind-style sweep than letters bouncing
		// up/down when the mouse passes horizontally.
		if (this.cursorWorldPos) {
			const R = 6.5;
			const cx = this.cursorWorldPos.x;
			const cy = this.cursorWorldPos.y;
			const cz = this.cursorWorldPos.z;
			const cv = this.cursorVelocityVec;
			for (const rec of this.ordered) {
				const dx = rec.mesh.position.x - cx;
				const dy = rec.mesh.position.y - cy;
				const dz = rec.mesh.position.z - cz;
				const d2 = dx * dx + dy * dy + dz * dz;
				if (d2 < R * R && d2 > 1e-4) {
					const d = Math.sqrt(d2);
					const t = 1 - d / R;
					const falloff = t * t;
					// (a) directional. cursorVelocityVec is per-frame
					// world delta (smoothed); 130 is the empirical
					// scale that gives a visible push on mass-4 letters
					// for a typical-speed mouse sweep without flinging
					// them when the user whips the cursor across.
					const dirMag = 130 * falloff;
					const dirX = cv.x * dirMag;
					const dirY = cv.y * dirMag * 0.55;
					const dirZ = cv.z * dirMag;
					// (b) radial. Small constant scale so a stationary
					// cursor still nudges nearby letters perceptibly.
					const radMag = 7 * falloff;
					const inv = 1 / d;
					const radX = dx * inv * radMag;
					const radY = dy * inv * radMag * 0.55;
					const radZ = dz * inv * radMag;
					this._forceVec.setValue(
						dirX + radX,
						dirY + radY,
						dirZ + radZ,
					);
					rec.body.activate(true);
					rec.body.applyCentralForce(this._forceVec);
				}
			}
		}

		this.world.stepSimulation(delta, 32);

		const now = performance.now();

		// Sync letter rigid bodies → visual meshes ----------------------
		// The body's angular factor is locked to 0 so its quaternion is
		// always identity; we still read it (defensive) but the visible
		// rotation is therefore always zero. The per-letter squish below
		// runs on `mesh.scale`, which is in mesh-local space and isn't
		// touched by the physics sync.
		for (const rec of this.ordered) {
			const motion = rec.body.getMotionState();
			if (!motion) continue;
			motion.getWorldTransform(this.aux.transform);
			const o = this.aux.transform.getOrigin();
			const r = this.aux.transform.getRotation();
			rec.mesh.position.set(o.x(), o.y(), o.z());
			rec.mesh.quaternion.set(r.x(), r.y(), r.z(), r.w());

			// ── Squish animation ──────────────────────────────────────
			// Directional, volume-preserving scale pulse triggered by
			// `pokeAt`. Tightened to ~0.6 s total duration so the visual
			// "balloon punch" lines up with the physical swing — the
			// previous 1.2 s envelope was outlasting the rope-driven
			// swing by half a second, leaving the letter still wobbling
			// after it had visibly returned to rest.
			//
			//   compress along impactDir  → axis_scale = 1 + pulse * |dir·axis|
			//                                (pulse goes negative on impact)
			//   expand perpendicular      → axis_scale += stretch * (1 - |dir·axis|)
			// ── Hover easing ─────────────────────────────────────────
			// Smooth lerp toward 1 (cursor is on this letter) or 0
			// (cursor isn't). The 8-per-second easing rate gives the
			// hover effect a polished ~120 ms fade-in / fade-out — fast
			// enough to feel responsive, slow enough to read as
			// deliberate animation rather than a snap.
			const hoverTarget = (rec.id === this.hoveredId) ? 1 : 0;
			const easeRate = Math.min(1, delta * 8);
			rec.hoverFactor += (hoverTarget - rec.hoverFactor) * easeRate;
			const hf = rec.hoverFactor;

			// Hover scale — adds up to +9% to the visible size on full
			// hover. Multiplies into baseScale so the squish below still
			// gets to oscillate around the right magnitude.
			const hoverScale = 1 + hf * 0.09;

			// Emissive bloom — boost the letter's emissiveIntensity from
			// its baseline up to baseline + 0.6 on full hover. Reads as
			// a soft glow, like the balloon caught a key light. Falls
			// silently for materials that don't expose the property.
			const matWithEmissive = rec.mesh.material as THREE.Material & {
				emissiveIntensity?: number;
			};
			if (matWithEmissive.emissiveIntensity !== undefined) {
				matWithEmissive.emissiveIntensity = rec.baseEmissiveIntensity + hf * 0.6;
			}

			// ── Squish animation ──────────────────────────────────────
			// Directional, volume-preserving scale pulse triggered by
			// `pokeAt`. Tightened to ~0.6 s total duration so the visual
			// "balloon punch" lines up with the physical swing.
			const elapsed = (now - rec.impactTime) / 1000;
			const bs = rec.baseScale * hoverScale;
			if (elapsed < 0.6) {
				const decay = Math.exp(-elapsed * 6.5);
				const phase = Math.sin(elapsed * 18) * decay;
				const compress = -phase * 0.28;
				const stretch = phase * 0.14;
				const dx = Math.abs(rec.impactDir.x);
				const dy = Math.abs(rec.impactDir.y);
				const dz = Math.abs(rec.impactDir.z);
				rec.mesh.scale.set(
					bs * (1 + compress * dx + stretch * (1 - dx)),
					bs * (1 + compress * dy + stretch * (1 - dy)),
					bs * (1 + compress * dz + stretch * (1 - dz)),
				);
			} else {
				rec.mesh.scale.setScalar(bs);
			}
		}

		// Sync rope vertices --------------------------------------------
		// When a bunch point is set, every rope is rendered as a curve
		// converging at that shared world position (regardless of where
		// its physics rope's nodes actually are — the soft-body rope is
		// still simulating in the background and still constraining the
		// letter rigid body, this is just a render override). When no
		// bunch point is set, fall back to native physics-rope nodes.
		if (this.bunchPoint) {
			const bx = this.bunchPoint.x;
			const by = this.bunchPoint.y;
			const bz = this.bunchPoint.z;
			const tSec = now * 0.001;
			for (const rec of this.ordered) {
				const arr = rec.rope.geometry.attributes.position.array as Float32Array;
				const lp = rec.mesh.position;
				// Top of the rendered rope = letter's body position +
				// per-letter attach offset. This lets us land the line
				// on actual letter material for glyphs like `n` whose
				// bbox bottom-centre is empty space between strokes.
				// The offset is in body-local space, but rotation is
				// locked so local == world.
				const tx = lp.x + rec.ropeAttachOffset.x;
				const ty = lp.y + rec.ropeAttachOffset.y;
				const tz = lp.z + rec.ropeAttachOffset.z;
				const dxL = tx - bx;
				const dyL = ty - by;
				const dzL = tz - bz;
				const segs = rec.ropeNodeCount - 1;
				let p = 0;
				for (let i = 0; i <= segs; i++) {
					const t = i / segs;
					const envelope = Math.sin(t * Math.PI);
					const swayX = Math.sin(rec.swayPhase + tSec * 1.4 + t * 3.2) * 0.06 * envelope;
					const swayZ = Math.cos(rec.swayPhase * 0.8 + tSec * 1.1 + t * 2.6) * 0.06 * envelope;
					arr[p++] = bx + dxL * t + swayX;
					arr[p++] = by + dyL * t;
					arr[p++] = bz + dzL * t + swayZ;
				}
				rec.rope.geometry.attributes.position.needsUpdate = true;
				rec.rope.geometry.computeBoundingSphere();
			}
		} else {
			for (const rec of this.ordered) {
				const arr = rec.rope.geometry.attributes.position.array as Float32Array;
				const nodes = rec.rope_body.get_m_nodes();
				let p = 0;
				for (let i = 0; i < rec.ropeNodeCount; i++) {
					const x = nodes.at(i).get_m_x();
					arr[p++] = x.x();
					arr[p++] = x.y();
					arr[p++] = x.z();
				}
				rec.rope.geometry.attributes.position.needsUpdate = true;
			}
		}
	}

	dispose() {
		for (const rec of this.ordered) {
			rec.mesh.geometry.dispose();
			(rec.mesh.material as THREE.Material).dispose?.();
			rec.rope.geometry.dispose();
			(rec.rope.material as THREE.Material).dispose?.();
		}
		this.balloons.clear();
		this.ordered = [];
		// Bullet objects are owned by the WASM heap. Dropping references
		// is the cleanest cross-version teardown — calling Ammo destroy
		// helpers can crash on certain builds.
	}

	// =================================================================
	// Internals
	// =================================================================

	private _createKinematicBox(size: number, position: THREE.Vector3): AmmoBody {
		const Ammo = this.Ammo;
		const half = size * 0.5;
		const shape = new Ammo.btBoxShape(new Ammo.btVector3(half, half, half));
		shape.setMargin(DEFAULTS.collisionMargin);
		const xform = new Ammo.btTransform();
		xform.setIdentity();
		xform.setOrigin(new Ammo.btVector3(position.x, position.y, position.z));
		xform.setRotation(new Ammo.btQuaternion(0, 0, 0, 1));
		const motion = new Ammo.btDefaultMotionState(xform);
		const inertia = new Ammo.btVector3(0, 0, 0);
		const info = new Ammo.btRigidBodyConstructionInfo(0, motion, shape, inertia);
		const body = new Ammo.btRigidBody(info);
		body.setActivationState(4);
		body.setCollisionFlags(2); // CF_KINEMATIC_OBJECT
		this.world.addRigidBody(body);
		return body;
	}

	private _writeKinematicTransform(body: AmmoBody, target: THREE.Vector3) {
		const motion = body.getMotionState();
		if (!motion) return;
		this.aux.vec3.setValue(target.x, target.y, target.z);
		this.aux.quat.setValue(0, 0, 0, 1);
		this.aux.transform.setIdentity();
		this.aux.transform.setOrigin(this.aux.vec3);
		this.aux.transform.setRotation(this.aux.quat);
		motion.setWorldTransform(this.aux.transform);
	}
}
