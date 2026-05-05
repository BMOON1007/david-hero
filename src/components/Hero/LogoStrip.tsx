import { useEffect, useRef } from 'react';
import { Motion, type Timeline } from '@motion.page/sdk';
import styles from './LogoStrip.module.css';

interface LogoItem {
	name: string;
	src: string;
}

const logos: LogoItem[] = [
	{ name: 'WordPress', src: '/logos/wordpress.svg' },
	{ name: 'Webflow', src: '/logos/webflow.svg' },
	{ name: 'Shopify', src: '/logos/shopify.svg' },
	{ name: 'React', src: '/logos/react.svg' },
	{ name: 'Vue', src: '/logos/vue.svg' },
	{ name: 'Astro', src: '/logos/astro.svg' },
	{ name: 'Elementor', src: '/logos/elementor.svg' },
	{ name: 'Oxygen', src: '/logos/oxygen.svg' },
	{ name: 'Bricks', src: '/logos/bricks.svg' },
	{ name: 'Wix', src: '/logos/wix.svg' },
	{ name: 'HTML5', src: '/logos/html5.svg' },
	{ name: 'Claude', src: '/logos/claude.svg' },
	{ name: 'Next.js', src: '/logos/nextjs.svg' },
	{ name: 'Svelte', src: '/logos/svelte.svg' },
	{ name: 'Tailwind', src: '/logos/tailwind.svg' },
	{ name: 'Nuxt', src: '/logos/nuxt.svg' },
	{ name: 'Angular', src: '/logos/angular.svg' },
	{ name: 'Framer', src: '/logos/framer.svg' },
	{ name: 'Squarespace', src: '/logos/squarespace.svg' },
];

/** Minimum scale at the very edge of the track (0 = invisible, 1 = no effect). */
const EDGE_SCALE_MIN = 0.4;
/** Distance from center (0–1) at which scaling begins. 0.3 = starts at 30% from center. */
const EDGE_SCALE_START = 0.3;

