import { execFile } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

const execute = promisify(execFile);
const acceptance = process.env.RUN_V1_ACCEPTANCE === "1";
const suite = acceptance ? describe : describe.skip;
const project = fileURLToPath(new URL("../..", import.meta.url));
const timeout = 180_000;
const fixtureRoots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...fixtureRoots].map((root) => rm(root, { recursive: true, force: true })),
  );
  fixtureRoots.clear();
});

suite("OpenCode V1.18.29 installed-package acceptance", () => {
  it("bootstraps the tool and shim, discovers the command, persists state, and disables routing", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-v1-acceptance-"));
    fixtureRoots.add(root);
    const repository = path.join(root, "repository");
    const installation = path.join(root, "installation");
    const config = path.join(root, "config");
    const state = path.join(root, "state");
    const home = path.join(root, "home");
    const ambientBin = path.join(root, "ambient-bin");
    await mkdir(repository);
    await mkdir(config);
    await mkdir(home);
    await mkdir(ambientBin);
    const ambientOpencode = path.join(ambientBin, "opencode");
    await writeFile(ambientOpencode, "#!/bin/sh\nprintf '9.9.9\\n'\n");
    await chmod(ambientOpencode, 0o755);
    await cp(project, repository, {
      recursive: true,
      filter(source) {
        const relative = path.relative(project, source);
        const top = relative.split(path.sep)[0];
        return ![".git", "node_modules", "docs", "test", "coverage"].includes(top);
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
      { timeout },
    );
    await execute(
      "npm",
      [
        "install",
        "--no-audit",
        "--no-fund",
        "--prefix",
        installation,
        "opencode-ai@1.18.29",
      ],
      { timeout },
    );

    const installed = path.join(
      installation,
      "node_modules",
      "opencode-vscode-devcontainer",
    );
    const environment = {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: path.join(root, "xdg-config"),
      XDG_STATE_HOME: state,
      OPENCODE_CONFIG_DIR: config,
      PATH: `${ambientBin}${path.delimiter}${process.env.PATH ?? ""}`,
    };
    const opencode = path.join(installation, "node_modules", ".bin", "opencode");
    await writeFile(
      path.join(config, "opencode.json"),
      `${JSON.stringify({ plugin: [pathToFileURL(installed).href] })}\n`,
    );

    const version = await execute(opencode, ["--version"], {
      env: environment,
      timeout,
    });
    expect(version.stdout.trim()).toBe("1.18.29");

    const first = await execute(opencode, ["debug", "config"], {
      cwd: repository,
      env: environment,
      timeout,
    });
    expect(first.stderr).toBe("");
    await expect(
      readFile(path.join(config, "command", "vs-devcontainer.md"), "utf8"),
    ).resolves.toContain("managed-by: opencode-vscode-devcontainer");
    await expect(runTool(installed, repository, environment, "status")).resolves.toEqual({
      hasTool: true,
      result: expect.stringContaining("routing is disabled"),
    });

    const second = await execute(opencode, ["debug", "config"], {
      cwd: repository,
      env: environment,
      timeout,
    });
    const resolved = JSON.parse(second.stdout) as {
      command?: Record<string, { template?: string }>;
    };
    expect(resolved.command?.["vs-devcontainer"]?.template).toContain(
      "Call the `vs_devcontainer` tool",
    );

    const stateFile = path.join(
      state,
      "opencode",
      "vscode-devcontainer",
      "state.json",
    );
    await mkdir(path.dirname(stateFile), { recursive: true });
    await writeFile(
      stateFile,
      JSON.stringify({ version: 1, projects: { [repository]: true } }),
    );
    await expect(runTool(installed, repository, environment, "status")).resolves.toEqual({
      hasTool: true,
      result: expect.stringContaining("routing is enabled but unavailable"),
    });
    await expect(runTool(installed, repository, environment, "off")).resolves.toEqual({
      hasTool: true,
      result: expect.stringContaining("routing disabled"),
    });
    await expect(runTool(installed, repository, environment, "status")).resolves.toEqual({
      hasTool: true,
      result: expect.stringContaining("routing is disabled"),
    });
  }, timeout);
});

async function runTool(
  installed: string,
  repository: string,
  environment: NodeJS.ProcessEnv,
  action: string,
): Promise<{ hasTool: boolean; result: string }> {
  const entrypoint = pathToFileURL(path.join(installed, "dist", "index.js")).href;
  const script = [
    `const plugin = (await import(${JSON.stringify(entrypoint)})).default;`,
    `const hooks = await plugin.server({ directory: ${JSON.stringify(repository)} });`,
    "const command = hooks.tool?.vs_devcontainer;",
    `const result = await command.execute({ action: ${JSON.stringify(action)} }, {});`,
    "process.stdout.write(JSON.stringify({ hasTool: Boolean(command), result }));",
  ].join("\n");
  const result = await execute(process.execPath, ["--input-type=module", "-e", script], {
    env: environment,
    timeout,
  });
  return JSON.parse(result.stdout) as { hasTool: boolean; result: string };
}
