import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { Host } from "@opencode/plugin/host";

import plugin from "../src/index.js";
import {
  createV1Hooks,
  installV1Command,
  routeV1Bash,
  scheduleV1CommandInstallation,
  setupV1,
} from "../src/v1.js";
import {
  registerV2,
  routeV2Shell,
  setupV2,
  type V2RegistrationContext,
} from "../src/v2.js";

describe("plugin adapters", () => {
  it("exposes the official dual plugin contract", () => {
    expect(plugin.id).toBe("active-devcontainer");
    expect(plugin.setup).toBe(setupV2);
    expect(plugin.server).toBe(setupV1);
  });

  it("applies the same wrapper to V1 bash and V2 shell events", async () => {
    const router = { wrap: vi.fn(async () => "wrapped-command") };
    const v1Output = {
      args: { command: "npm test", workdir: "/project/packages/api" },
    };
    const v2Event = {
      command: "npm test",
      cwd: "/project/packages/api",
      timeout: 30_000,
      shell: "/bin/sh",
      env: {},
    };

    await routeV1Bash(router, "/project", { tool: "bash" }, v1Output);
    await routeV2Shell(router, "/project", v2Event);

    expect(v1Output.args.command).toBe("wrapped-command");
    expect(v2Event.command).toBe("wrapped-command");
    expect(router.wrap).toHaveBeenNthCalledWith(
      1,
      "/project",
      "/project/packages/api",
      "npm test",
    );
    expect(router.wrap).toHaveBeenNthCalledWith(
      2,
      "/project",
      "/project/packages/api",
      "npm test",
    );
  });

  it("leaves disabled commands unchanged in both adapters", async () => {
    const router = { wrap: vi.fn(async () => undefined) };
    const v1Output = { args: { command: "npm test" } };
    const v2Event = {
      command: "npm test",
      cwd: "/project",
      timeout: 30_000,
      shell: "/bin/sh",
      env: {},
    };

    await routeV1Bash(router, "/project", { tool: "bash" }, v1Output);
    await routeV2Shell(router, "/project", v2Event);

    expect(v1Output.args.command).toBe("npm test");
    expect(v2Event.command).toBe("npm test");
  });

  it("leaves non-bash V1 tools untouched", async () => {
    const router = { wrap: vi.fn() };
    const output = { args: { command: "ignored", workdir: "/project" } };

    await routeV1Bash(router, "/project", { tool: "read" }, output);

    expect(router.wrap).not.toHaveBeenCalled();
    expect(output.args.command).toBe("ignored");
  });

  it("propagates routing errors instead of falling back to the host", async () => {
    const failure = new Error("container unavailable");
    const router = { wrap: vi.fn(async () => Promise.reject(failure)) };
    const v1Output = { args: { command: "dangerous" } };
    const v2Event = {
      command: "dangerous",
      cwd: "/project",
      timeout: 30_000,
      shell: "/bin/sh",
      env: {},
    };

    await expect(
      routeV1Bash(router, "/project", { tool: "bash" }, v1Output),
    ).rejects.toBe(failure);
    await expect(routeV2Shell(router, "/project", v2Event)).rejects.toBe(
      failure,
    );
    expect(v1Output.args.command).toBe("dangerous");
    expect(v2Event.command).toBe("dangerous");
  });

  it("exports the server entrypoint required by package loaders", () => {
    const server = import.meta.resolve("opencode-active-devcontainer/server");

    expect(fileURLToPath(server)).toBe(
      fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    );
  });

  it("loads the raw TypeScript graph through the V2 Node Host API", async () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const entrypoint = Host.resolve({ directory: root }).server;

    expect(entrypoint).toBeDefined();
    expect(fileURLToPath(entrypoint!)).toBe(
      fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    );
    const loaded = (await Host.load(entrypoint!)) as {
      default?: { id?: string; setup?: unknown; server?: unknown };
    };
    expect(loaded.default).toMatchObject({ id: "active-devcontainer" });
    expect(loaded.default?.setup).toBeTypeOf("function");
    expect(loaded.default?.server).toBeTypeOf("function");
  });
});

