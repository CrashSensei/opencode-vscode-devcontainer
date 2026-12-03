import { Rpc } from "@opencode/plugin/rpc";
import { Schema } from "effect";
const ExecuteInput = Schema.toStandardSchemaV1(Schema.Struct({ input: Schema.String }));
const ExecuteOutput = Schema.toStandardSchemaV1(Schema.Struct({ text: Schema.String }));
export const DevcontainerRpc = Rpc.define({
    id: "vscode-devcontainer",
    methods: {
        execute: {
            input: ExecuteInput,
            output: ExecuteOutput,
        },
    },
    events: {},
});
