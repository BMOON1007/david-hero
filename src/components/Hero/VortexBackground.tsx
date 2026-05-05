import { useEffect, useRef } from "react";
import {
	createPathBackground,
	createVortexShape,
	type CameraKeyframe,
	type PathBackgroundInstance,
} from "../../lib/pathBackground";
import styles from "./VortexBackground.module.css";

/**
 * Hero-section vortex background — WebGL/three.js path-background driven
 * by Hero.tsx via `window.motionVortex.setProgress(0..1)`.
 *
 * Direct React port of `apps/www/src/components/VortexBackground.astro` —
 * structurally identical, just wrapped in a useEffect so it tears down
 * cleanly with the rest of the React tree (no need for an
 * `astro:before-swap` listener).
 */

interface MotionVortexAPI {
	setProgress: (progress: number) => void;
	reset: () => void;
}
declare global {
	interface Window {
		motionVortex?: MotionVortexAPI;
	}
}

const cameraKeyframes: CameraKeyframe[] = [
	{ p: 0.0, pos: [3.4, 4.4, 10.0], look: [0.0, 5.0, 0.0] },
	{ p: 0.3, pos: [3.0, 13.0, 6.0], look: [0.0, 2.0, 0.0] },
	{ p: 0.6, pos: [0.15, 15.0, 0.15], look: [0.0, 0.0, 0.0] },
	{ p: 1.0, pos: [0.15, 0.0, 0.15], look: [0.0, -22.0, 0.0] },
];

export default function VortexBackground() {
	const canvasRef = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;

		let cancelled = false;
		let instance: PathBackgroundInstance | null = null;

		const shape = createVortexShape({
			approachR: 15,
			waistR: 0.5,
			crownR: 5,
			maxY: 10,
			totalRotations: 5,
			waistPosition: 0.5,
		});

		createPathBackground(canvas, {
			shape,
			cameraKeyframes,
			scrollFlowScale: Math.PI * 3,
			config: {
				strandCount: 80,
				strandSegments: 400,
				strandBrightness: 0.5,
				strandOpacity: 0.5,
				strandColor: "#349fe9",
				uniformStrands: true,
				wobbleAmount: 0.008,
				dotCount: 2500,
				dotSize: 0.01,
				dotBrightness: 1,
				dotEmissive: 2.1,
				dotColor: "#ffffff",
				racerCount: 5,
				racerSpeed: 0.03,
				racerBrightness: 0.8,
				racerCooldown: 5,
				racerTailLength: 18,
				racerColor: "#e956e7",
				connectionDist: 3,
				connectionOpacity: 0.63,
				connectionColor: "#24bdbe",
				triggerRadius: 0.25,
				maxNeighbors: 1,
				burstHold: 3,
				burstShrink: 2.2,
				burstCooldown: 2.5,
				rippleRadius: 2,
				rippleStrength: 0.5,
				flowSpeed: 0.035,
				glowIntensity: 0.2,
				glowScale: 5,
				glowColor: "#ffffff",
				glowPosition: 0.5,
				cameraFov: 67,
				cameraPosition: [3.4, 4.4, 10],
				cameraLookAt: [0, 5, 0],
			},
		})
			.then((res) => {
				if (cancelled) {
					res.dispose();
					return;
				}
				instance = res;
				window.motionVortex = {
					setProgress: instance.setProgress,
					reset: instance.reset,
				};
			})
			.catch((err) => {
				// eslint-disable-next-line no-console
				console.error("VortexBackground: setup failed", err);
			});

		return () => {
			cancelled = true;
			instance?.dispose();
			instance = null;
			if (window.motionVortex) {
				window.motionVortex = undefined;
			}
		};
	}, []);

	return (
		<div id="vortex-bg" className={styles.bg}>
			<canvas id="vortex-canvas" ref={canvasRef} className={styles.canvas} />
			<div className={`${styles.fade} ${styles.fadeBottom}`} />
			<div className={`${styles.fade} ${styles.fadeLeft}`} />
			<div className={`${styles.fade} ${styles.fadeRight}`} />
		</div>
	);
}
