import { Plugin } from "@opencode/plugin";

const plugin = Plugin.define({
  id: "active-devcontainer",
  setup() {},
});

export default {
  ...plugin,
  async server() {
    return {};
  },
};
