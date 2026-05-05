import Hero from "./components/Hero/Hero";
import MotionBackground from "./components/Hero/MotionBackground";
import LogoPhysics from "./components/LogoPhysics/LogoPhysics";

/**
 * Page composition mirrors `apps/www/src/pages/index.astro`:
 *
 *   #hero-wrapper (position: relative)
 *     ├─ <MotionBackground />   ← absolutely-positioned R3F canvas behind
 *     │                           Hero. Ports voya's first two scroll-
 *     │                           section animations onto the M-o-t-i-o-n-.
 *     │                           character GLBs in /public/characters.
 *     └─ <Hero />               ← pinned scroll target — Hero.tsx looks up
 *                                  document.getElementById('hero-wrapper')
 *                                  to bind its Motion SDK pin to.
 *   <LogoPhysics />             ← second pinned section, stacks below.
 *
 * The id 'hero-wrapper' MUST stay — Hero.tsx references it directly
 * (search for `getElementById('hero-wrapper')`).
 */
export default function App() {
	return (
		<>
			<div id="hero-wrapper" style={{ position: "relative" }}>
				<MotionBackground />
				<Hero />
			</div>

			<LogoPhysics />
		</>
	);
}
