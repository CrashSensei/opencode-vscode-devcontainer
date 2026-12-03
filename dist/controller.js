import { assertSuccess, runProcess } from "./process.js";
import { canonicalPath } from "./state.js";
export function parseOperation(value) {
    const operation = value?.trim().toLowerCase() || "status";
    if (operation === "on" || operation === "off" || operation === "status") {
        return operation;
    }
    throw new Error("Usage: /vs-devcontainer on|off|status");
}
export class Controller {
    project;
    dependencies;
    run;
    constructor(project, dependencies) {
        this.project = project;
        this.dependencies = dependencies;
        this.run = dependencies.run ?? runProcess;
    }
    async execute(input) {
        const operation = parseOperation(input);
        const project = await canonicalPath(this.project);
        if (operation === "off") {
            await this.dependencies.state.setEnabled(project, false);
            return `Devcontainer routing disabled for ${project}.`;
        }
        if (operation === "status") {
            if (!(await this.dependencies.state.isEnabled(project))) {
                return `Devcontainer routing is disabled for ${project}.`;
            }
            try {
                return this.describe(project, await this.dependencies.router.resolve(project));
            }
            catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                return `Devcontainer routing is enabled but unavailable for ${project}: ${detail}`;
            }
        }
        await this.validate("docker", ["version"], "Cannot communicate with Docker");
        await this.validate("devcontainer", ["--version"], "Compatible Dev Containers CLI 0.91.0 or newer is required");
        const resolution = await this.dependencies.router.resolve(project);
        await this.dependencies.state.setEnabled(project, true);
        return this.describe(project, resolution);
    }
    async validate(command, args, description) {
        let result;
        try {
            result = await this.run(command, args);
        }
        catch (cause) {
            const detail = cause instanceof Error ? cause.message : String(cause);
            throw new Error(`${description}: ${detail}`, { cause });
        }
        assertSuccess(result, description);
    }
    describe(project, resolution) {
        return [
            `Devcontainer routing enabled for ${project}.`,
            `Container: ${resolution.selection.name} (${resolution.selection.id})`,
            `Container workspace: ${resolution.containerRoot}`,
            `Shell tool workdir: use the host path ${project} (or a descendant), not the container workspace path; the plugin maps it automatically.`,
        ].join("\n");
    }
}
