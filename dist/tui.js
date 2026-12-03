import { Plugin } from "@opencode/plugin/tui";
import { DevcontainerRpc } from "./rpc.js";
const title = "VS Devcontainer";
export function registerTui(context) {
    context.keymap.layer(() => ({
        mode: "global",
        commands: [
            {
                id: "vscode-devcontainer",
                title: "Manage VS Code devcontainer routing",
                slash: { name: "vs-devcontainer", arguments: true },
                run: async (input) => {
                    const commandInput = input ?? "";
                    try {
                        const result = await context.client
                            .rpc(DevcontainerRpc)
                            .execute({ input: commandInput }, context.location ? { location: context.location } : undefined);
                        const operation = commandInput.trim().toLowerCase();
                        context.ui.toast.show({
                            title,
                            message: result.text,
                            variant: operation === "on" || operation === "off"
                                ? "success"
                                : "info",
                        });
                    }
                    catch (error) {
                        const message = typeof error === "object" &&
                            error !== null &&
                            "message" in error &&
                            typeof error.message === "string"
                            ? error.message
                            : String(error);
                        context.ui.toast.show({
                            title,
                            message,
                            variant: "error",
                        });
                    }
                },
            },
        ],
    }));
}
export default Plugin.define({
    id: "vscode-devcontainer.tui",
    setup: registerTui,
});
