import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { Host } from "@opencode/plugin/host";
import { describe, expect, it } from "vitest";

const execute = promisify(execFile);
const project = fileURLToPath(new URL("..", import.meta.url));

describe("installed package", () => {
  it("gates committed runtime output in the main check", async () => {
    const manifest = JSON.parse(
      await readFile(path.join(project, "package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };

    expect(manifest.scripts?.["check:dist"]).toBe(
      "npm run build && git diff --exit-code -- dist",
    );
    expect(manifest.scripts?.check).toContain("npm run check:dist");
  });

  it(
    "loads V2 from local Git and exercises V1 from the preinstalled package",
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
        default?: {
          id?: string;
          setup?: unknown;
          server?: (input: unknown) => Promise<{
            tool?: Record<string, unknown>;
          }>;
        };
      };
      expect(loaded.default).toMatchObject({ id: "active-devcontainer" });
      expect(loaded.default?.setup).toBeTypeOf("function");
      expect(loaded.default?.server).toBeTypeOf("function");

      const config = path.join(root, "v1-config");
      const previous = process.env.OPENCODE_CONFIG_DIR;
      process.env.OPENCODE_CONFIG_DIR = config;
      try {
        const hooks = await loaded.default!.server!({
          directory: repository,
          client: {
            path: {
              get: () => {
                throw new Error("V1 setup must not use client RPC");
              },
            },
          },
        });
        expect(hooks.tool?.devcontainer).toBeDefined();
        await expect(
          readFile(path.join(config, "command", "devcontainer.md"), "utf8"),
        ).resolves.toContain("managed-by: opencode-active-devcontainer");
      } finally {
        if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR;
        else process.env.OPENCODE_CONFIG_DIR = previous;
      }
    },
    120_000,
  );
});
