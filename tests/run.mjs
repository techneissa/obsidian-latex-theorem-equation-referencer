// Bundles the tests, because the source is TypeScript with paths relative to src/, and runs them.
import esbuild from "esbuild";
import { spawnSync } from "child_process";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const dir = mkdtempSync(join(tmpdir(), "cross-links-"));
try {
	const outfile = join(dir, "tests.mjs");
	await esbuild.build({ entryPoints: ["tests/notes.test.ts"], bundle: true, platform: "node", format: "esm", outfile });
	process.exitCode = spawnSync(process.execPath, ["--test", outfile], { stdio: "inherit" }).status ?? 1;
} finally {
	rmSync(dir, { recursive: true });
}
