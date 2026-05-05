import { useRef, useEffect, useCallback, forwardRef, useImperativeHandle } from 'react';
import { Motion, type AnimationEntry } from '@motion.page/sdk';
import styles from './PinProgressBar.module.css';

/* ── Tiny inline SVG icons ────────────────────────────────────────────────
   Kept inline to avoid extra icon imports for two small arrows. */

function SkipBackIcon() {
	return (
		<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
			<path d="M7.5 9L4.5 6L7.5 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	);
}

function SkipEndIcon() {
	return (
		<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
			<path d="M4.5 3L7.5 6L4.5 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	);
}

/* ── Wavy line path ───────────────────────────────────────────────────────
   A smooth sine-wave curve used as both the background track and the
   progress fill. Progress is driven via stroke-dashoffset on the fill path.
   7 full waves across a 120×12 viewBox give a dense, organic feel.        */

const WAVE_SEGMENTS = 4;
const WAVE_PAD = 2;          // Inset so strokeLinecap="round" isn't clipped
const WAVE_INNER = 120;      // Usable wave width (between padding)
const WAVE_WIDTH = WAVE_INNER + WAVE_PAD * 2;  // Full viewBox width
const WAVE_HEIGHT = 12;
const WAVE_MID = WAVE_HEIGHT / 2;
const WAVE_AMP = 3.5;
const SEG_W = WAVE_INNER / WAVE_SEGMENTS;

/** Builds the wavy path `d` attribute — a smooth cubic-Bézier sine wave.
 *  Inset by WAVE_PAD on each side so round stroke caps aren't clipped. */
function buildWavePath(): string {
	let d = `M${WAVE_PAD},${WAVE_MID}`;
	for (let i = 0; i < WAVE_SEGMENTS; i++) {
		const x0 = WAVE_PAD + i * SEG_W;
		// Rise to peak
		d += ` C${x0 + SEG_W * 0.25},${WAVE_MID - WAVE_AMP} ${x0 + SEG_W * 0.25},${WAVE_MID - WAVE_AMP} ${x0 + SEG_W * 0.5},${WAVE_MID}`;
		// Fall to trough
		d += ` C${x0 + SEG_W * 0.75},${WAVE_MID + WAVE_AMP} ${x0 + SEG_W * 0.75},${WAVE_MID + WAVE_AMP} ${x0 + SEG_W},${WAVE_MID}`;
	}
	return d;
}

/** The wave path string — computed once, reused for both track and fill. */
const WAVE_D = buildWavePath();

/* ── Shared flip controller ──────────────────────────────────────────────
   All PinProgressBar instances coordinate through this singleton so only
   ONE flip timeline controls the nav pill's rotateX. When any bar wants
   to show, we play the shared flip; when all bars hide, we reverse it.
   This prevents multiple timelines fighting over the same element.        */

const SHARED_FLIP_NAME = 'pin-progress-shared-flip';

/** The ID of the currently visible progress bar (or null if none). */
let activeBarId: string | null = null;

/** Whether the shared flip timeline has been created. */
let flipInitialized = false;

/** Number of mounted PinProgressBar instances (for cleanup). */
let mountedCount = 0;

function initSharedFlip() {
	if (flipInitialized) return;

	const navPill = document.querySelector('[data-nav-pill]') as HTMLElement | null;
	if (!navPill) return;

	// Set up 3D context on nav pill — these are structural, not animated
	navPill.style.backfaceVisibility = 'hidden';
	navPill.style.transformStyle = 'preserve-3d';

	const entries: AnimationEntry[] = [
		// Nav pill: rotateX 0° → 180° (flip to back)
		{
			target: navPill,
			from: { rotateX: 0 },
			to: { rotateX: 180 },
			duration: 0.5,
			position: 0,
			ease: 'power2.inOut',
		},
	];

	const tl = Motion(SHARED_FLIP_NAME, entries);
	tl.onPageLoad({ paused: true });
	flipInitialized = true;
}

function destroySharedFlip() {
	Motion.kill(SHARED_FLIP_NAME);
	flipInitialized = false;

	const navPill = document.querySelector('[data-nav-pill]') as HTMLElement | null;
	if (navPill) {
		navPill.style.backfaceVisibility = '';
		navPill.style.transformStyle = '';
	}
}

/**
 * Show a specific progress bar by ID. Plays the shared flip if needed,
 * and hides any previously active bar's pill element.
 */
function showBar(id: string, pillEl: HTMLDivElement) {
	initSharedFlip();

	// If another bar is active, hide its pill visually (it will stay
	// rotated but we just hide it via CSS transform)
	if (activeBarId && activeBarId !== id) {
		// The previous bar's pill is already on the back face but we
		// need to make sure it's not visible. We do this by keeping it
		// at rotateX(-180deg) — its default CSS state.
		const prevPill = document.querySelector(`[data-pin-bar="${activeBarId}"]`) as HTMLElement | null;
		if (prevPill) {
			prevPill.style.transform = 'rotateX(-180deg)';
		}
	}

	const wasInactive = activeBarId === null;
	activeBarId = id;

	// Rotate this bar's pill to front (0°)
	pillEl.style.transform = 'rotateX(0deg)';

	// Play the shared flip to reveal the back face area
	if (wasInactive) {
		const tl = Motion.get(SHARED_FLIP_NAME);
		if (tl) tl.play();

		// Disable pointer events on the full-width <header> so the
		// progress bar buttons behind it are clickable.
		const header = document.querySelector('header') as HTMLElement | null;
		if (header) header.style.pointerEvents = 'none';
	}
}

/**
 * Hide a specific progress bar by ID. Only reverses the shared flip
 * if no other bar is active.
 */
function hideBar(id: string, pillEl: HTMLDivElement) {
	// Only act if this bar is the currently active one
	if (activeBarId !== id) return;

	activeBarId = null;

	// Rotate this bar's pill back to hidden
	pillEl.style.transform = 'rotateX(-180deg)';

	// No other bar is active — reverse the shared flip
	const tl = Motion.get(SHARED_FLIP_NAME);
	if (tl) tl.reverse();

	// Restore pointer events on the header after the flip completes
	const header = document.querySelector('header') as HTMLElement | null;
	if (header) {
		setTimeout(() => {
			// Only restore if still no bar is active (user might have
			// scrolled into another pin section during the timeout)
			if (activeBarId === null && header) {
				header.style.pointerEvents = '';
			}
		}, 600);
	}
}

/* ── Public API ───────────────────────────────────────────────────────────
   The parent component calls `setProgress(0..1)` from its scroll-driven
   timeline's `onUpdate` callback. `show()` and `hide()` coordinate with
   the shared flip controller to flip the nav pill, ensuring only one
   progress bar is visible at a time.                                      */

export interface PinProgressBarHandle {
	/** Update the progress bar fill (0 → 1). Call from onUpdate. */
	setProgress: (progress: number) => void;
	/** Flip the nav pill to reveal this progress bar. */
	show: () => void;
	/** Flip back to show the nav pill (only if this bar is active). */
	hide: () => void;
}

export interface PinProgressBarProps {
	/** Text label displayed next to the progress bar. */
	label?: string;
	/** Label for the "back to start" button. */
	startLabel?: string;
	/** Label for the "skip to end" button. */
	endLabel?: string;
	/** Called when the user clicks "back to start". */
	onSkipToStart?: () => void;
	/** Called when the user clicks "skip to end". */
	onSkipToEnd?: () => void;
	/** Unique ID for this instance. */
	id?: string;
}

const PinProgressBar = forwardRef<PinProgressBarHandle, PinProgressBarProps>(function PinProgressBar({
	label = 'Exploring',
	startLabel = 'Start',
	endLabel = 'Skip',
	onSkipToStart,
	onSkipToEnd,
	id = 'pin-progress',
}, ref) {
	const pillRef = useRef<HTMLDivElement>(null);
	const fillPathRef = useRef<SVGPathElement>(null);
	const pathLengthRef = useRef<number>(0);
	const isVisibleRef = useRef(false);

	// ── Mount / unmount tracking for shared flip cleanup ─────────────────
	useEffect(() => {
		mountedCount++;
		return () => {
			mountedCount--;

			// If this bar was active when unmounting, clean up
			if (activeBarId === id) {
				activeBarId = null;
				const header = document.querySelector('header') as HTMLElement | null;
				if (header) header.style.pointerEvents = '';
			}

			// Last bar unmounting — tear down the shared flip
			if (mountedCount === 0) {
				destroySharedFlip();
			}
		};
	}, [id]);

	// Imperative API
	const show = useCallback(() => {
		if (isVisibleRef.current) return;
		isVisibleRef.current = true;

		const pill = pillRef.current;
		if (pill) showBar(id, pill);
	}, [id]);

	const hide = useCallback(() => {
		if (!isVisibleRef.current) return;
		isVisibleRef.current = false;

		const pill = pillRef.current;
		if (pill) hideBar(id, pill);
	}, [id]);

	const setProgress = useCallback((progress: number) => {
		const path = fillPathRef.current;
		if (!path) return;
		// Lazily measure path length on first call
		if (!pathLengthRef.current) {
			pathLengthRef.current = path.getTotalLength();
			path.style.strokeDasharray = String(pathLengthRef.current);
			path.style.strokeDashoffset = String(pathLengthRef.current);
		}
		const len = pathLengthRef.current;
		const clamped = Math.max(0, Math.min(1, progress));
		// Offset goes from full length (hidden) to 0 (fully drawn)
		path.style.strokeDashoffset = String(len * (1 - clamped));
	}, []);

	useImperativeHandle(ref, () => ({
		setProgress,
		show,
		hide,
	}), [setProgress, show, hide]);

	return (
		<div className={styles.wrapper} aria-hidden={!isVisibleRef.current}>
			<div
				ref={pillRef}
				className={styles.pill}
				role="status"
				aria-label={label}
				data-pin-bar={id}
			>
				{/* Glass overlay */}
				<div className={styles.glass} />

				{/* Label */}
				<span className={styles.label}>{label}</span>

				{/* Progress wave — a wavy line stroke, filled via dashoffset */}
				<svg
					className={styles.track}
					viewBox={`0 0 ${WAVE_WIDTH} ${WAVE_HEIGHT}`}
					fill="none"
					aria-hidden="true"
				>
					<defs>
						<linearGradient id={`${id}-wave-grad`} x1="0" y1="0" x2="1" y2="0">
							<stop offset="0%" stopColor="var(--accent-2)" stopOpacity="0" />
							<stop offset="100%" stopColor="var(--accent-2)" stopOpacity="1" />
						</linearGradient>
						<linearGradient id={`${id}-wave-track-grad`} x1="0" y1="0" x2="1" y2="0">
							<stop offset="0%" stopColor="rgb(255,255,255)" stopOpacity="0" />
							<stop offset="100%" stopColor="rgb(255,255,255)" stopOpacity="0.18" />
						</linearGradient>
					</defs>

					{/* Background track — subtle wavy line */}
					<path
						d={WAVE_D}
						stroke={`url(#${id}-wave-track-grad)`}
						strokeWidth="2.5"
						strokeLinecap="round"
						fill="none"
					/>

					{/* Progress fill — same wave, drawn via stroke-dashoffset */}
					<path
						ref={fillPathRef}
						d={WAVE_D}
						stroke={`url(#${id}-wave-grad)`}
						strokeWidth="2.5"
						strokeLinecap="round"
						fill="none"
					/>
				</svg>

				{/* Controls */}
				<div className={styles.controls}>
					{onSkipToStart && (
						<button
							type="button"
							className={styles.btn}
							onClick={onSkipToStart}
							aria-label={`Back to ${startLabel.toLowerCase()}`}
						>
							<SkipBackIcon />
							{startLabel}
						</button>
					)}
					{onSkipToEnd && (
						<button
							type="button"
							className={styles.btn}
							onClick={onSkipToEnd}
							aria-label={`Skip to ${endLabel.toLowerCase()}`}
						>
							{endLabel}
							<SkipEndIcon />
						</button>
					)}
				</div>
			</div>
		</div>
	);
});

export default PinProgressBar;
