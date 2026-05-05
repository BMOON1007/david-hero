# Hero + LogoPhysics — Motion.page Standalone Sandbox

This is a self-contained Vite + React + TypeScript sandbox containing two
sections extracted from the Motion.page marketing site:

- **Hero** — full entrance animation (announcement bar with liquid-glass
  filter, split-text title reveal, subtitle blur dissolve, CTA buttons),
  pinned scroll scrub that drives a WebGPU **Vortex** background camera
  fly-through, fades in a Wistia video card, then reveals a hover-aware
  **LogoStrip** at the end of the pin.
- **LogoPhysics** — 19 partner-logo cubes in a `cannon-es` physics sandbox
  rendered through `three/webgpu` with mouse repulsion, scroll-driven
  alignment into the Motion `M` formation, and click-to-feature spotlight
  (extruded-SVG version of the selected logo).

Both sections share a `PinProgressBar` overlay that simulates the back face
of a (here-stubbed) nav pill via 3D `rotateX` flip — same coordination
pattern as on motion.page.

## Running it

```bash
bun install
bun dev
```

Then open http://localhost:5173 — Hero stacks above LogoPhysics in one
scrollable page, identical to the live site order.

> ⚠️ The LogoPhysics section uses **WebGPU** (`three/webgpu`). It needs a
> Chromium-based browser (Chrome/Edge/Brave/Arc) or Safari Technology
> Preview with WebGPU enabled. If your browser doesn't support WebGPU you
> will see a console error and the canvas will stay blank — Hero still
> works (it uses WebGL via the path-background engine).

### Production build

```bash
bun run build
bun run preview
```

## Project layout

```
hero-and-logo-physics/
├── public/
│   ├── logos/               # 19 SVG logos used by LogoPhysics + LogoStrip
│   └── fonts/               # Vendored JetBrains Mono (others fall back
│                            # to system serifs — see styles/fonts.css)
└── src/
    ├── main.tsx             # React root
    ├── App.tsx              # Stacks Hero + LogoPhysics
    ├── styles/
    │   └── global.css       # Inlined design tokens, reset, typography,
    │                        # buttons, badges, cards, utilities
    ├── components/
    │   ├── Hero/
    │   │   ├── Hero.tsx               # Hero island
    │   │   ├── Hero.module.css
    │   │   ├── VortexBackground.tsx   # React port of VortexBackground.astro
    │   │   ├── LogoStrip.tsx          # Marquee strip (used by Hero)
    │   │   └── LogoStrip.module.css
    │   ├── LogoPhysics/
    │   │   ├── LogoPhysics.tsx
    │   │   └── LogoPhysics.module.css
    │   └── PinProgressBar/
    │       ├── PinProgressBar.tsx
    │       └── PinProgressBar.module.css
    ├── lib/
    │   └── pathBackground/  # Reusable Three.js path-background engine
    │       │                # (vortex shape used by Hero)
    │       ├── engine.ts
    │       ├── config.ts
    │       ├── math.ts
    │       ├── types.ts
    │       ├── index.ts
    │       └── shapes/
    │           └── vortex.ts
    └── icons/
        └── ArrowRight.tsx   # Single inline icon used by Hero CTAs
```

## Things you can ignore / change

- The Wistia video uses a hard-coded media id (`dwqpxjl4b6`). Swap it
  inside `Hero.tsx` (`<WistiaEmbed mediaId="…" />`) or remove the showcase
  entirely if you don't want third-party scripts.
- The PinProgressBar coordinates with a (missing) nav element marked
  `data-nav-pill`. Without that element it just shows a fixed pill at the
  top of the viewport — exactly the original behaviour minus the flip
  animation. Drop a fake nav with `data-nav-pill` in `App.tsx` if you
  want the flip back.
- Heading and body typography fall back to system serifs (Georgia /
  Baskerville). The custom Freigeist + PP Cirka faces aren't bundled
  because they're commercially licensed — drop them into
  `public/fonts/{freigeist,cirka}` and uncomment the `@font-face`
  declarations in `src/styles/global.css` if you have license access.

## Dependencies

Pinned in `package.json`:

| Package              | Purpose                                                |
| -------------------- | ------------------------------------------------------ |
| `@motion.page/sdk`   | Motion SDK — drives entrance, pin scrub, marquee, etc. |
| `three`              | WebGPU renderer, Scene, geometries, RectAreaLights     |
| `cannon-es`          | Rigid-body physics for the LogoPhysics cubes           |
| `react` + `react-dom`| 19.x                                                   |
| `vite`               | Dev server + build                                     |
