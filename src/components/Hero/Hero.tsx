import { useRef, useEffect, useState, useCallback } from 'react';
import { Motion, type AnimationEntry } from '@motion.page/sdk';
import { ArrowRightIcon } from '../../icons/ArrowRight';
import PinProgressBar, { type PinProgressBarHandle } from '../PinProgressBar/PinProgressBar';
import LogoStrip from './LogoStrip';
import styles from './Hero.module.css';

/**
 * Standalone shim for the conversion-event tracker. The live site posts
 * to PostHog; here we just no-op so the CTA click handler signature is
 * unchanged. Plug in your own analytics if you need it.
 */
const conversionEvents = {
	ctaClicked: (_label: string) => {},
};

/* ── Announcement liquid glass SVG filter ─────────────────────────────────── */

/** Target displacement & blur when the filter is fully active */
const ANNOUNCEMENT_DISPLACEMENT = 18;
const ANNOUNCEMENT_BLUR = 2;

/**
 * Same displacement + blur pipeline as Nav's `#liquid-glass`. Starts as a
 * no-op (scale=0, stdDeviation=0) so the backdrop-filter can be permanently
 * on the wrapper without showing anything before the entrance animation.
 * JS ramps the attributes up during entrance via refs — same pattern as Nav.
 */
function AnnouncementGlassFilter({ displacementRef, blurRef }: {
	displacementRef: React.RefObject<SVGFEDisplacementMapElement | null>;
	blurRef: React.RefObject<SVGFEGaussianBlurElement | null>;
}) {
	return (
		<svg
			style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}
			aria-hidden="true"
		>
			<defs>
				<filter id="announcement-glass" x="-10%" y="-10%" width="120%" height="120%" colorInterpolationFilters="sRGB">
					{/* Static fractal noise — same seed & frequency as Nav for visual consistency */}
					<feTurbulence
						type="fractalNoise"
						baseFrequency="0.012 0.010"
						numOctaves="3"
						seed="7"
						result="noise"
					/>
					{/* Displacement — starts at 0 (no-op), ramped up by JS during entrance */}
					<feDisplacementMap
						ref={displacementRef}
						in="SourceGraphic"
						in2="noise"
						scale="0"
						xChannelSelector="R"
						yChannelSelector="G"
						result="displaced"
					/>
					{/* Blur — starts at 0 (no-op), ramped up by JS during entrance */}
					<feGaussianBlur ref={blurRef} in="displaced" stdDeviation="0" />
				</filter>
			</defs>
		</svg>
	);
}

/**
 * Hero motion-scene scrub API — implemented inside `MotionBackground.tsx`.
 * Hero.tsx drives `setProgress(0..1)` from a pinned Motion SDK timeline.
 * `undefined` on `window` before the React tree mounts, so all callers
 * optional-chain through it.
 *
 * NOTE: `window.motionVortex` is kept as a back-compat alias by
 * MotionBackground.tsx — both globals point at the same API.
 */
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


/** Lightweight Wistia embed — injects scripts on mount */
function WistiaEmbed({ mediaId }: { mediaId: string }) {
	const loaded = useRef(false);
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		setMounted(true);
		if (loaded.current) return;
		loaded.current = true;

		if (!document.querySelector('script[src*="fast.wistia.com/player.js"]')) {
			const s = document.createElement('script');
			s.src = 'https://fast.wistia.com/player.js';
			s.async = true;
			document.head.appendChild(s);
		}
		if (!document.querySelector(`script[src*="${mediaId}"]`)) {
			const s = document.createElement('script');
			s.src = `https://fast.wistia.com/embed/${mediaId}.js`;
			s.async = true;
			s.type = 'module';
			document.head.appendChild(s);
		}
	}, [mediaId]);

	if (!mounted) return null;

	return (
		// @ts-expect-error — wistia-player is a web component custom element
		<wistia-player media-id={mediaId} aspect="1.7777777777777777" />
	);
}