export default function LogoStrip() {
	const sectionRef = useRef<HTMLElement>(null);
	const sliderRef = useRef<HTMLDivElement>(null);
	const trackRef = useRef<HTMLDivElement>(null);
	const marqueeRef = useRef<Timeline | null>(null);
	const timeScaleRafRef = useRef<number | null>(null);
	const targetTimeScaleRef = useRef<number>(1);
	const labelTimelinesRef = useRef<Map<number, Timeline>>(new Map());
	const edgeScaleRafRef = useRef<number | null>(null);
	const isVisibleRef = useRef<boolean>(false);

	useEffect(() => {
		const section = sectionRef.current;
		const slider = sliderRef.current;
		const track = trackRef.current;
		if (!section || !slider || !track) return;

		// Animate the slider to move left by exactly half its width (one full set of logos)
		// Since we render [...logos, ...logos], moving -50% creates a seamless loop
		marqueeRef.current = Motion('logo-marquee', slider, {
			to: { x: '-50%' },
			duration: 40,
			ease: 'none',
			repeat: -1,
		});

		// Create label timelines without .onHover() — the logos move continuously inside
		// the marquee so frozen-rect hit-testing would become stale immediately.
		// Native mouseenter/mouseleave on the React spans drive play/reverse instead.
		const logoElements = slider.querySelectorAll('[data-logo]');
		const tls = new Map<number, Timeline>();
		logoElements.forEach((logo, i) => {
			const label = logo.querySelector('[data-logo-label]');
			if (!label) return;
			tls.set(
				i,
				Motion(`logo-label-${i}`, label, {
					split: 'chars',
					from: { opacity: 0, x: 8 },
					stagger: 0.025,
					duration: 0.3,
					ease: 'power2.out',
				}),
			);
		});
		labelTimelinesRef.current = tls;

		// ── Edge-scale rAF loop ─────────────────────────────────────────────
		// Continuously reads each logo's screen position and scales logos down
		// as they approach the track edges, creating a 3D carousel feel.
		// Uses the CSS `scale` property (not `transform`) to avoid conflicts with
		// the Motion SDK's TransformCache which manages `style.transform`.
		// Throttled to run every 3rd frame to reduce layout recalc overhead
		// (38 getBoundingClientRect calls per update).
		const logoImgs = Array.from(
			slider.querySelectorAll('[data-logo] img'),
		) as HTMLElement[];
		let edgeScaleFrameCount = 0;

		function updateEdgeScale() {
			edgeScaleRafRef.current = requestAnimationFrame(updateEdgeScale);

			// Only compute rects every 3rd frame (~20fps) — still smooth, 66% fewer layout reads
			edgeScaleFrameCount++;
			if (edgeScaleFrameCount % 3 !== 0) return;

			const trackRect = track!.getBoundingClientRect();
			const trackCenter = trackRect.left + trackRect.width / 2;
			const halfWidth = trackRect.width / 2;

			for (const img of logoImgs) {
				const imgRect = img.getBoundingClientRect();
				const imgCenter = imgRect.left + imgRect.width / 2;
				// 0 at center, 1 at edge
				const distFromCenter = Math.abs(imgCenter - trackCenter) / halfWidth;
				// Remap so scaling begins at EDGE_SCALE_START (e.g. 30% from center)
				// and reaches minimum at the edge. Logos closer than START stay at scale 1.
				const t = Math.min(
					Math.max((distFromCenter - EDGE_SCALE_START) / (1 - EDGE_SCALE_START), 0),
					1,
				);
				// Smooth easing curve (ease-in-out) for natural falloff
				const eased = t * t * (3 - 2 * t); // smoothstep
				const scale = 1 - eased * (1 - EDGE_SCALE_MIN);
				img.style.scale = `${scale}`;
			}
		}

		function startEdgeScaleLoop() {
			if (edgeScaleRafRef.current === null) {
				edgeScaleRafRef.current = requestAnimationFrame(updateEdgeScale);
			}
		}

		function stopEdgeScaleLoop() {
			if (edgeScaleRafRef.current !== null) {
				cancelAnimationFrame(edgeScaleRafRef.current);
				edgeScaleRafRef.current = null;
			}
		}

		// ── Visibility observer ─────────────────────────────────────────────
		// Pause the marquee animation and edge-scale rAF loop when the section
		// is out of the viewport to avoid unnecessary CPU/GPU work.
		const observer = new IntersectionObserver(
			([entry]) => {
				isVisibleRef.current = entry.isIntersecting;
				if (entry.isIntersecting) {
					marqueeRef.current?.play();
					startEdgeScaleLoop();
				} else {
					marqueeRef.current?.pause();
					stopEdgeScaleLoop();
				}
			},
			{ threshold: 0 },
		);
		observer.observe(section);

		return () => {
			observer.disconnect();
			if (timeScaleRafRef.current !== null) {
				cancelAnimationFrame(timeScaleRafRef.current);
				timeScaleRafRef.current = null;
			}
			stopEdgeScaleLoop();
			Motion.kill('logo-marquee');
			for (let i = 0; i < logos.length * 2; i++) {
				Motion.kill(`logo-label-${i}`);
			}
		};
	}, []);

	// Smoothly lerp the marquee timeScale toward a target value using rAF
	function smoothTimeScale(target: number) {
		if (!isVisibleRef.current) return;
		if (timeScaleRafRef.current !== null) {
			cancelAnimationFrame(timeScaleRafRef.current);
			timeScaleRafRef.current = null;
		}
		targetTimeScaleRef.current = target;

		function step() {
			const tl = marqueeRef.current;
			if (!tl || !isVisibleRef.current) {
				timeScaleRafRef.current = null;
				return;
			}
			const current = tl.timeScale();
			const goal = targetTimeScaleRef.current;
			const diff = goal - current;

			if (Math.abs(diff) < 0.005) {
				tl.timeScale(goal);
				timeScaleRafRef.current = null;
				return;
			}

			tl.timeScale(current + diff * 0.1);
			timeScaleRafRef.current = requestAnimationFrame(step);
		}

		timeScaleRafRef.current = requestAnimationFrame(step);
	}

	function handleTrackMouseEnter() {
		smoothTimeScale(0.5);
	}

	function handleTrackMouseLeave() {
		smoothTimeScale(1);
	}

	return (
		<section ref={sectionRef} className={`section ${styles.section}`}>
			<div className={styles.inner}>
				<p className={styles.label}>
					Trusted by 10,000+ design engineers — works with every platform you already use
				</p>
				<div
					ref={trackRef}
					className={styles.track}
					onMouseEnter={handleTrackMouseEnter}
					onMouseLeave={handleTrackMouseLeave}
				>
					<div ref={sliderRef} className={styles.slider}>
						{[...logos, ...logos].map((logo, i) => (
							<span
								key={i}
								className={styles.logo}
								data-logo=""
								onMouseEnter={() => labelTimelinesRef.current.get(i)?.play()}
								onMouseLeave={() => labelTimelinesRef.current.get(i)?.reverse()}
							>
								<img src={logo.src} alt={logo.name} loading="lazy" />
								<span
									data-logo-label=""
									className={styles.logoLabel}
									aria-hidden="true"
								>
									{logo.name}
								</span>
							</span>
						))}
					</div>
				</div>
			</div>
		</section>
	);
}
