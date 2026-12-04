import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
	root: "web",
	build: {
		outDir: "dist",
		emptyOutDir: true,
		rollupOptions: {
			input: {
				index: fileURLToPath(new URL("web/index.html", import.meta.url)),
				wall: fileURLToPath(new URL("web/wall.html", import.meta.url)),
			},
		},
	},
});
