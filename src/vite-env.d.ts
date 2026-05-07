/// <reference types="vite/client" />

declare module "*.module.css" {
	const classes: { readonly [key: string]: string };
	export default classes;
}

// Ammo.js global — loaded via <script> tag in index.html. The bundle exposes
// `window.Ammo` as a factory `() => Promise<AmmoNamespace>`. We type it as
// `unknown` because Ammo's surface (btSoftRigidDynamicsWorld, btVector3, …)
// is broad and not worth re-typing — call sites use small local shims.
declare global {
	interface Window {
		Ammo?: () => Promise<unknown>;
	}
}

export {};
