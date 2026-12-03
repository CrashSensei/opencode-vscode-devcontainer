import { Rpc } from "@opencode/plugin/rpc";
export const DevcontainerRpc = Rpc.define({
    id: "vscode-devcontainer",
    methods: {
        execute: {
            input: {
                type: "object",
                properties: {
                    input: { type: "string" },
                },
                required: ["input"],
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    text: { type: "string" },
                },
                required: ["text"],
                additionalProperties: false,
            },
        },
    },
    events: {},
});