export default function Hero() {
	const sectionRef = useRef<HTMLElement>(null);
	const announcementRef = useRef<HTMLAnchorElement>(null);
	const announcementWrapRef = useRef<HTMLDivElement>(null);
	const announcementDispRef = useRef<SVGFEDisplacementMapElement>(null);
	const announcementBlurRef = useRef<SVGFEGaussianBlurElement>(null);
	const titleWrapRef = useRef<HTMLDivElement>(null);
	const titleRef = useRef<HTMLHeadingElement>(null);
	const subtitleWrapRef = useRef<HTMLDivElement>(null);
	const subtitleRef = useRef<HTMLParagraphElement>(null);
	const actionsWrapRef = useRef<HTMLDivElement>(null);
	const actionsRef = useRef<HTMLDivElement>(null);
	const videoShowcaseRef = useRef<HTMLDivElement>(null);
	const logoStripWrapRef = useRef<HTMLDivElement>(null);
	const pinProgressRef = useRef<PinProgressBarHandle>(null);
	// ─── Entrance animation — cinematic page-load reveal ───────────────────
	// Elements start invisible and animate in with staggered timing.
	// Title uses split-text for a word-by-word reveal. Sequenced to sync
	// with the staged vortex build-up in VortexBackground.astro:
	//   Vortex strands draw 0–2s, dots 1.2–3s, glow 2–3.8s, racers 3–5s.
	//   Hero text lands during the dot phase so the background is established.
	useEffect(() => {
		const entries: AnimationEntry[] = [];
		const add = (target: Element | null, config: Omit<AnimationEntry, 'target'>) => {
			if (target) entries.push({ ...config, target } as AnimationEntry);
		};

		// Announcement bar — subtle slide up + fade (during dot shimmer)
		// Explicit `to` needed: CSS has opacity:0 for FOUC prevention, so the
		// SDK would read it as the endpoint without an explicit override.
		// NOTE: No CSS `filter` here — it breaks `backdrop-filter: url(#...)`
		// on the same element by creating a new compositing context.
		// The SVG filter starts as a no-op (scale=0, blur=0). `onUpdate` ramps
		// both attributes in sync with the fade-in — same pattern as Nav's
		// liquid glass. This avoids the backdrop distortion being visible
		// before the announcement content fades in.
		add(announcementRef.current, {
			from: { opacity: 0, y: 20 },
			to: { opacity: 1, y: 0 },
			duration: 0.7,
			position: 1.2,
			ease: 'power2.out',
			onUpdate: (progress: number) => {
				const dispEl = announcementDispRef.current;
				if (dispEl) {
					dispEl.setAttribute('scale', String(progress * ANNOUNCEMENT_DISPLACEMENT));
				}
				const blurEl = announcementBlurRef.current;
				if (blurEl) {
					blurEl.setAttribute('stdDeviation', String(progress * ANNOUNCEMENT_BLUR));
				}
			},
		});

		// NOTE: Title + subtitle are NOT animated in on page load any more —
		// they're owned by section 1 of the pinned scroll timeline, which
		// fades them in/out via the scrub onUpdate below. The CSS FOUC rules
		// keep them at opacity 0 until then. CTAs remain part of the page-
		// load entrance because they're visible across all sections.

		// CTA buttons — slide up + scale
		add(actionsRef.current, {
			from: { opacity: 0, y: 25, scale: 0.95 },
			to: { opacity: 1, y: 0, scale: 1 },
			duration: 0.6,
			position: 2.6,
			ease: 'power2.out',
		});

		Motion('hero-entrance', entries).onPageLoad();

		return () => {
			Motion.kill('hero-entrance');
		};
	}, []);

	// ─── Pinned motion-scene scrub timeline ────────────────────────────────
	// Builds a single Motion SDK timeline with:
	//   • Text exits (announcement → title → subtitle → CTAs) staggered across
	//     0–0.18 so the hero copy clears the stage before the M-o-t-i-o-n-.
	//     letters take centre frame.
	//   • A full-span entry whose onUpdate drives the motion-scene scrub via
	//     `window.motionScene.setProgress(progress)`. The MotionScene reads
	//     this to advance through its two phases:
	//       0.00–0.28  Section 0 (horizontal lineup, cursor + repulsor)
	//       0.28–0.45  Pitch to top-down
	//       0.45–0.62  Section 1 (rotating ring + "page" label)
	//       0.62–0.78  Pitch back to front
	//       0.78–1.00  Letters drift down to clear the video stage
	//   • Wistia video reveal (0.78–1.0) — scales + fades in at the centre of
	//     the pinned viewport once the two animation sections have played out.
	// The section is pinned for 200svh of scroll via `.onScroll({ pin, scrub })`.
	useEffect(() => {
		const section = sectionRef.current;
		if (!section) return;

		// The pinned element is the `#hero-wrapper` div in index.astro, which
		// contains *both* the VortexBackground canvas and the hero section.
		// Pinning the wrapper keeps the vortex and hero text locked together
		// during the scrub — pinning the section alone would let the vortex
		// scroll away (it's a sibling, not a child).
		const wrapper = document.getElementById('hero-wrapper');
		if (!wrapper) return;

		const entries: AnimationEntry[] = [];
		const add = (target: Element | null, config: Omit<AnimationEntry, 'target'>) => {
			if (target) entries.push({ ...config, target } as AnimationEntry);
		};

		// Text exits — staggered fade + drift up + blur for a cinematic dissolve.
		// Positions are slightly offset so the eye reads them as a sequence.
		// Scroll exit targets use wrapper divs to avoid conflicting with
		// the entrance timeline, which targets the inner elements directly.
		// Without separation, _restoreInitialValues() on scroll-back would
		// overwrite the entrance animation's final state with opacity:0.
		// backdrop-filter lives on the wrapper (same element), so animating
		// opacity here is safe — only ANCESTOR opacity breaks backdrop-filter.
		add(announcementWrapRef.current, {
			to: { opacity: 0, y: -30 },
			duration: 0.22,
			position: 0,
			ease: 'power2.in',
		});
		// Title + subtitle do NOT scroll-exit any more — they're driven by the
		// scrub onUpdate below, which fades them IN during section 1 and OUT
		// when we leave it. (They start at CSS opacity: 0 and never get an
		// entrance animation.)
		// CTAs stay visible across both sections (the user wanted the same
		// buttons sitting at the bottom in section 0 *and* section 1) and
		// only fade out at the very end of the pin, when the video card
		// rises into the centre and would otherwise overlap them.
		add(actionsWrapRef.current, {
			to: { opacity: 0, y: -20, scale: 0.94 },
			duration: 0.18,
			position: 0.78,
			ease: 'power2.in',
		});

		// Full-span motion-scene driver — no-op on the element itself, only
		// `onUpdate` does work. We use an opacity 1→1 tween so the SDK keeps
		// firing `onUpdate` across the entire timeline without touching any
		// styles. `onUpdate` also flips the video showcase's pointer-events
		// once the reveal is mostly complete, letting the user click through
		// to Wistia.
		add(wrapper, {
			to: { opacity: 1 },
			duration: 1,
			position: 0,
			onUpdate: (progress: number) => {
				window.motionScene?.setProgress(progress);
				const video = videoShowcaseRef.current;
				if (video) {
					// Match the video-reveal entry (position: 0.78, duration:
					// 0.18); halfway through the fade is when the card is
					// visually engaging enough to be the click target.
					video.style.pointerEvents = progress > 0.88 ? 'auto' : 'none';
				}

				// Title + subtitle visibility — owned by section 1 of the
				// pinned timeline. Retuned for the new ONE-WAY morph in
				// MotionBackground (the ring no longer returns to the
				// lineup before the exit phase):
				//   • Lineup → ring morph: progress 0.26 → 0.48
				//   • Ring stable + headline visible: 0.48 → 0.78
				//   • Letters drift down + video reveals: 0.78 → 0.95
				// Headline fades IN over 0.40 → 0.52 (lands as the last
				// staggered glyph arrives in the ring), holds steady
				// through 0.52 → 0.74, fades OUT over 0.74 → 0.78 so the
				// column is fully cleared the instant the ring starts
				// drifting toward the video reveal. The 32px translateX
				// gives the column a deliberate "glides in from the
				// right" entrance instead of a flat fade.
				let textOpacity = 0;
				if (progress >= 0.40 && progress < 0.52) {
					const t = (progress - 0.40) / 0.12;
					textOpacity = t * t * (3 - 2 * t); // smoothstep
				} else if (progress >= 0.52 && progress < 0.74) {
					textOpacity = 1;
				} else if (progress >= 0.74 && progress < 0.78) {
					const t = 1 - (progress - 0.74) / 0.04;
					textOpacity = t * t * (3 - 2 * t); // smoothstep
				}
				// Slide-in offset — column glides 28px from the right as it
				// fades in. At full opacity the offset is 0; at 0 opacity
				// the column sits 28px to the right of its final spot. We
				// apply it on the inner h1/p elements (same elements as
				// opacity, simpler to keep the FOUC override on one node).
				const slideX = (1 - textOpacity) * 32;
				const titleEl = titleRef.current;
				const subEl = subtitleRef.current;
				if (titleEl) {
					titleEl.style.opacity = String(textOpacity);
					titleEl.style.transform = `translateX(${slideX}px)`;
				}
				if (subEl) {
					subEl.style.opacity = String(textOpacity);
					subEl.style.transform = `translateX(${slideX * 1.25}px)`;
				}

				// Trigger logo strip entrance when the pin is nearly complete.
				// Play near the end, reverse if user scrolls back up.
				const logoTl = Motion.get('logo-strip-entrance');
				if (logoTl) {
					if (progress >= 0.95) {
						logoTl.play();
					} else {
						logoTl.reverse();
					}
				}
				// Drive pin progress bar — show when pin is active, hide at edges
				const bar = pinProgressRef.current;
				if (bar) {
					bar.setProgress(progress);
					if (progress > 0.02 && progress < 0.98) {
						bar.show();
					} else {
						bar.hide();
					}
				}
			},
		});

		// Video reveal — rises into the center of the viewport with a dramatic
		// scale-up (0 → 1). Pushed to the tail of the timeline (0.78 → 0.96)
		// so the two motion-scene phases (front lineup + top-down ring) finish
		// before the Wistia card lands. Both `from` and `to` are explicit
		// because `.videoShowcase` has `opacity: 0` in CSS to prevent a flash
		// of the full-size card before hydration — if we omitted `to`, the SDK
		// would infer it from current CSS (opacity 0) and the reveal would be
		// a no-op.
		add(videoShowcaseRef.current, {
			from: { opacity: 0, scale: 0.4, y: 60 },
			to: { opacity: 1, scale: 1, y: 0 },
			duration: 0.18,
			position: 0.78,
			ease: 'power3.out',
		});

		Motion('hero-vortex-scrub', entries).onScroll({
			// Trigger + pin both resolve to `#hero-wrapper`. The SDK resolves
			// `pin: true` to the first animated element (our announcement <a>)
			// rather than the trigger, so we must pass the selector string
			// explicitly to pin the wrapper that holds the vortex + hero.
			target: wrapper,
			pin: '#hero-wrapper',
			scrub: 0.6,
			start: 'top top',
			end: '+=200%',
		});

		return () => {
			Motion.kill('hero-vortex-scrub');
			// Snap the motion scene back to its initial framing for any
			// consumers that re-mount Hero (e.g. Astro view transitions).
			window.motionScene?.reset();
		};
	}, []);

	// ─── Pin progress bar skip handlers ─────────────────────────────────────
	// During a pin, the pinned element is position:fixed so its
	// getBoundingClientRect() is relative to the viewport, not the document.
	// The SDK creates a spacer element (data-scrolltrigger-spacer) in the
	// original flow position. We use the spacer's rect for reliable positioning.
	const handleSkipToStart = useCallback(() => {
		// The spacer is the parent of the pinned element during a pin
		const wrapper = document.getElementById('hero-wrapper');
		const spacer = wrapper?.parentElement?.hasAttribute('data-scrolltrigger-spacer')
			? wrapper.parentElement
			: wrapper;
		if (!spacer) return;
		const top = spacer.getBoundingClientRect().top + window.scrollY;
		window.scrollTo({ top, behavior: 'smooth' });
	}, []);

	const handleSkipToEnd = useCallback(() => {
		const wrapper = document.getElementById('hero-wrapper');
		const spacer = wrapper?.parentElement?.hasAttribute('data-scrolltrigger-spacer')
			? wrapper.parentElement
			: wrapper;
		if (!spacer) return;
		// Spacer's bottom is the end of the pin range
		const bottom = spacer.getBoundingClientRect().bottom + window.scrollY + 10;
		window.scrollTo({ top: bottom, behavior: 'smooth' });
	}, []);

	// ─── Logo strip entrance — triggered by vortex pin completion ─────────
	// Created as a paused animation. The vortex scrub's onUpdate plays it
	// when progress >= 0.95 (pin nearly done) and reverses if scrolled back.
	useEffect(() => {
		const el = logoStripWrapRef.current;
		if (!el) return;

		Motion('logo-strip-entrance', el, {
			from: { opacity: 0, y: 40 },
			to: { opacity: 1, y: 0 },
			duration: 0.6,
			ease: 'power2.out',
		}).onPageLoad({ paused: true });

		return () => {
			Motion.kill('logo-strip-entrance');
		};
	}, []);

	return (
		<>
		{/* Pin progress bar — slides down from top during hero vortex pin.
		    Rendered outside the section so it isn't affected by the pin
		    transforms and stays fixed at the viewport top. */}
		<PinProgressBar
			ref={pinProgressRef}
			id="hero-pin-progress"
			label="Exploring"
			startLabel="Start"
			endLabel="Skip"
			onSkipToStart={handleSkipToStart}
			onSkipToEnd={handleSkipToEnd}
		/>
		<section ref={sectionRef} className={styles.hero}>
			<div className={styles.content}>
				{/* Each visible element is wrapped in a div that the scroll-exit
				    timeline targets. The entrance timeline targets the inner element.
				    This separation prevents _restoreInitialValues() on scroll-back
				    from overwriting the entrance animation's final state. */}

				{/* SVG filter for announcement liquid glass — starts as no-op,
				    ramped up by the entrance animation's onUpdate */}
				<AnnouncementGlassFilter displacementRef={announcementDispRef} blurRef={announcementBlurRef} />

				{/* Announcement bar — backdrop-filter lives on the wrapper (same element
				    as scroll-exit opacity). `opacity` on the SAME element as backdrop-filter
				    is fine; it's only ANCESTOR opacity that breaks backdrop-filter.
				    The SVG filter starts as a no-op so no distortion is visible before
				    the entrance animation fades the content in. */}
				<div ref={announcementWrapRef} className={styles.announcementWrap}>
					<a ref={announcementRef} href="/changelog" className={styles.announcement}>
						{/* Liquid glass overlay — tint + inset glow + edge depth */}
						<span className={styles.announcementGlass} />
						<span className="badge badge-purple">New</span>
						<span>Motion.page SDK is here — one function, zero dependencies</span>
						<span className={styles.announcementArrow}><ArrowRightIcon size={14} /></span>
					</a>
				</div>

				{/* Title + subtitle live in the middle row of a 3-row grid so
				    they sit at viewport centre — same place the rotating ring
				    in section 1 surrounds. They start hidden (CSS opacity:0)
				    and the pinned scrub timeline fades them in/out. */}
				<div className={styles.middleGroup}>
					<div ref={titleWrapRef}>
						<h1 ref={titleRef} className={`section-title ${styles.title}`}>
							<span className={styles.titleLine}>
								<span className="light">The</span> animation engine
							</span>
							<span className={styles.titleLine}>
								<span className="light">your site</span> deserves
							</span>
						</h1>
					</div>

					<div ref={subtitleWrapRef}>
						<p ref={subtitleRef} className={`subtitle ${styles.subtitle}`}>
							Visual builder meets lightweight SDK. Design scroll animations, page
							transitions, and interactive sequences — then ship production code
							with zero dependencies.
						</p>
					</div>
				</div>

				{/* CTAs — wrapper has the actionsWrap class so the .content grid
				    pins it to row 3 (bottom). Required because .middleGroup is
				    absolutely positioned, which removes it from grid auto-flow. */}
				<div ref={actionsWrapRef} className={styles.actionsWrap}>
					<div ref={actionsRef} className={styles.actions}>
						<a
							href="/checkout?plan=unlimited"
							className={`btn btn-primary btn-lg ${styles.ctaBtn}`}
							onClick={() => conversionEvents.ctaClicked('hero')}
						>
							Start animating
							<span className={styles.ctaArrow}><ArrowRightIcon size={16} /></span>
						</a>
						<a href="#demo" className="btn btn-ghost btn-lg">
							See it in action
						</a>
					</div>
				</div>
			</div>

			{/* Interface video showcase — centered over the hero viewport via the
			    anchor wrapper. Hidden by default; faded in by the pinned scroll
			    timeline once the vortex fly-through completes. */}
			<div className={styles.videoShowcaseAnchor}>
				<div ref={videoShowcaseRef} className={styles.videoShowcase}>
					<div className={`card card-dark ${styles.videoFrame}`}>
						<div className={styles.videoBar}>
							<div className={styles.videoDots}>
								<span />
								<span />
								<span />
							</div>
							<span className={styles.videoTitle}>Motion.page</span>
						</div>
						<div className={styles.videoWrap}>
							<WistiaEmbed mediaId="dwqpxjl4b6" />
						</div>
					</div>
				</div>

				{/* Logo strip — social proof, positioned below the video showcase.
				    Wrapped in a div for the scroll-timeline entrance animation. Starts
				    hidden (opacity: 0 via CSS) and fades in after the video reveal. */}
				<div ref={logoStripWrapRef} className={styles.logoStripWrap}>
					<LogoStrip />
				</div>
			</div>
		</section>
		</>
	);
}
