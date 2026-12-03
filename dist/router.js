import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import { discoverContainer, } from "./discovery.js";
import { assertSuccess, runProcess } from "./process.js";
import { canonicalPath } from "./state.js";
export function shellQuote(value) {
    if (value.includes("\0")) {
        throw new Error("Cannot shell-quote a value containing NUL");
    }
    return `'${value.replaceAll("'", `'"'"'`)}'`;
}
export function mapContainerCwd(project, cwd, containerProjectRoot) {
    const suffix = relative(project, cwd);
    if (suffix === ".." ||
        suffix.startsWith(`..${sep}`) ||
        isAbsolute(suffix)) {
        throw new Error(`Shell working directory is outside project ${project}: ${cwd}`);
    }
    return suffix
        ? posix.join(containerProjectRoot, ...suffix.split(sep))
        : containerProjectRoot;
}
export function normalizeShellCwd(project, cwd, containerProjectRoot) {
    const suffix = posix.relative(containerProjectRoot, cwd);
    if (suffix === ".." ||
        suffix.startsWith("../") ||
        posix.isAbsolute(suffix)) {
        return cwd;
    }
    return suffix ? join(project, ...suffix.split("/")) : project;
}
export class Router {
    dependencies;
    discover;
    run;
    readable;
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.discover = dependencies.discover ?? discoverContainer;
        this.run = dependencies.run ?? runProcess;
        this.readable = dependencies.readable ?? isReadable;
    }
    async wrap(project, cwd, command) {
        if (!(await this.dependencies.state.isEnabled(project))) {
            return undefined;
        }
        try {
            const root = await canonicalPath(project);
            const { selection, containerRoot, configPath } = await this.resolve(root);
            const canonicalCwd = await canonicalPath(normalizeShellCwd(root, cwd, containerRoot));
            const containerCwd = mapContainerCwd(root, canonicalCwd, containerRoot);
            const innerCommand = `cd ${shellQuote(containerCwd)} && ${command}`;
            const configArgument = configPath
                ? ` --config ${shellQuote(configPath)}`
                : "";
            return `devcontainer exec --container-id ${shellQuote(selection.id)}${configArgument} /bin/sh -lc ${shellQuote(innerCommand)}`;
        }
        catch (cause) {
            const detail = cause instanceof Error ? cause.message : String(cause);
            throw new Error(`Cannot route shell command for ${project}: ${detail}. Run /vs-devcontainer status for details or /vs-devcontainer off to disable routing.`, { cause });
        }
    }
    async resolve(project) {
        const root = await canonicalPath(project);
        const selection = await this.discover(root, this.run);
        const configPath = selection.configPath && (await this.readable(selection.configPath))
            ? selection.configPath
            : undefined;
        const args = [
            "exec",
            "--container-id",
            selection.id,
            ...(configPath ? ["--config", configPath] : []),
            "pwd",
        ];
        const compatibility = "A compatible Dev Containers CLI with exec --container-id support is required; version 0.91.0 or newer is recommended";
        const probeDescription = `${compatibility}. Dev Container exact-ID probe for ${selection.id}`;
        let result;
        try {
            result = await this.run("devcontainer", args, { timeoutMs: 30_000 });
        }
        catch (cause) {
            const detail = cause instanceof Error ? `: ${cause.message}` : "";
            throw new Error(`Cannot probe Dev Container ${selection.id} by exact container ID. ${compatibility}${detail}`, { cause });
        }
        const probe = assertSuccess(result, probeDescription);
        const hasTrailingLf = probe.stdout.endsWith("\n");
        const probedRoot = hasTrailingLf ? probe.stdout.slice(0, -1) : probe.stdout;
        if (!hasTrailingLf || probedRoot.includes("\n")) {
            throw new Error(`${probeDescription} must return exactly one trailing LF`);
        }
        if (!posix.isAbsolute(probedRoot)) {
            throw new Error(`${probeDescription} returned a non-absolute path: ${JSON.stringify(probedRoot)}`);
        }
        return {
            selection,
            containerRoot: selection.containerProjectRoot ?? probedRoot,
            ...(configPath ? { configPath } : {}),
        };
    }
}
async function isReadable(path) {
    try {
        await access(path, constants.R_OK);
        return true;
    }
    catch {
        return false;
    }
}
