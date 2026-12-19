import { Miniflare } from "miniflare";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
const bindings = {
	PACE: process.env.PACE ?? "12",
	SPLIT: process.env.SPLIT ?? "1",
	AG: randomUUID(),
	UI: randomUUID(),
};
const mf = new Miniflare({
	host: "127.0.0.1",
	modules: true,
	scriptPath: "worker.js",
	compatibilityDate: "2025-10-01",
	durableObjects: { HUB: "Hub" },
	bindings,
});
try {
	const url = await mf.ready;
	const proc = spawn("python", ["-u", "test.py", url.origin], {
		stdio: "inherit",
		env: { ...process.env, ...bindings },
	});
	process.exitCode = await new Promise((ok) =>
		proc.on("exit", (c) => ok(c ?? 1)),
	);
} finally {
	await mf.dispose();
}
