/**
 * PathBackground Engine
 *
 * Generic Three.js WebGPU renderer that draws animated strands, dots,
 * racers, constellation bursts, and explosion ripples on any Shape.
 *
 * Usage:
 *   const instance = await createPathBackground(canvas, shape, configOverrides);
 *   instance.setProgress(0.5); // scroll-driven camera
 *   instance.dispose();        // cleanup
 */

import * as THREE from 'three/webgpu';
import { hexToRGB, entranceRamp, lerp, smooth } from './math';
import { mergeConfig } from './config';
import type { Shape, PathBackgroundConfig, PathBackgroundInstance, RGB } from './types';

// ══════════════════════════════════════════════════════════════
// SCROLL CAMERA KEYFRAMES
// ══════════════════════════════════════════════════════════════

export interface CameraKeyframe {
  p: number;
  pos: [number, number, number];
  look: [number, number, number];
}

export interface CreateOptions {
  /** Shape that defines how points are placed in 3D space. */
  shape: Shape;
  /** Partial config overrides merged with defaults. */
  config?: Partial<PathBackgroundConfig> & {
    entrance?: Partial<PathBackgroundConfig['entrance']>;
  };
  /**
   * Camera keyframes for scroll-driven fly-through.
   * If omitted, the camera stays at its initial position.
   */
  cameraKeyframes?: CameraKeyframe[];
  /**
   * Flow driven by scroll progress (radians per unit progress).
   * For vortex this creates the visible spin on scroll.
   * Defaults to Math.PI * 3.
   */
  scrollFlowScale?: number;
}

// ══════════════════════════════════════════════════════════════
// ENGINE
// ══════════════════════════════════════════════════════════════

