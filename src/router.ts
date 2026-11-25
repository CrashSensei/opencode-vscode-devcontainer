import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { isAbsolute, posix, relative, sep } from "node:path";

import {
  discoverContainer,
  type ContainerSelection,
} from "./discovery.js";
import { assertSuccess, runProcess, type Run } from "./process.js";
import { canonicalPath } from "./state.js";

export function shellQuote(value: string): string {
  if (value.includes("\0")) {
    throw new Error("Cannot shell-quote a value containing NUL");
  }
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function mapContainerCwd(
  project: string,
  cwd: string,
  containerProjectRoot: string,
): string {
  const suffix = relative(project, cwd);
  if (
    suffix === ".." ||
    suffix.startsWith(`..${sep}`) ||
    isAbsolute(suffix)
  ) {
    throw new Error(`Shell working directory is outside project ${project}: ${cwd}`);
  }

  return suffix
    ? posix.join(containerProjectRoot, ...suffix.split(sep))
    : containerProjectRoot;
}

export interface RouterDependencies {
  state: { isEnabled(project: string): Promise<boolean> };
  discover?: (
    project: string,
    run?: Run,
  ) => Promise<ContainerSelection>;
  run?: Run;
  readable?: (path: string) => Promise<boolean>;
}

export interface RouterResolution {
  selection: ContainerSelection;
  containerRoot: string;
  configPath?: string;
}

export class Router {
  private readonly discover: NonNullable<RouterDependencies["discover"]>;
  private readonly run: Run;
  private readonly readable: NonNullable<RouterDependencies["readable"]>;

  constructor(private readonly dependencies: RouterDependencies) {
    this.discover = dependencies.discover ?? discoverContainer;
    this.run = dependencies.run ?? runProcess;
    this.readable = dependencies.readable ?? isReadable;
  }

  async wrap(
    project: string,
    cwd: string,
    command: string,
  ): Promise<string | undefined> {
    if (!(await this.dependencies.state.isEnabled(project))) {
      return undefined;
    }

    const [root, canonicalCwd] = await Promise.all([
      canonicalPath(project),
      canonicalPath(cwd),
    ]);
    const { selection, containerRoot, configPath } = await this.resolve(root);
    const containerCwd = mapContainerCwd(root, canonicalCwd, containerRoot);
    const innerCommand = `cd ${shellQuote(containerCwd)} && ${command}`;
    const configArgument = configPath
      ? ` --config ${shellQuote(configPath)}`
      : "";

    return `devcontainer exec --container-id ${shellQuote(selection.id)}${configArgument} /bin/sh -lc ${shellQuote(innerCommand)}`;
  }

  async resolve(project: string): Promise<RouterResolution> {
    const root = await canonicalPath(project);
    const selection = await this.discover(root, this.run);
    const configPath =
      selection.configPath && (await this.readable(selection.configPath))
        ? selection.configPath
        : undefined;
    const args = [
      "exec",
      "--container-id",
      selection.id,
      ...(configPath ? ["--config", configPath] : []),
      "pwd",
    ];
    const compatibility =
      "A compatible Dev Containers CLI with exec --container-id support is required; version 0.91.0 or newer is recommended";
    const probeDescription = `${compatibility}. Dev Container exact-ID probe for ${selection.id}`;

    let result;
    try {
      result = await this.run("devcontainer", args, { timeoutMs: 30_000 });
    } catch (cause) {
      const detail = cause instanceof Error ? `: ${cause.message}` : "";
      throw new Error(
        `Cannot probe Dev Container ${selection.id} by exact container ID. ${compatibility}${detail}`,
        { cause },
      );
    }
    const probe = assertSuccess(result, probeDescription);
    const lineEndingLength = probe.stdout.endsWith("\r\n")
      ? 2
      : probe.stdout.endsWith("\n")
        ? 1
        : 0;
    const probedRoot = lineEndingLength
      ? probe.stdout.slice(0, -lineEndingLength)
      : probe.stdout;
    if (lineEndingLength === 0 || probedRoot.includes("\n")) {
      throw new Error(
        `${probeDescription} must return exactly one trailing line ending`,
      );
    }
    if (!posix.isAbsolute(probedRoot)) {
      throw new Error(
        `${probeDescription} returned a non-absolute path: ${JSON.stringify(probedRoot)}`,
      );
    }

    return {
      selection,
      containerRoot: selection.containerProjectRoot ?? probedRoot,
      ...(configPath ? { configPath } : {}),
    };
  }
}

async function isReadable(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}
