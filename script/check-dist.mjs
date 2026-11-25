import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

rmSync(new URL("../dist", import.meta.url), { recursive: true, force: true });

const build = spawnSync("npm", ["run", "build"], {
  cwd: root,
  stdio: "inherit",
});
if (build.error) {
  console.error("Unable to build dist:", build.error);
  process.exit(1);
}
if (build.status !== 0) process.exit(build.status ?? 1);

const status = spawnSync(
  "git",
  ["status", "--porcelain", "--untracked-files=all", "--", "dist"],
  { cwd: root, encoding: "utf8" },
);
if (status.error) {
  console.error("Unable to inspect dist:", status.error);
  process.exit(1);
}
if (status.status !== 0) {
  if (status.stderr) process.stderr.write(status.stderr);
  process.exit(status.status ?? 1);
}

const changes = status.stdout.trimEnd();
if (changes) {
  console.error("dist contains stale or uncommitted build output:");
  console.error(changes);
  console.error("Run npm run build and commit the complete dist directory.");
  process.exitCode = 1;
}
