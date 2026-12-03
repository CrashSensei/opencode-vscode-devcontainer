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
                            .execute({ input: commandInput });
                        const { text } = result;
                        const operation = commandInput.trim().toLowerCase();
                        context.ui.toast.show({
                            title,
                            message: text,
                            variant: operation === "on" || operation === "off"
                                ? "success"
                                : "info",
                        });
                    }
                    catch (error) {
                        context.ui.toast.show({
                            title,
                            message: error instanceof Error ? error.message : String(error),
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