describe("V1 adapter", () => {
  it.each([
    ["omitted", undefined, "/project"],
    ["empty", "", "/project"],
    ["relative", "packages/api", "/project/packages/api"],
    ["absolute", "/tmp/build", "/tmp/build"],
  ])("normalizes %s bash workdir", async (_name, workdir, expected) => {
    const router = { wrap: vi.fn(async () => "wrapped") };
    const output = { args: { command: "pwd", workdir } };

    await routeV1Bash(router, "/project", { tool: "bash" }, output);

    expect(router.wrap).toHaveBeenCalledWith("/project", expected, "pwd");
  });

  it("exposes a devcontainer tool that returns controller output", async () => {
    const execute = vi.fn(async (action?: string) => `controller:${action}`);
    const hooks = createV1Hooks(
      { wrap: vi.fn() },
      { execute },
      "/project",
    );

    await expect(
      hooks.tool!.devcontainer.execute({ action: "on" }, {} as never),
    ).resolves.toBe("controller:on");
    await expect(
      hooks.tool!.devcontainer.execute({}, {} as never),
    ).resolves.toBe("controller:undefined");
    expect(execute).toHaveBeenCalledWith("on");
    expect(execute).toHaveBeenCalledWith(undefined);
  });

  it("injects the devcontainer command into V1 config before discovery", async () => {
    const hooks = createV1Hooks(
      { wrap: vi.fn() },
      { execute: vi.fn() },
      "/project",
    );
    const config: {
      command?: Record<
        string,
        { template: string; description?: string }
      >;
    } = {};

    await hooks.config!(config as never);

    expect(config.command?.devcontainer).toEqual({
      description: "Manage routing to the active VS Code devcontainer",
      template:
        "Call the `devcontainer` tool with action `$ARGUMENTS`. Use `status` when no argument is provided. Return the tool result verbatim.",
    });
  });

  it("preserves a user-defined V1 devcontainer command", async () => {
    const hooks = createV1Hooks(
      { wrap: vi.fn() },
      { execute: vi.fn() },
      "/project",
    );
    const existing = { template: "user command", description: "custom" };
    const config = { command: { devcontainer: existing } };

    await hooks.config!(config as never);

    expect(config.command.devcontainer).toBe(existing);
  });

  it("returns hooks before client.path.get can resolve", async () => {
    const get = vi.fn(() => new Promise<never>(() => undefined));

    const outcome = await Promise.race([
      setupV1({
        directory: "/project",
        client: { path: { get } },
      } as never),
      new Promise<"blocked">((resolve) =>
        setImmediate(() => resolve("blocked")),
      ),
    ]);

    expect(outcome).not.toBe("blocked");
    if (outcome === "blocked") throw new Error("setupV1 blocked on client RPC");
    expect(outcome["tool.execute.before"]).toBeTypeOf("function");
    expect(outcome.tool?.devcontainer).toBeDefined();
  });

  it("installs the packaged shim in a controlled background task", async () => {
    const config = await mkdtemp(path.join(tmpdir(), "ocdc-v1-config-"));
    const get = vi.fn(async () => ({
      data: {
        state: "/state",
        config,
        worktree: "/project",
        directory: "/project",
      },
    }));
    let run: (() => void) | undefined;
    const report = vi.fn();

    const completion = scheduleV1CommandInstallation(
      { path: { get } },
      {
        schedule: (task) => (run = task),
        report,
      },
    );

    expect(get).not.toHaveBeenCalled();
    run!();
    await completion;
    expect(get).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
    await expect(
      readFile(path.join(config, "command", "devcontainer.md"), "utf8"),
    ).resolves.toMatch(
      /^---\ndescription: .+\n---\n<!-- managed-by: opencode-active-devcontainer -->/,
    );
  });

  it("reports a background command collision without rejecting", async () => {
    const config = await mkdtemp(path.join(tmpdir(), "ocdc-v1-config-"));
    const destination = path.join(config, "command", "devcontainer.md");
    await import("node:fs/promises").then((fs) =>
      fs.mkdir(path.dirname(destination), { recursive: true }),
    );
    await writeFile(destination, "user command");
    let run: (() => void) | undefined;
    const report = vi.fn();

    const completion = scheduleV1CommandInstallation(
      {
        path: {
          get: async () => ({ data: { config } }),
        },
      },
      {
        schedule: (task) => (run = task),
        report,
      },
    );

    run!();
    await expect(completion).resolves.toBeUndefined();
    expect(report).toHaveBeenCalledOnce();
    expect(report.mock.calls[0]?.[0]).toMatchObject({
      message: expect.stringContaining("Refusing to overwrite"),
    });
    await expect(readFile(destination, "utf8")).resolves.toBe("user command");
  });
});

