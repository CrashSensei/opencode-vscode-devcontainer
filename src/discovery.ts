import { isAbsolute, posix, relative, sep } from "node:path";

import { assertSuccess, runProcess, type Run } from "./process.js";
import { canonicalPath } from "./state.js";

const localFolderLabel = "devcontainer.local_folder";
const configPathLabel = "devcontainer.config_file";

interface DockerContainer {
  Id: string;
  Name: string;
  State?: { Running?: boolean };
  Config?: { Labels?: Record<string, string> | null };
  Mounts?: Array<{
    Type?: string;
    Source?: string;
    Destination?: string;
  }>;
}

export interface ContainerSelection {
  id: string;
  name: string;
  configPath?: string;
  match: "label" | "mount";
  containerProjectRoot?: string;
}

export async function discoverContainer(
  project: string,
  run: Run = runProcess,
): Promise<ContainerSelection> {
  const root = await canonicalPath(project);
  const localFolderIds = await listByLabel(localFolderLabel, run);
  const configPathIds = await listByLabel(configPathLabel, run);
  const ids = [...new Set([...localFolderIds, ...configPathIds])];

  if (ids.length === 0) {
    throw noMatch(root);
  }

  const inspected = assertSuccess(
    await run("docker", ["inspect", ...ids]),
    "Docker container inspection",
  );
  const containers = parseInspection(inspected.stdout).filter(
    (container) => container.State?.Running === true,
  );

  const exactMatches: DockerContainer[] = [];
  for (const container of containers) {
    const localFolder = container.Config?.Labels?.[localFolderLabel];
    if (localFolder && (await canonicalPath(localFolder)) === root) {
      exactMatches.push(container);
    }
  }

  if (exactMatches.length > 1) {
    throw ambiguity("exact label", root, exactMatches);
  }
  if (exactMatches.length === 1) {
    return selection(exactMatches[0], "label");
  }

  const mountMatches: ContainerSelection[] = [];
  for (const container of containers) {
    const labels = container.Config?.Labels;
    if (!labels || !(localFolderLabel in labels || configPathLabel in labels)) {
      continue;
    }

    let best:
      | { source: string; destination: string; suffix: string }
      | undefined;
    for (const mount of container.Mounts ?? []) {
      if (
        mount.Type !== "bind" ||
        typeof mount.Source !== "string" ||
        typeof mount.Destination !== "string"
      ) {
        continue;
      }

      const source = await canonicalPath(mount.Source);
      const suffix = relative(source, root);
      if (!containsPath(suffix)) {
        continue;
      }
      if (!best || source.length > best.source.length) {
        best = { source, destination: mount.Destination, suffix };
      }
    }

    if (best) {
      const suffixParts = best.suffix ? best.suffix.split(sep) : [];
      mountMatches.push({
        ...selection(container, "mount"),
        containerProjectRoot: posix.join(best.destination, ...suffixParts),
      });
    }
  }

  if (mountMatches.length > 1) {
    throw new Error(
      `Ambiguous mount matches for ${root}: container IDs ${mountMatches
        .map(({ id }) => id)
        .join(", ")}`,
    );
  }
  if (mountMatches.length === 1) {
    return mountMatches[0];
  }

  throw noMatch(root);
}

async function listByLabel(label: string, run: Run): Promise<string[]> {
  const result = assertSuccess(
    await run("docker", [
      "ps",
      "--filter",
      `label=${label}`,
      "--format",
      "{{.ID}}",
    ]),
    "Docker container listing",
  );
  return result.stdout
    .split(/\r?\n/)
    .map((id) => id.trim())
    .filter(Boolean);
}

function parseInspection(stdout: string): DockerContainer[] {
  try {
    const value: unknown = JSON.parse(stdout);
    if (!Array.isArray(value)) {
      throw new Error("Expected an array");
    }
    return value as DockerContainer[];
  } catch (cause) {
    throw new Error("Cannot parse Docker inspection output", { cause });
  }
}

function containsPath(suffix: string): boolean {
  return (
    suffix === "" ||
    (suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix))
  );
}

function selection(
  container: DockerContainer,
  match: ContainerSelection["match"],
): ContainerSelection {
  const configPath = container.Config?.Labels?.[configPathLabel];
  return {
    id: container.Id,
    name: container.Name.replace(/^\/+/, ""),
    ...(configPath ? { configPath } : {}),
    match,
  };
}

function noMatch(root: string): Error {
  return new Error(`No running Dev Container matches ${root}`);
}

function ambiguity(
  kind: string,
  root: string,
  containers: readonly DockerContainer[],
): Error {
  return new Error(
    `Ambiguous ${kind} matches for ${root}: container IDs ${containers
      .map(({ Id }) => Id)
      .join(", ")}`,
  );
}
