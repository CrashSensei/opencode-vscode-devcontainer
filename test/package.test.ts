import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { Host } from "@opencode/plugin/host";
import { describe, expect, it } from "vitest";

const execute = promisify(execFile);
const project = fileURLToPath(new URL("..", import.meta.url));

describe("installed package", () => {
  it(
    "loads through the V2 Node Host after a local Git install",
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), "ocdc-git-install-"));
      const repository = path.join(root, "repository");
      const installation = path.join(root, "installation");
      await mkdir(repository);
      await cp(project, repository, {
        recursive: true,
        filter(source) {
          const relative = path.relative(project, source);
          const top = relative.split(path.sep)[0];
          return ![".git", "node_modules", "docs", "test", "coverage"].includes(
            top,
          );
        },
      });
      await execute("git", ["init", "--quiet"], { cwd: repository });
      await execute("git", ["add", "."], { cwd: repository });
      await execute(
        "git",
        [
          "-c",
          "user.name=OpenCode Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "--quiet",
          "-m",
          "fixture",
        ],
        { cwd: repository },
      );
      await execute(
        "npm",
        [
          "install",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--prefix",
          installation,
          `git+${pathToFileURL(repository).href}`,
        ],
        { timeout: 120_000 },
      );

      const installed = path.join(
        installation,
        "node_modules",
        "opencode-active-devcontainer",
      );
      const entrypoint = Host.resolve({
        directory: installed,
        name: "opencode-active-devcontainer",
      }).server;
      expect(entrypoint).toBeDefined();
      expect(fileURLToPath(entrypoint!)).toBe(
        path.join(installed, "dist", "index.js"),
      );

      const loaded = (await Host.load(entrypoint!)) as {
        default?: { id?: string; setup?: unknown; server?: unknown };
      };
      expect(loaded.default).toMatchObject({ id: "active-devcontainer" });
      expect(loaded.default?.setup).toBeTypeOf("function");
      expect(loaded.default?.server).toBeTypeOf("function");
    },
    120_000,
  );
});