describe("V1 command shim", () => {
  it("creates and updates only its managed command", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-command-"));
    const marker = "<!-- managed-by: opencode-active-devcontainer -->";

    await installV1Command(root, `${marker}\nmanaged v1`);
    await installV1Command(root, `${marker}\nmanaged v2`);

    expect(
      await readFile(path.join(root, "command", "devcontainer.md"), "utf8"),
    ).toBe(`${marker}\nmanaged v2`);
  });

  it("refuses to overwrite an unrelated command", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-command-"));
    const destination = path.join(root, "command", "devcontainer.md");
    await import("node:fs/promises").then((fs) =>
      fs.mkdir(path.dirname(destination), { recursive: true }),
    );
    await writeFile(destination, "user command");

    await expect(
      installV1Command(
        root,
        "<!-- managed-by: opencode-active-devcontainer -->\nmanaged",
      ),
    ).rejects.toThrow("Refusing to overwrite");
    await expect(readFile(destination, "utf8")).resolves.toBe("user command");
  });
});

describe("V2 adapter", () => {
  it("registers shell routing and returns command results through a synthetic message", async () => {
    const disposeShell = vi.fn(async () => undefined);
    const disposeCommand = vi.fn(async () => undefined);
    let shellHook: ((event: {
      command: string;
      cwd: string;
      timeout: number;
      shell: string;
      env: Record<string, string | undefined>;
    }) => Promise<void>) | undefined;
    type CommandEditor = Parameters<
      Parameters<V2RegistrationContext["command"]["transform"]>[0]
    >[0];
    type CommandDefinition = Parameters<CommandEditor["add"]>[0];
    let command: CommandDefinition | undefined;
    const synthetic = vi.fn(async () => ({}) as never);
    const context: V2RegistrationContext = {
      shell: {
        hook: vi.fn(async (name, callback) => {
          expect(name).toBe("create.before");
          shellHook = callback;
          return { dispose: disposeShell };
        }),
      },
      command: {
        transform: vi.fn(async (transform) => {
          transform({
            add: (definition: CommandDefinition) => (command = definition),
          });
          return { dispose: disposeCommand };
        }),
      },
      session: { synthetic },
    };
    const router = { wrap: vi.fn(async () => "wrapped") };
    const execute = vi.fn(async (action?: string) => `result:${action}`);

    const cleanup = await registerV2(
      context,
      router,
      { execute },
      "/project",
    );
    const event = {
      command: "npm test",
      cwd: "/project",
      timeout: 30_000,
      shell: "/bin/sh",
      env: {},
    };
    await shellHook!(event);
    expect(event.command).toBe("wrapped");
    expect(command).toMatchObject({
      name: "devcontainer",
      description: expect.any(String),
    });

    for (const action of ["on", "off", "status", ""]) {
      await command!.execute({
        sessionID: "session-1",
        prompt: { text: action },
        delivery: "steer",
      } as never);
    }
    expect(execute.mock.calls).toEqual([
      ["on"],
      ["off"],
      ["status"],
      [""],
    ]);
    expect(synthetic).toHaveBeenLastCalledWith({
      sessionID: "session-1",
      text: "result:",
    });

    await cleanup();
    expect(disposeShell).toHaveBeenCalledOnce();
    expect(disposeCommand).toHaveBeenCalledOnce();
  });
});
