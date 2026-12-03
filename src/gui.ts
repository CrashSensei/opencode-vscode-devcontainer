import { Command, Plugin } from "@opencode/plugin/gui";

const unsupportedMessage =
  "Unsupported client: /vs-devcontainer currently supports the OpenCode TUI only.";

export const registerDesktopGuard: Plugin.Setup = (context) => {
  context.add(
    Command,
    (): Command => ({
      id: "vs-devcontainer",
      title: "VS Devcontainer is unavailable in Desktop",
      slash: { name: "vs-devcontainer", arguments: true },
      run: () => {
        context.toast.show({
          variant: "error",
          title: unsupportedMessage,
        });
      },
    }),
  );
};

export default Plugin.define({
  setup: registerDesktopGuard,
});
