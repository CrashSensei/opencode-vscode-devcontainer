import { describe, expect, it, vi } from "vitest";

import { registerTui } from "../src/tui.js";

interface RegisteredCommand {
  id: string;
  slash?: { name: string; arguments?: true };
  run(input?: string): Promise<void> | void;
}

function setup() {
  const execute = vi.fn(async ({ input }: { input: string }) => ({
    text: `result:${input}`,
  }));
  const show = vi.fn();
  let layer:
    | (() => { commands: RegisteredCommand[] })
    | undefined;
  const context = {
    location: { directory: "/project" },
    client: {
      rpc: () => ({ execute }),
    },
    keymap: {
      layer: (factory: () => { commands: RegisteredCommand[] }) => {
        layer = factory;
      },
    },
    ui: { toast: { show } },
  };

  const registeredCleanup = registerTui(context as never);
  const command = layer!().commands[0];
  return { command, execute, registeredCleanup, show };
}

describe("TUI plugin", () => {
  it("registers a slash command that reports RPC results through toasts", async () => {
    const { command, execute, registeredCleanup, show } = setup();

    expect(command).toMatchObject({
      id: "vscode-devcontainer",
      slash: { name: "vs-devcontainer", arguments: true },
    });
    expect(registeredCleanup).toBeUndefined();

    await command.run("status");
    expect(execute).toHaveBeenLastCalledWith(
      { input: "status" },
      { location: { directory: "/project" } },
    );
    expect(show).toHaveBeenLastCalledWith({
      title: "VS Devcontainer",
      message: "result:status",
      variant: "info",
    });

    await command.run("on");
    expect(show).toHaveBeenLastCalledWith({
      title: "VS Devcontainer",
      message: "result:on",
      variant: "success",
    });

    await command.run("off");
    expect(show).toHaveBeenLastCalledWith({
      title: "VS Devcontainer",
      message: "result:off",
      variant: "success",
    });
  });

  it.each([
    [undefined, "", "info"],
    ["", "", "info"],
    ["   ", "   ", "info"],
    [" ON ", " ON ", "success"],
    [" Off ", " Off ", "success"],
  ] as const)(
    "forwards %j unchanged and selects the %s operation toast",
    async (input, forwarded, variant) => {
      const { command, execute, show } = setup();

      await command.run(input);

      expect(execute).toHaveBeenCalledWith(
        { input: forwarded },
        { location: { directory: "/project" } },
      );
      expect(show).toHaveBeenCalledWith({
        title: "VS Devcontainer",
        message: `result:${forwarded}`,
        variant,
      });
    },
  );

  it.each([
    [new Error("Docker unavailable"), "Docker unavailable"],
    [
      { type: "rpc.unavailable", message: "RPC unavailable" },
      "RPC unavailable",
    ],
    ["transport unavailable", "transport unavailable"],
  ])("turns a rejected RPC into an error toast", async (failure, message) => {
    const { command, execute, show } = setup();
    execute.mockRejectedValueOnce(failure);

    await expect(command.run("status")).resolves.toBeUndefined();

    expect(show).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledWith({
      title: "VS Devcontainer",
      message,
      variant: "error",
    });
  });
});
