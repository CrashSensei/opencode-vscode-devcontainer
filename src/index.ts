import { Plugin } from "@opencode/plugin";
import { setupV1 } from "./v1.ts";
import { setupV2 } from "./v2.ts";

export default {
  ...Plugin.define({
    id: "active-devcontainer",
    setup: setupV2,
  }),
  server: setupV1,
};
