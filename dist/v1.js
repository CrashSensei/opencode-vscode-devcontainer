import { homedir } from "node:os";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tool, } from "@opencode-ai/plugin";
import { Controller } from "./controller.js";
import { Router } from "./router.js";
import { defaultStateFile, StateStore } from "./state.js";
const marker = "<!-- managed-by: opencode-active-devcontainer -->";
const commandDescription = "Manage routing to the active VS Code devcontainer";
const commandTemplate = "Call the `devcontainer` tool with action `$ARGUMENTS`. Use `status` when no argument is provided. Return the tool result verbatim.";
export async function installV1Command(configDirectory, content) {
    const directory = path.join(configDirectory, "command");
    const destination = path.join(directory, "devcontainer.md");
    let existing;
    try {
        existing = await readFile(destination, "utf8");
    }
    catch (error) {
        if (error.code !== "ENOENT") {
            throw error;
        }
    }
    if (existing !== undefined && !existing.includes(marker)) {
        throw new Error(`Refusing to overwrite unrelated OpenCode command at ${destination}`);
    }
    await mkdir(directory, { recursive: true });
    await writeFile(destination, content, "utf8");
}
export function scheduleV1CommandInstallation(client, options = {}) {
    const schedule = options.schedule ?? ((task) => setTimeout(task, 0));
    const report = options.report ??
        ((error) => console.error("Failed to install the managed devcontainer command:", error));
    let complete;
    const completion = new Promise((resolve) => (complete = resolve));
    const reportSafely = (error) => {
        const failure = error instanceof Error ? error : new Error(String(error));
        try {
            report(failure);
        }
        catch (reportingError) {
            console.error("Failed to report managed devcontainer command installation error:", reportingError);
        }
    };
    try {
        schedule(() => {
            void (async () => {
                try {
                    const response = await client.path.get();
                    const configDirectory = response.data?.config;
                    if (!configDirectory) {
                        throw new Error("OpenCode did not report its V1 configuration directory");
                    }
                    const commandFile = fileURLToPath(new URL("../command/devcontainer.md", import.meta.url));
                    await installV1Command(configDirectory, await readFile(commandFile, "utf8"));
                }
                catch (error) {
                    reportSafely(error);
                }
                finally {
                    complete();
                }
            })();
        });
    }
    catch (error) {
        reportSafely(error);
        complete();
    }
    return completion;
}
export async function routeV1Bash(router, project, input, output) {
    if (input.tool !== "bash" || output.args.command === undefined) {
        return;
    }
    const workdir = output.args.workdir;
    const wrapped = await router.wrap(project, workdir ? path.resolve(project, workdir) : project, output.args.command);
    if (wrapped !== undefined) {
        output.args.command = wrapped;
    }
}
export function createV1Hooks(router, controller, project) {
    return {
        config: async (config) => {
            config.command ??= {};
            config.command.devcontainer ??= {
                description: commandDescription,
                template: commandTemplate,
            };
        },
        tool: {
            devcontainer: tool({
                description: commandDescription,
                args: { action: tool.schema.string().optional() },
                execute: async ({ action }) => controller.execute(action),
            }),
        },
        "tool.execute.before": async (input, output) => routeV1Bash(router, project, input, output),
    };
}
export const setupV1 = async ({ directory, client }) => {
    const state = new StateStore(defaultStateFile(process.platform, homedir(), process.env.XDG_STATE_HOME));
    const router = new Router({ state });
    const controller = new Controller(directory, { state, router });
    void scheduleV1CommandInstallation(client);
    return createV1Hooks(router, controller, directory);
};
