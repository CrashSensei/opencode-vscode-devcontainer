import { isAbsolute, posix, relative, sep } from "node:path";
import { assertSuccess, runProcess } from "./process.js";
import { canonicalPath } from "./state.js";
const localFolderLabel = "devcontainer.local_folder";
const configPathLabel = "devcontainer.config_file";
const metadataLabel = "devcontainer.metadata";
export async function discoverContainer(project, run = runProcess) {
    return discoverContainerAttempt(project, run, true);
}
async function discoverContainerAttempt(project, run, retryMissingInspection) {
    const root = await canonicalPath(project);
    const localFolderIds = await listByLabel(localFolderLabel, run);
    const configPathIds = await listByLabel(configPathLabel, run);
    const metadataIds = await listByLabel(metadataLabel, run);
    const ids = [
        ...new Set([...localFolderIds, ...configPathIds, ...metadataIds]),
    ];
    if (ids.length === 0) {
        throw noMatch(root);
    }
    const inspection = await run("docker", ["inspect", ...ids]);
    if (retryMissingInspection &&
        inspection.code !== 0 &&
        /no such (?:object|container)/i.test(inspection.stderr)) {
        return discoverContainerAttempt(root, run, false);
    }
    const inspected = assertSuccess(inspection, "Docker container inspection");
    const containers = parseInspection(inspected.stdout).filter((container) => container.State.Running);
    const exactMatches = [];
    for (const container of containers) {
        const localFolder = container.Config.Labels?.[localFolderLabel];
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
    const mountMatches = [];
    for (const container of containers) {
        const labels = container.Config.Labels;
        if (!labels || !hasDevContainerIdentity(labels)) {
            continue;
        }
        let best;
        for (const mount of container.Mounts) {
            if (mount.Type !== "bind" ||
                typeof mount.Source !== "string" ||
                typeof mount.Destination !== "string") {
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
        throw new Error(`Ambiguous mount matches for ${root}: container IDs ${mountMatches
            .map(({ id }) => id)
            .join(", ")}`);
    }
    if (mountMatches.length === 1) {
        return mountMatches[0];
    }
    throw noMatch(root);
}
function hasDevContainerIdentity(labels) {
    if (localFolderLabel in labels || configPathLabel in labels)
        return true;
    const metadata = labels[metadataLabel];
    if (metadata === undefined)
        return false;
    try {
        const value = JSON.parse(metadata);
        return Array.isArray(value) && value.every(isRecord);
    }
    catch {
        return false;
    }
}
async function listByLabel(label, run) {
    const result = assertSuccess(await run("docker", [
        "ps",
        "--filter",
        `label=${label}`,
        "--format",
        "{{.ID}}",
    ]), "Docker container listing");
    return result.stdout
        .split(/\r?\n/)
        .map((id) => id.trim())
        .filter(Boolean);
}
function parseInspection(stdout) {
    try {
        const value = JSON.parse(stdout);
        if (!Array.isArray(value)) {
            throw new Error("top-level value must be an array");
        }
        return value.map(validateContainer);
    }
    catch (cause) {
        const detail = cause instanceof Error ? `: ${cause.message}` : "";
        throw new Error(`Cannot parse Docker inspect output${detail}`, { cause });
    }
}
function validateContainer(value, index) {
    const context = `entry ${index}`;
    if (!isRecord(value)) {
        throw new Error(`${context} must be an object`);
    }
    if (typeof value.Id !== "string") {
        throw new Error(`${context}.Id must be a string`);
    }
    if (typeof value.Name !== "string") {
        throw new Error(`${context}.Name must be a string`);
    }
    if (!isRecord(value.State) || typeof value.State.Running !== "boolean") {
        throw new Error(`${context}.State.Running must be a boolean`);
    }
    if (!isRecord(value.Config)) {
        throw new Error(`${context}.Config must be an object`);
    }
    const labels = value.Config.Labels;
    if (labels !== null &&
        (!isRecord(labels) ||
            !Object.values(labels).every((label) => typeof label === "string"))) {
        throw new Error(`${context}.Config.Labels must be null or an object of strings`);
    }
    if (!Array.isArray(value.Mounts)) {
        throw new Error(`${context}.Mounts must be an array`);
    }
    const mounts = value.Mounts.map((mount, mountIndex) => {
        if (!isRecord(mount) ||
            typeof mount.Type !== "string" ||
            typeof mount.Source !== "string" ||
            typeof mount.Destination !== "string") {
            throw new Error(`${context}.Mounts[${mountIndex}] must contain string Type, Source, and Destination`);
        }
        return {
            Type: mount.Type,
            Source: mount.Source,
            Destination: mount.Destination,
        };
    });
    return {
        Id: value.Id,
        Name: value.Name,
        State: { Running: value.State.Running },
        Config: { Labels: labels },
        Mounts: mounts,
    };
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function containsPath(suffix) {
    return (suffix === "" ||
        (suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)));
}
function selection(container, match) {
    const configPath = container.Config.Labels?.[configPathLabel];
    return {
        id: container.Id,
        name: container.Name.replace(/^\/+/, ""),
        ...(configPath ? { configPath } : {}),
        match,
    };
}
function noMatch(root) {
    return new Error(`No running Dev Container matches ${root}`);
}
function ambiguity(kind, root, containers) {
    return new Error(`Ambiguous ${kind} matches for ${root}: container IDs ${containers
        .map(({ Id }) => Id)
        .join(", ")}`);
}
