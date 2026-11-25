import { homedir } from "node:os";
import { Plugin } from "@opencode/plugin";
import { Controller } from "./controller.js";
import { Router } from "./router.js";
import { defaultStateFile, StateStore } from "./state.js";
export async function routeV2Shell(router, project, event) {
    const wrapped = await router.wrap(project, event.cwd, event.command);
    if (wrapped !== undefined) {
        event.command = wrapped;
    }
}
export async function registerV2(context, router, controller, project) {
    const shellRegistration = await context.shell.hook("create.before", (event) => routeV2Shell(router, project, event));
    const commandRegistration = await context.command.transform((editor) => {
        editor.add({
            name: "vs-devcontainer",
            description: "Manage routing to the active VS Code devcontainer",
            execute: async ({ sessionID, prompt }) => {
                const result = await controller.execute(prompt.text);
                await context.session.synthetic({ sessionID, text: result });
            },
        });
    });
    return async () => {
        await commandRegistration.dispose();
        await shellRegistration.dispose();
    };
}
export const setupV2 = async (context) => {
    const project = context.location.directory;
    const state = new StateStore(defaultStateFile(process.platform, homedir(), process.env.XDG_STATE_HOME));
    const router = new Router({ state });
    const controller = new Controller(project, { state, router });
    return registerV2(context, router, controller, project);
};