export async function createPathBackground(
  canvas: HTMLCanvasElement,
  options: CreateOptions,
): Promise<PathBackgroundInstance> {
  const { shape } = options;
  const P = mergeConfig(options.config ?? {});
  const keyframes = options.cameraKeyframes;
  const scrollFlowScale = options.scrollFlowScale ?? Math.PI * 3;

  // ── Pre-computed colors ──────────────────────────────────────
  const cStrand = hexToRGB(P.strandColor);
  const cDot = hexToRGB(P.dotColor);
  const cRacer = hexToRGB(P.racerColor);
  const cConnection = hexToRGB(P.connectionColor);
  const cGlow = hexToRGB(P.glowColor);

  // ── Sizing ───────────────────────────────────────────────────
  function getSize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    return { w, h };
  }

  // ── Renderer ─────────────────────────────────────────────────
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true });
  const initial = getSize();
  renderer.setSize(initial.w, initial.h, false);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, P.maxDPR));
  renderer.setClearColor(P.clearColor, 1);
  if (P.toneMapping === 'reinhard') {
    renderer.toneMapping = THREE.ReinhardToneMapping;
  }
  renderer.toneMappingExposure = P.toneMappingExposure;
  await renderer.init();

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(P.cameraFov, initial.w / initial.h, 0.1, 500);
  camera.position.set(...P.cameraPosition);
  camera.lookAt(new THREE.Vector3(...P.cameraLookAt));

  // ── Scroll state ─────────────────────────────────────────────
  let scrollProgress = 0;
  let scrollFlow = 0;

  function applyScrollProgress(p: number) {
    scrollProgress = Math.max(0, Math.min(1, p));
    scrollFlow = scrollProgress * scrollFlowScale;

    if (!keyframes || keyframes.length < 2) return;
    let i = 0;
    while (i < keyframes.length - 1 && keyframes[i + 1].p < scrollProgress) i++;
    const a = keyframes[i];
    const b = keyframes[Math.min(i + 1, keyframes.length - 1)];
    const span = Math.max(1e-6, b.p - a.p);
    const t = smooth((scrollProgress - a.p) / span);
    camera.position.set(
      lerp(a.pos[0], b.pos[0], t),
      lerp(a.pos[1], b.pos[1], t),
      lerp(a.pos[2], b.pos[2], t),
    );
    camera.lookAt(
      lerp(a.look[0], b.look[0], t),
      lerp(a.look[1], b.look[1], t),
      lerp(a.look[2], b.look[2], t),
    );
  }

  // ══════════════════════════════════════════════════════════════
  // STRANDS — merged LineSegments geometry (single draw call)
  // ══════════════════════════════════════════════════════════════

  const NS = P.strandCount;
  const SG = P.strandSegments;
  const SEGS_PER_STRAND = SG - 1;
  const VERTS_PER_STRAND = SEGS_PER_STRAND * 2;
  const TOTAL_STRAND_VERTS = NS * VERTS_PER_STRAND;

  const strandPos = new Float32Array(TOTAL_STRAND_VERTS * 3);
  const strandCol = new Float32Array(TOTAL_STRAND_VERTS * 3);
  const strandGeo = new THREE.BufferGeometry();
  const strandPosAttr = new THREE.BufferAttribute(strandPos, 3);
  const strandColAttr = new THREE.BufferAttribute(strandCol, 3);
  strandPosAttr.setUsage(THREE.DynamicDrawUsage);
  strandColAttr.setUsage(THREE.DynamicDrawUsage);
  strandGeo.setAttribute('position', strandPosAttr);
  strandGeo.setAttribute('color', strandColAttr);
  const strandMat = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const strandMesh = new THREE.LineSegments(strandGeo, strandMat);
  scene.add(strandMesh);

  // Per-strand data
  interface StrandData {
    lane: number;
    sm: number;
    pt: number;
    wp: number;
    s0: number;
    s1: number;
    bb: number;
    vOffset: number;
    pts: Float32Array;
    colors: Float32Array;
  }

  const strands: StrandData[] = [];
  for (let i = 0; i < NS; i++) {
    const lane = shape.getLane(i, NS);
    let s0 = 0, s1 = 1;
    if (!P.uniformStrands && Math.random() < 0.3) {
      s0 = Math.random() * 0.15;
      s1 = 0.85 + Math.random() * 0.15;
    }
    let bb: number;
    if (P.uniformStrands) {
      bb = 0.5; // all strands equal brightness
    } else {
      bb = 0.02 + Math.pow(Math.random(), 2.5) * 0.35;
      if (Math.random() < 0.08) bb = 0.3 + Math.random() * 0.7;
    }

    strands.push({
      lane,
      sm: 0.95 + Math.random() * 0.1,
      pt: Math.random() * Math.PI * 2,
      wp: Math.random() * Math.PI * 2,
      s0,
      s1,
      bb,
      vOffset: i * VERTS_PER_STRAND * 3,
      pts: new Float32Array(SG * 3),
      colors: new Float32Array(SG * 3),
    });
  }

  function updateStrand(strand: StrandData, t: number) {
    const sp =
      t * P.flowSpeed * strand.sm * shape.flowMultiplier +
      scrollFlow * strand.sm;
    const b = strand.bb * P.strandBrightness;
    const c = cStrand;
    const ls = 0.15 + b * 1.5;
    const opacity =
      Math.min(
        b * P.strandOpacity * (0.9 + 0.1 * Math.sin(t * 0.18 + strand.pt)),
        0.7,
      ) * Math.min(entrStrand * 3, 1);
    const drawCutoff = strand.s0 + entrStrand * (strand.s1 - strand.s0);
    const drawEdge = 0.15 * (strand.s1 - strand.s0);

    const { pts, colors } = strand;
    for (let i = 0; i < SG; i++) {
      const f = i / (SG - 1);
      const s = strand.s0 + f * (strand.s1 - strand.s0);
      const i3 = i * 3;
      shape.writePoint(pts, i3, s, strand.lane, sp, P.wobbleAmount, strand.wp, t);

      // Apply ripple displacement to strand vertices (expanding wavefront)
      if (strandRippleActive) {
        sampleStrandRipple(pts[i3], pts[i3 + 1], pts[i3 + 2], t, pts, i3);
      }

      let fd = 1;
      if (f < P.fadeZone) {
        const x = f / P.fadeZone;
        fd = x * x;
      } else if (f > 1 - P.fadeZone) {
        const x = (1 - f) / P.fadeZone;
        fd = x * x;
      }

      let drawMask = 1;
      if (s > drawCutoff) {
        drawMask = 0;
      } else if (s > drawCutoff - drawEdge) {
        drawMask = (drawCutoff - s) / drawEdge;
        drawMask = drawMask * drawMask;
      }

      const m = fd * ls * drawMask * opacity;
      colors[i3] = c.r * m;
      colors[i3 + 1] = c.g * m;
      colors[i3 + 2] = c.b * m;
    }

    // Write segment pairs into shared buffer
    let off = strand.vOffset;
    for (let i = 0; i < SEGS_PER_STRAND; i++) {
      const i3 = i * 3;
      const n3 = (i + 1) * 3;
      strandPos[off] = pts[i3];
      strandPos[off + 1] = pts[i3 + 1];
      strandPos[off + 2] = pts[i3 + 2];
      strandCol[off] = colors[i3];
      strandCol[off + 1] = colors[i3 + 1];
      strandCol[off + 2] = colors[i3 + 2];
      off += 3;
      strandPos[off] = pts[n3];
      strandPos[off + 1] = pts[n3 + 1];
      strandPos[off + 2] = pts[n3 + 2];
      strandCol[off] = colors[n3];
      strandCol[off + 1] = colors[n3 + 1];
      strandCol[off + 2] = colors[n3 + 2];
      off += 3;
    }
  }

  // ══════════════════════════════════════════════════════════════
  // DOTS (InstancedMesh)
  // ══════════════════════════════════════════════════════════════

  const ND = P.dotCount;

  interface DotData {
    s: number;
    lane: number;
    /** Index of the strand this dot is bound to — uses the strand's sm and wp
     *  so the dot stays perfectly on the line. */
    strandIdx: number;
    pt: number;
    ps: number;
    bb: number;
  }

  const dotInfo: DotData[] = [];
  for (let i = 0; i < ND; i++) {
    const s = Math.random() < 0.5 ? 0.2 + Math.random() * 0.4 : 0.05 + Math.random() * 0.9;
    const strandIdx = Math.floor(Math.random() * NS);
    dotInfo.push({
      s,
      lane: strands[strandIdx].lane,
      strandIdx,
      pt: Math.random() * Math.PI * 2,
      ps: 0.15 + Math.random() * 4.5,
      bb: 0.04 + Math.pow(Math.random(), 1.5) * 0.96,
    });
  }

  const dotGeo = new THREE.IcosahedronGeometry(1, 1);
  const dotMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const dotMesh = new THREE.InstancedMesh(dotGeo, dotMat, ND);
  dotMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const dotColors = new Float32Array(ND * 3);
  dotMesh.instanceColor = new THREE.InstancedBufferAttribute(dotColors, 3);
  dotMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(dotMesh);

  const _mat4 = new THREE.Matrix4();
  const dotWorldPos = new Float32Array(ND * 3);

  // ══════════════════════════════════════════════════════════════
  // EXPLOSION RIPPLE
  // ══════════════════════════════════════════════════════════════

  const ripDisp = new Float32Array(ND * 3);
  const ripVel = new Float32Array(ND * 3);
  const ripScale = new Float32Array(ND);
  const ripScaleVel = new Float32Array(ND);
  for (let i = 0; i < ND; i++) ripScale[i] = 1;

  const RIP = {
    radius: P.rippleRadius,
    strength: P.rippleStrength,
    spring: 50,
    damping: 9,
    scaleSpring: 65,
    scaleDamping: 11,
    scalePeak: 1.8,
  };

  let rippleActive = false;

  // ── Strand ripple sources ─────────────────────────────────────
  // Analytical expanding wavefront for strand vertex displacement.
  // Much cheaper than per-vertex spring physics — just distance checks.
  const MAX_RIPPLE_SOURCES = 16;
  interface RippleSource {
    active: boolean;
    ox: number; oy: number; oz: number; // epicenter
    fireTime: number;                     // when it fired
  }
  const rippleSources: RippleSource[] = [];
  for (let i = 0; i < MAX_RIPPLE_SOURCES; i++) {
    rippleSources.push({ active: false, ox: 0, oy: 0, oz: 0, fireTime: 0 });
  }
  let strandRippleActive = false;

  // Wavefront parameters for strand deformation
  const STRAND_RIP = {
    waveSpeed: 5,     // how fast the wavefront expands (units/sec)
    waveWidth: 1.2,   // width of the wavefront ring
    decay: 0.8,       // how fast the amplitude decays (seconds to ~zero)
    maxLife: 2.5,     // auto-expire after this many seconds
    strength: 0.04,   // peak displacement multiplier (relative to RIP.strength)
  };

  function addRippleSource(x: number, y: number, z: number, t: number) {
    strandRippleActive = true;
    // Find a free slot, or overwrite the oldest
    let oldest = 0;
    let oldestTime = Infinity;
    for (let i = 0; i < MAX_RIPPLE_SOURCES; i++) {
      if (!rippleSources[i].active) { oldest = i; break; }
      if (rippleSources[i].fireTime < oldestTime) {
        oldestTime = rippleSources[i].fireTime;
        oldest = i;
      }
    }
    rippleSources[oldest] = { active: true, ox: x, oy: y, oz: z, fireTime: t };
  }

  /** Compute analytical ripple displacement for a strand vertex. */
  function sampleStrandRipple(px: number, py: number, pz: number, t: number, out: Float32Array, off: number) {
    let totalDx = 0, totalDy = 0, totalDz = 0;
    let anyActive = false;

    for (let i = 0; i < MAX_RIPPLE_SOURCES; i++) {
      const src = rippleSources[i];
      if (!src.active) continue;
      const elapsed = t - src.fireTime;
      if (elapsed > STRAND_RIP.maxLife) { src.active = false; continue; }
      anyActive = true;

      const dx = px - src.ox, dy = py - src.oy, dz = pz - src.oz;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist < 0.001 || dist > RIP.radius * 1.5) continue;

      // Expanding wavefront: ring at distance = waveSpeed * elapsed
      const waveFront = STRAND_RIP.waveSpeed * elapsed;
      const distFromWave = Math.abs(dist - waveFront);
      if (distFromWave > STRAND_RIP.waveWidth) continue;

      // Wave envelope: bell curve around the wavefront
      const envelope = Math.cos((distFromWave / STRAND_RIP.waveWidth) * Math.PI * 0.5);
      // Amplitude decay over time
      const decay = Math.exp(-elapsed / STRAND_RIP.decay);
      // Distance falloff
      const distFalloff = 1 / Math.max(dist, 0.3);

      const amp = RIP.strength * STRAND_RIP.strength * envelope * decay * distFalloff;
      const nx = dx / dist, ny = dy / dist, nz = dz / dist;
      totalDx += nx * amp;
      totalDy += ny * amp;
      totalDz += nz * amp;
    }

    if (!anyActive) strandRippleActive = false;
    out[off] += totalDx;
    out[off + 1] += totalDy;
    out[off + 2] += totalDz;
  }

  function fireExplosion(epicenterIdx: number) {
    rippleActive = true;
    const ox = dotWorldPos[epicenterIdx * 3];
    const oy = dotWorldPos[epicenterIdx * 3 + 1];
    const oz = dotWorldPos[epicenterIdx * 3 + 2];
    // Also register as a strand ripple source
    addRippleSource(ox, oy, oz, timer.getElapsed());
    const rSq = RIP.radius * RIP.radius;
    for (let i = 0; i < ND; i++) {
      const px = dotWorldPos[i * 3];
      const py = dotWorldPos[i * 3 + 1];
      const pz = dotWorldPos[i * 3 + 2];
      const dx = px - ox, dy = py - oy, dz = pz - oz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > rSq || d2 < 0.0001) continue;
      const dist = Math.sqrt(d2);
      const falloff = 1 - dist / RIP.radius;
      const impulse = RIP.strength * falloff * falloff / Math.max(dist, 0.1);
      ripVel[i * 3] += dx * impulse;
      ripVel[i * 3 + 1] += dy * impulse;
      ripVel[i * 3 + 2] += dz * impulse;
      const targetScale = 1 + (RIP.scalePeak - 1) * falloff * falloff;
      if (targetScale > ripScale[i]) {
        ripScale[i] = targetScale;
        ripScaleVel[i] = 0;
      }
    }
  }

  function updateRipples(dt: number) {
    let anyActive = false;
    for (let i = 0; i < ND; i++) {
      const i3 = i * 3;
      const ax = -RIP.spring * ripDisp[i3] - RIP.damping * ripVel[i3];
      const ay = -RIP.spring * ripDisp[i3 + 1] - RIP.damping * ripVel[i3 + 1];
      const az = -RIP.spring * ripDisp[i3 + 2] - RIP.damping * ripVel[i3 + 2];
      ripVel[i3] += ax * dt;
      ripVel[i3 + 1] += ay * dt;
      ripVel[i3 + 2] += az * dt;
      ripDisp[i3] += ripVel[i3] * dt;
      ripDisp[i3 + 1] += ripVel[i3 + 1] * dt;
      ripDisp[i3 + 2] += ripVel[i3 + 2] * dt;

      const d2 =
        ripDisp[i3] * ripDisp[i3] +
        ripDisp[i3 + 1] * ripDisp[i3 + 1] +
        ripDisp[i3 + 2] * ripDisp[i3 + 2];
      const v2 =
        ripVel[i3] * ripVel[i3] +
        ripVel[i3 + 1] * ripVel[i3 + 1] +
        ripVel[i3 + 2] * ripVel[i3 + 2];
      if (d2 < 1e-8 && v2 < 1e-8) {
        ripDisp[i3] = ripDisp[i3 + 1] = ripDisp[i3 + 2] = 0;
        ripVel[i3] = ripVel[i3 + 1] = ripVel[i3 + 2] = 0;
      } else {
        anyActive = true;
      }

      const sa = -RIP.scaleSpring * (ripScale[i] - 1) - RIP.scaleDamping * ripScaleVel[i];
      ripScaleVel[i] += sa * dt;
      ripScale[i] += ripScaleVel[i] * dt;
      if (Math.abs(ripScale[i] - 1) < 0.001 && Math.abs(ripScaleVel[i]) < 0.001) {
        ripScale[i] = 1;
        ripScaleVel[i] = 0;
      } else {
        anyActive = true;
      }
    }
    if (!anyActive) rippleActive = false;
  }

  // ══════════════════════════════════════════════════════════════
  // CONSTELLATIONS — burst connections triggered by racers
  // ══════════════════════════════════════════════════════════════

  const MAX_SEGS = 1200;
  const conPos = new Float32Array(MAX_SEGS * 6);
  const conCol = new Float32Array(MAX_SEGS * 6);
  const conGeo = new THREE.BufferGeometry();
  conGeo.setAttribute('position', new THREE.BufferAttribute(conPos, 3));
  conGeo.setAttribute('color', new THREE.BufferAttribute(conCol, 3));
  const conLines = new THREE.LineSegments(
    conGeo,
    new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  conGeo.setDrawRange(0, 0);
  conLines.visible = false;
  scene.add(conLines);

  interface SegData {
    active: boolean;
    originIdx: number;
    targetIdx: number;
    startTime: number;
    delay: number;
    growDur: number;
    holdDur: number;
    shrinkDur: number;
  }

  const segs: SegData[] = [];
  for (let i = 0; i < MAX_SEGS; i++)
    segs.push({
      active: false,
      originIdx: 0,
      targetIdx: 0,
      startTime: 0,
      delay: 0,
      growDur: 0,
      holdDur: 0,
      shrinkDur: 0,
    });

  const dotLastFired = new Float32Array(ND);
  for (let i = 0; i < ND; i++) dotLastFired[i] = -9999;

  function fireBurst(dotIdx: number, t: number) {
    if (t - dotLastFired[dotIdx] < P.burstCooldown) return;
    dotLastFired[dotIdx] = t;
    fireExplosion(dotIdx);

    const ox = dotWorldPos[dotIdx * 3];
    const oy = dotWorldPos[dotIdx * 3 + 1];
    const oz = dotWorldPos[dotIdx * 3 + 2];
    const maxD = P.connectionDist;
    const maxDSq = maxD * maxD;
    const candidates: { idx: number; d2: number }[] = [];

    for (let j = 0; j < ND; j++) {
      if (j === dotIdx) continue;
      const dx = dotWorldPos[j * 3] - ox;
      const dy = dotWorldPos[j * 3 + 1] - oy;
      const dz = dotWorldPos[j * 3 + 2] - oz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < maxDSq && d2 > 0.001) candidates.push({ idx: j, d2 });
    }

    candidates.sort((a, b) => a.d2 - b.d2);
    const n = Math.min(candidates.length, Math.floor(P.maxNeighbors));

    for (let k = 0; k < n; k++) {
      let slot = -1;
      for (let s = 0; s < MAX_SEGS; s++) {
        if (!segs[s].active) {
          slot = s;
          break;
        }
      }
      if (slot === -1) break;
      const c = candidates[k];
      const dist = Math.sqrt(c.d2);
      segs[slot] = {
        active: true,
        originIdx: dotIdx,
        targetIdx: c.idx,
        startTime: t,
        delay: (dist / maxD) * 0.4,
        growDur: 0.35 + dist * 0.15,
        holdDur: P.burstHold,
        shrinkDur: P.burstShrink,
      };
    }
  }

  function updateConstellations(t: number) {
    const cc = cConnection;
    const alpha = P.connectionOpacity;
    let wi = 0;
    const mx = MAX_SEGS * 6;

    for (let s = 0; s < MAX_SEGS; s++) {
      const seg = segs[s];
      if (!seg.active) continue;
      const elapsed = t - seg.startTime - seg.delay;
      const total = seg.growDur + seg.holdDur + seg.shrinkDur;
      if (elapsed < 0) continue;
      if (elapsed > total) {
        seg.active = false;
        continue;
      }

      const ox = dotWorldPos[seg.originIdx * 3];
      const oy = dotWorldPos[seg.originIdx * 3 + 1];
      const oz = dotWorldPos[seg.originIdx * 3 + 2];
      const tx = dotWorldPos[seg.targetIdx * 3];
      const ty = dotWorldPos[seg.targetIdx * 3 + 1];
      const tz = dotWorldPos[seg.targetIdx * 3 + 2];

      let gf = 1, op = 1;
      if (elapsed < seg.growDur) {
        const p = elapsed / seg.growDur;
        gf = p * p * (3 - 2 * p);
        op = gf;
      } else if (elapsed < seg.growDur + seg.holdDur) {
        gf = 1;
        op = 1;
      } else {
        const p = (elapsed - seg.growDur - seg.holdDur) / seg.shrinkDur;
        const iv = 1 - p;
        gf = iv * iv * (3 - 2 * iv);
        op = gf;
      }

      const ex = ox + (tx - ox) * gf;
      const ey = oy + (ty - oy) * gf;
      const ez = oz + (tz - oz) * gf;
      const b = op * alpha;

      if (wi + 6 > mx) break;
      conPos[wi] = ox; conPos[wi + 1] = oy; conPos[wi + 2] = oz;
      conCol[wi] = cc.r * b; conCol[wi + 1] = cc.g * b; conCol[wi + 2] = cc.b * b;
      wi += 3;
      conPos[wi] = ex; conPos[wi + 1] = ey; conPos[wi + 2] = ez;
      conCol[wi] = cc.r * b; conCol[wi + 1] = cc.g * b; conCol[wi + 2] = cc.b * b;
      wi += 3;
    }

    for (let i = wi; i < mx; i++) {
      conPos[i] = 0;
      conCol[i] = 0;
    }
    (conGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (conGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    conGeo.setDrawRange(0, wi / 3);
    conLines.visible = wi > 0;
  }

  function checkRacerTriggers(t: number) {
    const trSq = P.triggerRadius * P.triggerRadius;
    const pickupSq = PICKUP.radius * PICKUP.radius;
    for (const r of racers) {
      if (r.state !== 'racing') continue;
      const rx = r.trailPos[0], ry = r.trailPos[1], rz = r.trailPos[2];
      if (rx === 0 && ry === 0 && rz === 0) continue;
      for (let i = 0; i < ND; i += 3) {
        const dx = dotWorldPos[i * 3] - rx;
        const dy = dotWorldPos[i * 3 + 1] - ry;
        const dz = dotWorldPos[i * 3 + 2] - rz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < trSq) fireBurst(i, t);
        // Dot collection — racer "eats" nearby alive dots
        if (d2 < pickupSq && dotCollected[i] === 0) {
          dotCollected[i] = 0.001; // mark as just collected
          dotFlash[i] = PICKUP.flashBrightness;
          dotCollectScale[i] = PICKUP.popScale; // pop up big before shrinking
          // Fire explosion ripple at collected dot for dramatic effect
          fireExplosion(i);
          // Boost the racer
          r.boost = PICKUP.boostDuration;
          r.boostMultiplier = PICKUP.boostAmount;
          r.speed = r.baseSpeed * r.boostMultiplier;
        }
      }
    }
  }

  // ══════════════════════════════════════════════════════════════
  // RACERS
  // ══════════════════════════════════════════════════════════════

  const TL = P.racerTailLength;

  // Shared glow texture for racer head sprites
  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = 32;
  glowCanvas.height = 32;
  const glowCtx = glowCanvas.getContext('2d')!;
  const glowGrad = glowCtx.createRadialGradient(16, 16, 0, 16, 16, 16);
  glowGrad.addColorStop(0, 'rgba(255,255,255,0.9)');
  glowGrad.addColorStop(0.3, 'rgba(255,120,255,0.4)');
  glowGrad.addColorStop(0.7, 'rgba(200,50,200,0.08)');
  glowGrad.addColorStop(1, 'rgba(0,0,0,0)');
  glowCtx.fillStyle = glowGrad;
  glowCtx.fillRect(0, 0, 32, 32);
  const racerGlowTex = new THREE.CanvasTexture(glowCanvas);

  interface RacerData {
    bb: number;
    lane: number;
    sm: number;
    wp: number;
    speed: number;
    baseSpeed: number;
    boost: number;        // remaining boost time (seconds)
    boostMultiplier: number; // current speed multiplier from boost
    state: 'idle' | 'racing';
    s: number;
    idleTime: number;
    idleDuration: number;
    trailPos: Float32Array;
    trailCol: Float32Array;
    geo: THREE.BufferGeometry;
    lineMaterial: THREE.LineBasicMaterial;
    line: THREE.Line;
    headSprite: THREE.Sprite;
  }

  // ── Dot collection / power-up state ─────────────────────────
  // When a racer passes close to a dot, it "collects" it:
  //  - The dot shrinks away with a bright flash
  //  - The racer gets a brief speed boost
  //  - The dot respawns after a cooldown
  const PICKUP = {
    radius: 0.8,          // collection radius (slightly larger than triggerRadius)
    boostAmount: 1.6,     // speed multiplier during boost
    boostDuration: 0.4,   // how long the boost lasts (seconds)
    boostDecay: 3.0,      // how fast boost fades out (higher = faster)
    flashBrightness: 6.0, // bright glow on collection
    fadeDuration: 0.6,    // how long the dissolve takes (seconds)
    popScale: 1.3,        // subtle scale bump, not dramatic
    respawnTime: 8.0,     // seconds before dot reappears
  };
  // Per-dot collection state
  const dotCollected = new Float32Array(ND);     // 0 = alive, >0 = time since collected
  const dotFlash = new Float32Array(ND);          // flash brightness (decays to 0)
  const dotCollectScale = new Float32Array(ND);   // visual scale (1 = full, 0 = gone)
  for (let i = 0; i < ND; i++) dotCollectScale[i] = 1;

  function pickRandomStrand() {
    const ref = strands[Math.floor(Math.random() * strands.length)];
    return { lane: ref.lane, sm: ref.sm, wp: ref.wp };
  }

  function createRacer(startS: number): RacerData {
    const ref = pickRandomStrand();
    const trailPos = new Float32Array(TL * 3);
    const trailCol = new Float32Array(TL * 3);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(trailCol, 3));

    const headSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: racerGlowTex,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        color: new THREE.Color(cRacer.r * 1.2, cRacer.g * 1.2, cRacer.b * 1.2),
      }),
    );
    headSprite.scale.set(0.35, 0.35, 1);

    const lineMaterial = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const line = new THREE.Line(geo, lineMaterial);
    scene.add(headSprite);
    scene.add(line);

    const spd = P.racerSpeed * (0.7 + Math.random() * 0.6);
    return {
      bb: 0.7 + Math.random() * 0.3,
      lane: ref.lane,
      sm: ref.sm,
      wp: ref.wp,
      speed: spd,
      baseSpeed: spd,
      boost: 0,
      boostMultiplier: 1,
      state: startS > 0 ? 'racing' : 'idle',
      s: startS > 0 ? startS : 0,
      idleTime: 0,
      idleDuration: P.racerCooldown * (0.6 + Math.random() * 0.8),
      trailPos,
      trailCol,
      geo,
      lineMaterial,
      line,
      headSprite,
    };
  }

  function updateRacer(r: RacerData, t: number, dt: number) {
    if (r.state === 'idle') {
      r.headSprite.material.opacity = 0;
      if (entrRacer < 0.3) return;
      r.idleTime += dt;
      if (r.idleTime > r.idleDuration) {
        r.state = 'racing';
        r.s = 0.03;
        r.baseSpeed = P.racerSpeed * (0.7 + Math.random() * 0.6);
        r.speed = r.baseSpeed;
        r.boost = 0;
        r.boostMultiplier = 1;
        const ref = pickRandomStrand();
        r.lane = ref.lane;
        r.sm = ref.sm;
        r.wp = ref.wp;
      }
      return;
    }

    // Apply boost decay
    if (r.boost > 0) {
      r.boost -= dt;
      if (r.boost <= 0) {
        r.boost = 0;
        r.boostMultiplier = 1;
      } else {
        // Smooth decay from boostAmount to 1
        const boostFade = r.boost / PICKUP.boostDuration;
        r.boostMultiplier = 1 + (PICKUP.boostAmount - 1) * boostFade;
      }
      r.speed = r.baseSpeed * r.boostMultiplier;
    }

    r.s += dt * r.speed;
    if (r.s > 0.95) {
      r.state = 'idle';
      r.idleTime = 0;
      r.idleDuration = P.racerCooldown * (0.6 + Math.random() * 0.8);
      for (let j = 0; j < TL * 3; j++) r.trailCol[j] = 0;
      (r.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
      r.headSprite.material.opacity = 0;
      return;
    }

    const sp =
      t * P.flowSpeed * r.sm * shape.flowMultiplier +
      scrollFlow * r.sm;
    const rc = cRacer;

    for (let j = 0; j < TL; j++) {
      const ts = Math.max(0.005, r.s - j * 0.005);
      const j3 = j * 3;
      shape.writePoint(r.trailPos, j3, ts, r.lane, sp, P.wobbleAmount, r.wp, t);

      const fd = Math.pow(1 - j / TL, 2);
      const lf = Math.min(1, r.s / 0.1) * Math.min(1, (0.95 - r.s) / 0.1);
      const b = r.bb * P.racerBrightness * fd * lf;
      const emissive = j < 3 ? 1.3 : 1.0;
      const eP = entrRacer * emissive;
      r.trailCol[j3] = rc.r * b * eP;
      r.trailCol[j3 + 1] = rc.g * b * eP;
      r.trailCol[j3 + 2] = rc.b * b * eP;
    }

    const lf = Math.min(1, r.s / 0.1) * Math.min(1, (0.95 - r.s) / 0.1);
    r.headSprite.position.set(r.trailPos[0], r.trailPos[1], r.trailPos[2]);
    // Brighter glow during boost
    const boostGlow = r.boost > 0 ? 1 + (r.boostMultiplier - 1) * 0.8 : 1;
    r.headSprite.material.opacity = lf * 0.35 * entrRacer * boostGlow;
    r.headSprite.scale.set(0.35 * boostGlow, 0.35 * boostGlow, 1);
    (r.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (r.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  const racers: RacerData[] = [];
  for (let i = 0; i < P.racerCount; i++) {
    racers.push(createRacer(0));
    racers[i].idleDuration = 0.4 + i * 0.6;
  }

  // ══════════════════════════════════════════════════════════════
  // GLOW SPRITE
  // ══════════════════════════════════════════════════════════════

  const glowSpriteCanvas = document.createElement('canvas');
  glowSpriteCanvas.width = 64;
  glowSpriteCanvas.height = 64;
  const gx = glowSpriteCanvas.getContext('2d')!;
  const gr = gx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,170,70,0.25)');
  gr.addColorStop(0.15, 'rgba(255,90,20,0.08)');
  gr.addColorStop(0.4, 'rgba(120,30,0,0.01)');
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  gx.fillStyle = gr;
  gx.fillRect(0, 0, 64, 64);
  const glowSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(glowSpriteCanvas),
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  glowSprite.scale.set(2, 2.5, 1);
  glowSprite.position.set(0, 3.2, 0);
  scene.add(glowSprite);

  // ══════════════════════════════════════════════════════════════
  // RENDER LOOP
  // ══════════════════════════════════════════════════════════════

  const timer = new THREE.Timer();
  timer.connect(document);
  let frameCount = 0;

  // Entrance phases
  const ENT = P.entrance;
  let entrStrand = 0;
  let entrDot = 0;
  let entrGlow = 0;
  let entrRacer = 0;

  // Strand update throttle (30fps)
  let strandAccum = 0;
  const STRAND_DT = 1 / 30;

  function animate() {
    timer.update();
    const t = timer.getElapsed();
    const dt = Math.min(timer.getDelta(), 0.04);

    // Staged entrance
    entrStrand = entranceRamp(t, ENT.strandStart, ENT.strandEnd);
    entrDot = entranceRamp(t, ENT.dotStart, ENT.dotEnd);
    entrGlow = entranceRamp(t, ENT.glowStart, ENT.glowEnd);
    entrRacer = entranceRamp(t, ENT.racerStart, ENT.racerEnd);

    // Strand update (throttled to ~30fps)
    strandAccum += dt;
    if (strandAccum >= STRAND_DT) {
      strandAccum -= STRAND_DT;
      for (const s of strands) updateStrand(s, t);
      strandPosAttr.needsUpdate = true;
      strandColAttr.needsUpdate = true;
    }

    // Ripple spring physics
    if (rippleActive) updateRipples(dt);

    // Dots
    const ds = P.dotSize;
    for (let i = 0; i < ND; i++) {
      const d = dotInfo[i];
      // Use the bound strand's sm and wp so the dot stays exactly on the line
      const boundStrand = strands[d.strandIdx];
      const sp =
        t * P.flowSpeed * boundStrand.sm * shape.flowMultiplier +
        scrollFlow * boundStrand.sm;
      const i3 = i * 3;
      shape.writePoint(dotWorldPos, i3, d.s, d.lane, sp, P.wobbleAmount, boundStrand.wp, t);

      // ── Collection state update ───────────────────────────
      if (dotCollected[i] > 0) {
        dotCollected[i] += dt;
        const elapsed = dotCollected[i];
        if (elapsed < PICKUP.fadeDuration) {
          // Dissolve phase: smooth ease-out fade
          const progress = elapsed / PICKUP.fadeDuration;
          const ease = progress * progress; // accelerating fade
          // Scale: subtle bump that shrinks to 0
          dotCollectScale[i] = (1 + (PICKUP.popScale - 1) * (1 - progress)) * (1 - ease);
          // Flash: bright glow that fades out smoothly
          dotFlash[i] = PICKUP.flashBrightness * (1 - ease) * (1 - ease);
        } else {
          // Fully dissolved — invisible until respawn
          dotCollectScale[i] = 0;
          dotFlash[i] = 0;
        }
        // Respawn after cooldown
        if (elapsed > PICKUP.respawnTime) {
          dotCollected[i] = 0;
          dotCollectScale[i] = 1;
          dotFlash[i] = 0;
        }
      }

      const fx = dotWorldPos[i3] + ripDisp[i3];
      const fy = dotWorldPos[i3 + 1] + ripDisp[i3 + 1];
      const fz = dotWorldPos[i3 + 2] + ripDisp[i3 + 2];
      const collectS = dotCollectScale[i];
      const rs = ds * ripScale[i] * collectS;
      _mat4.makeScale(rs, rs, rs);
      _mat4.setPosition(fx, fy, fz);
      dotMesh.setMatrixAt(i, _mat4);

      const pulse = 0.08 + 0.92 * Math.pow(Math.max(0, Math.sin(t * d.ps + d.pt)), 2.5);
      const rippleBright = ripScale[i] > 1.02 ? 1 + (ripScale[i] - 1) * 0.5 : 1;
      const flash = 1 + dotFlash[i]; // bright flash on collection
      const b = d.bb * pulse * P.dotBrightness * P.dotEmissive * rippleBright * entrDot * flash * collectS;
      dotColors[i3] = cDot.r * b;
      dotColors[i3 + 1] = cDot.g * b;
      dotColors[i3 + 2] = cDot.b * b;
    }
    dotMesh.instanceMatrix.needsUpdate = true;
    (dotMesh.instanceColor as THREE.InstancedBufferAttribute).needsUpdate = true;
    dotMat.opacity = 0.9 * entrDot;

    // Racers
    frameCount++;
    for (const r of racers) updateRacer(r, t, dt);
    if (frameCount % 2 === 0) checkRacerTriggers(t);
    updateConstellations(t);

    // Glow sprite
    glowSprite.material.color.setRGB(cGlow.r, cGlow.g, cGlow.b);
    glowSprite.material.opacity =
      P.glowIntensity * (0.8 + 0.2 * Math.sin(t * 0.5)) * entrGlow;
    glowSprite.position.y = shape.getHeight(P.glowPosition);
    glowSprite.scale.set(P.glowScale, P.glowScale * 1.3, 1);

    renderer.render(scene, camera);
  }

  // ── Resize observer ──────────────────────────────────────────
  const ro = new ResizeObserver(() => {
    const { w, h } = getSize();
    if (w === 0 || h === 0) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  });
  ro.observe(canvas);

  // ── Start rendering ──────────────────────────────────────────
  renderer.setAnimationLoop(animate);

  // ── Visibility-based pause ───────────────────────────────────
  let running = true;
  const visObs = new IntersectionObserver(
    ([entry]) => {
      if (entry.isIntersecting) {
        if (!running) {
          running = true;
          renderer.setAnimationLoop(animate);
        }
      } else {
        if (running) {
          running = false;
          renderer.setAnimationLoop(null);
        }
      }
    },
    { rootMargin: '200px' },
  );
  visObs.observe(canvas);

  // ── Dispose ──────────────────────────────────────────────────
  function dispose() {
    renderer.setAnimationLoop(null);
    running = false;
    visObs.disconnect();
    ro.disconnect();
    timer.dispose();

    strandGeo.dispose();
    strandMat.dispose();
    dotGeo.dispose();
    dotMat.dispose();
    dotMesh.dispose();
    conGeo.dispose();

    for (const r of racers) {
      r.geo.dispose();
      r.lineMaterial.dispose();
      r.headSprite.material.map?.dispose();
      r.headSprite.material.dispose();
    }
    racerGlowTex.dispose();
    glowSprite.material.map?.dispose();
    glowSprite.material.dispose();

    renderer.dispose();
  }

  return {
    setProgress: applyScrollProgress,
    reset: () => applyScrollProgress(0),
    dispose,
  };
}
