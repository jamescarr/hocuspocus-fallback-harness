import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: "tests/smoke",
	// The transport switches are global nginx state: one test at a time.
	workers: 1,
	fullyParallel: false,
	timeout: 90_000,
	outputDir: "artifacts/playwright",
	reporter: [["list"]],
	use: {
		baseURL: process.env.HARNESS_URL ?? "http://localhost:8080",
		video: "on",
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
