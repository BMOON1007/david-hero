import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
	plugins: [react()],
	server: {
		// Generous fs.strict so /public assets resolve cleanly
		host: true,
		port: 5173,
	},
});
