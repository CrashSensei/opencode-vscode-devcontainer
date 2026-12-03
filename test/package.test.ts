import { execFile } from "node:child_process";
import { access, cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { Host } from "@opencode/plugin/host";
import { describe, expect, it } from "vitest";

const execute = promisify(execFile);
const project = fileURLToPath(new URL("..", import.meta.url));

describe("installed package", () => {
  it("gates committed runtime output and client entrypoints", async () => {
    const manifest = JSON.parse(
      await readFile(path.join(project, "package.json"), "utf8"),
    ) as {
      scripts?: Record<string, string>;
      exports?: Record<string, string>;
    };

    expect(manifest.scripts?.["check:dist"]).toBe(
      "node script/check-dist.mjs",
    );
    expect(manifest.scripts?.check).toContain("npm run check:dist");
    expect(manifest.scripts?.test).toBe(
      'vitest run --exclude "test/integration/**"',
    );
    expect(manifest.exports).toMatchObject({
      ".": "./dist/index.js",
      "./tui": "./dist/tui.js",
      "./rpc": "./dist/rpc.js",
      "./gui-experimental": "./dist/gui-experimental.cjs",
    });
  });

  it("fresh-builds dist and rejects obsolete tracked output", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-dist-check-"));
    await mkdir(path.join(root, "script"));
    await mkdir(path.join(root, "dist"));
    await cp(
      path.join(project, "script", "check-dist.mjs"),
      path.join(root, "script", "check-dist.mjs"),
    );
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        scripts: {
          build:
            "node -e \"require('fs').mkdirSync('dist',{recursive:true});require('fs').writeFileSync('dist/current.js','current\\n')\"",
        },
      }),
    );
    await writeFile(path.join(root, "dist", "current.js"), "current\n");
    await writeFile(path.join(root, "dist", "obsolete.js"), "obsolete\n");
    await execute("git", ["init", "--quiet"], { cwd: root });
    await execute("git", ["add", "."], { cwd: root });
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
      { cwd: root },
    );

    await expect(
      execute("node", ["script/check-dist.mjs"], {
        cwd: root,
        timeout: 120_000,
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringMatching(
        /dist contains stale or uncommitted build output[\s\S]*D\s+dist\/obsolete\.js/,
      ),
    });
    await expect(access(path.join(root, "dist", "obsolete.js"))).rejects.toMatchObject({
      code: "ENOENT",
    });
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
        "opencode-vscode-devcontainer",
      );
      const installedManifest = JSON.parse(
        await readFile(path.join(installed, "package.json"), "utf8"),
      ) as { exports?: Record<string, string> };
      expect(installedManifest.exports).toMatchObject({
        ".": "./dist/index.js",
        "./tui": "./dist/tui.js",
        "./rpc": "./dist/rpc.js",
        "./gui-experimental": "./dist/gui-experimental.cjs",
      });
      await Promise.all(
        [
          "dist/index.js",
          "dist/tui.js",
          "dist/rpc.js",
          "dist/gui-experimental.cjs",
        ].map((file) => access(path.join(installed, file))),
      );
      const entrypoint = Host.resolve({
        directory: installed,
        name: "opencode-vscode-devcontainer",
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
      expect(loaded.default).toMatchObject({ id: "vscode-devcontainer" });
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
        expect(hooks.tool?.vs_devcontainer).toBeDefined();
        expect(hooks.tool).not.toHaveProperty("devcontainer");
        await expect(
          readFile(path.join(config, "command", "vs-devcontainer.md"), "utf8"),
        ).resolves.toContain("managed-by: opencode-vscode-devcontainer");
      } finally {
        if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR;
        else process.env.OPENCODE_CONFIG_DIR = previous;
      }
    },
    120_000,
  );
});
