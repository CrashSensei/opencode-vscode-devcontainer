import { homedir } from "node:os";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import {
  tool,
  type Hooks,
  type Plugin,
} from "@opencode-ai/plugin";

import { Controller } from "./controller.js";
import { Router } from "./router.js";
import { defaultStateFile, StateStore } from "./state.js";

const marker = "<!-- managed-by: opencode-vscode-devcontainer -->";
const commandDescription = "Manage routing to the active VS Code devcontainer";

interface RouterLike {
  wrap(
    project: string,
    cwd: string,
    command: string,
  ): Promise<string | undefined>;
}

interface ControllerLike {
  execute(input?: string): Promise<string>;
}

export function defaultV1ConfigDirectory(
  _platform: NodeJS.Platform = process.platform,
  home = homedir(),
  xdgConfigHome = process.env.XDG_CONFIG_HOME,
  opencodeConfigDirectory = process.env.OPENCODE_CONFIG_DIR,
): string {
  if (opencodeConfigDirectory) return opencodeConfigDirectory;
  const base = xdgConfigHome || path.join(home, ".config");
  return path.join(base, "opencode");
}

export async function installV1Command(
  configDirectory: string,
  content: string,
  beforeRename?: () => Promise<void>,
): Promise<void> {
  const directory = path.join(configDirectory, "command");
  const destination = path.join(directory, "vs-devcontainer.md");
  let existing: string | undefined;

  try {
    const destinationStat = await lstat(destination);
    if (destinationStat.isSymbolicLink()) {
      throw new Error(
        `Refusing to overwrite symlink at OpenCode command path ${destination}`,
      );
    }
    existing = await readFile(destination, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  if (existing !== undefined && !existing.includes(marker)) {
    throw new Error(
      `Refusing to overwrite unrelated OpenCode command at ${destination}`,
    );
  }

  await mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `.vs-devcontainer.md.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(content, "utf8");
    await handle.close();
    handle = undefined;
    await beforeRename?.();
    await rename(temporary, destination);
  } finally {
    await handle?.close();
    await rm(temporary, { force: true });
  }
}

async function installPackagedV1Command(
  configDirectory: string,
): Promise<void> {
  const report = (error: unknown) => {
    const failure = error instanceof Error ? error : new Error(String(error));
    try {
      console.error("Failed to install the managed VS Code devcontainer command:", failure);
    } catch (reportingError) {
      console.error(
        "Failed to report managed VS Code devcontainer command installation error:",
        reportingError,
      );
    }
  };

  try {
    const commandFile = fileURLToPath(
      new URL("../command/vs-devcontainer.md", import.meta.url),
    );
    await installV1Command(
      configDirectory,
      await readFile(commandFile, "utf8"),
    );
  } catch (error) {
    report(error);
  }
}

export async function routeV1Bash(
  router: RouterLike,
  project: string,
  input: { tool: string },
  output: { args: { command?: string; workdir?: string } },
): Promise<void> {
  if (input.tool !== "bash" || output.args.command === undefined) {
    return;
  }

  const workdir = output.args.workdir;
  const wrapped = await router.wrap(
    project,
    workdir ? path.resolve(project, workdir) : project,
    output.args.command,
  );
  if (wrapped !== undefined) {
    output.args.command = wrapped;
  }
}

export function createV1Hooks(
  router: RouterLike,
  controller: ControllerLike,
  project: string,
): Hooks {
  return {
    tool: {
      vs_devcontainer: tool({
        description: commandDescription,
        args: { action: tool.schema.string().optional() },
        execute: async ({ action }) => controller.execute(action),
      }),
    },
    "tool.execute.before": async (input, output) =>
      routeV1Bash(router, project, input, output),
  };
}

export const setupV1: Plugin = async ({ directory }) => {
  const state = new StateStore(
    defaultStateFile(
      process.platform,
      homedir(),
      process.env.XDG_STATE_HOME,
    ),
  );
  const router = new Router({ state });
  const controller = new Controller(directory, { state, router });
  await installPackagedV1Command(defaultV1ConfigDirectory());

  return createV1Hooks(router, controller, directory);
};
