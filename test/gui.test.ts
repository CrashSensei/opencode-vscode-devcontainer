import { describe, expect, it, vi } from "vitest";

import { registerDesktopGuard } from "../src/gui.js";

interface RegisteredCommand {
  id: string;
  slash?: { name: string; arguments?: true };
  run(input?: string): void | Promise<void>;
}

describe("Desktop guard", () => {
  it.each([undefined, "status", "on"])(
    "rejects %j without server or session access",
    async (input) => {
      const show = vi.fn();
      let command: RegisteredCommand | undefined;
      const context = {
        add: (_registry: unknown, contribution: () => RegisteredCommand) => {
          command = contribution();
          return vi.fn();
        },
        toast: { show },
      };

      registerDesktopGuard(context as never);

      expect(command).toMatchObject({
        id: "vs-devcontainer",
        slash: { name: "vs-devcontainer", arguments: true },
      });
      await command!.run(input);
      expect(show).toHaveBeenCalledOnce();
      expect(show).toHaveBeenCalledWith({
        variant: "error",
        title:
          "Unsupported client: /vs-devcontainer currently supports the OpenCode TUI only.",
      });
    },
  );
});
