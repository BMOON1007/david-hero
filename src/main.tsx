import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/global.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root not found in index.html");
createRoot(root).render(<App />);

/*
 * StrictMode is intentionally OFF here — the WebGPU + cannon-es scene
 * setup in LogoPhysics and the path-background engine in Hero/Vortex
 * are designed for single-mount lifecycles in the live (Astro) site.
 * They handle disposal correctly, but double-mount in dev causes a
 * brief flash of two GPU contexts initialising before one tears down.
 * Wrap <App /> in <StrictMode> if you want the strict double-render
 * semantics — everything still works, it's just less smooth.
 */

