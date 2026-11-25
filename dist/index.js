import { Plugin } from "@opencode/plugin";
import { setupV1 } from "./v1.js";
import { setupV2 } from "./v2.js";
export default {
    ...Plugin.define({
        id: "vscode-devcontainer",
        setup: setupV2,
    }),
    server: setupV1,
};
