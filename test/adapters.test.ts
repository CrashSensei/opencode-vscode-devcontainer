import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { Host } from "@opencode/plugin/host";

import plugin from "../src/index.js";
import {
  createV1Hooks,
  defaultV1ConfigDirectory,
  installV1Command,
  routeV1Bash,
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
    expect(plugin.id).toBe("vscode-devcontainer");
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
    const server = import.meta.resolve("opencode-vscode-devcontainer/server");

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
    expect(loaded.default).toMatchObject({ id: "vscode-devcontainer" });
    expect(loaded.default?.setup).toBeTypeOf("function");
    expect(loaded.default?.server).toBeTypeOf("function");
  });
});

describe("V1 adapter", () => {
  it("prefers OPENCODE_CONFIG_DIR for the V1 config directory", () => {
    expect(
      defaultV1ConfigDirectory(
        "linux",
        "/home/me",
        "/xdg",
        "/override",
      ),
    ).toBe("/override");
  });

  it("uses XDG_CONFIG_HOME for the V1 config directory", () => {
    expect(defaultV1ConfigDirectory("linux", "/home/me", "/config")).toBe(
      "/config/opencode",
    );
  });

  it("uses the xdg-basedir fallback on Linux and macOS", () => {
    expect(defaultV1ConfigDirectory("linux", "/home/me")).toBe(
      "/home/me/.config/opencode",
    );
    expect(defaultV1ConfigDirectory("darwin", "/Users/me")).toBe(
      "/Users/me/.config/opencode",
    );
  });

  it("treats an empty XDG_CONFIG_HOME as unset", () => {
    expect(defaultV1ConfigDirectory("linux", "/home/me", "")).toBe(
      "/home/me/.config/opencode",
    );
  });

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

  it("exposes only the VS Code devcontainer tool", async () => {
    const execute = vi.fn(async (action?: string) => `controller:${action}`);
    const hooks = createV1Hooks(
      { wrap: vi.fn() },
      { execute },
      "/project",
    );

    await expect(
      hooks.tool!.vs_devcontainer.execute({ action: "on" }, {} as never),
    ).resolves.toBe("controller:on");
    await expect(
      hooks.tool!.vs_devcontainer.execute({}, {} as never),
    ).resolves.toBe("controller:undefined");
    expect(execute).toHaveBeenCalledWith("on");
    expect(execute).toHaveBeenCalledWith(undefined);
    expect(hooks.tool).not.toHaveProperty("devcontainer");
  });

  it("does not inject a runtime command after V1 command discovery", () => {
    const hooks = createV1Hooks(
      { wrap: vi.fn() },
      { execute: vi.fn() },
      "/project",
    );

    expect(hooks.config).toBeUndefined();
  });

  it("persists the shim before returning hooks without client RPC", async () => {
    const configRoot = await mkdtemp(path.join(tmpdir(), "ocdc-v1-home-"));
    vi.stubEnv("OPENCODE_CONFIG_DIR", configRoot);
    vi.stubEnv("XDG_CONFIG_HOME", "/ignored");
    const get = vi.fn(() => {
      throw new Error("client.path.get must not run during setup");
    });
    try {
      const hooks = await setupV1({
        directory: "/project",
        client: { path: { get } },
      } as never);

      expect(hooks["tool.execute.before"]).toBeTypeOf("function");
      expect(hooks.tool?.vs_devcontainer).toBeDefined();
      expect(get).not.toHaveBeenCalled();
      await expect(
        readFile(path.join(configRoot, "command", "vs-devcontainer.md"), "utf8"),
      ).resolves.toContain("managed-by: opencode-vscode-devcontainer");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reports a shim collision and still returns hooks", async () => {
    const config = await mkdtemp(path.join(tmpdir(), "ocdc-v1-config-"));
    const destination = path.join(config, "command", "vs-devcontainer.md");
    await import("node:fs/promises").then((fs) =>
      fs.mkdir(path.dirname(destination), { recursive: true }),
    );
    await writeFile(destination, "user command");
    vi.stubEnv("OPENCODE_CONFIG_DIR", config);
    const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const hooks = await setupV1({ directory: "/project" } as never);

      expect(hooks["tool.execute.before"]).toBeTypeOf("function");
      expect(hooks.tool?.vs_devcontainer).toBeDefined();
      expect(report).toHaveBeenCalledOnce();
      expect(report.mock.calls[0]?.[1]).toMatchObject({
        message: expect.stringContaining("Refusing to overwrite"),
      });
      await expect(readFile(destination, "utf8")).resolves.toBe("user command");
    } finally {
      report.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe("V1 command shim", () => {
  it("creates and updates only its managed command", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-command-"));
    const marker = "<!-- managed-by: opencode-vscode-devcontainer -->";
    const legacy = path.join(root, "command", "devcontainer.md");
    await mkdir(path.dirname(legacy), { recursive: true });
    await writeFile(legacy, "legacy command remains untouched");

    await installV1Command(root, `${marker}\nmanaged v1`);
    await installV1Command(root, `${marker}\nmanaged v2`);

    expect(
      await readFile(path.join(root, "command", "vs-devcontainer.md"), "utf8"),
    ).toBe(`${marker}\nmanaged v2`);
    await expect(readFile(legacy, "utf8")).resolves.toBe(
      "legacy command remains untouched",
    );
  });

  it("refuses to overwrite an unrelated command", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-command-"));
    const destination = path.join(root, "command", "vs-devcontainer.md");
    await import("node:fs/promises").then((fs) =>
      fs.mkdir(path.dirname(destination), { recursive: true }),
    );
    await writeFile(destination, "user command");

    await expect(
      installV1Command(
        root,
        "<!-- managed-by: opencode-vscode-devcontainer -->\nmanaged",
      ),
    ).rejects.toThrow("Refusing to overwrite");
    await expect(readFile(destination, "utf8")).resolves.toBe("user command");
  });

  it("refuses a destination symlink without modifying its target", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-command-"));
    const outside = path.join(root, "outside.md");
    const commandDirectory = path.join(root, "config", "command");
    const destination = path.join(commandDirectory, "vs-devcontainer.md");
    const original =
      "<!-- managed-by: opencode-vscode-devcontainer -->\noutside target";
    await writeFile(outside, original);
    await mkdir(commandDirectory, { recursive: true });
    await symlink(outside, destination);

    await expect(
      installV1Command(
        path.join(root, "config"),
        "<!-- managed-by: opencode-vscode-devcontainer -->\nreplacement",
      ),
    ).rejects.toThrow("symlink");
    await expect(readFile(outside, "utf8")).resolves.toBe(original);
  });

  it("atomically replaces a raced destination symlink without touching its target", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-command-race-"));
    const commandDirectory = path.join(root, "command");
    const destination = path.join(commandDirectory, "vs-devcontainer.md");
    const outside = path.join(root, "outside.md");
    const marker = "<!-- managed-by: opencode-vscode-devcontainer -->";
    await mkdir(commandDirectory);
    await writeFile(destination, `${marker}\nold`);
    await writeFile(outside, "outside must not change");
    let raced = false;

    await installV1Command(root, `${marker}\nnew`, async () => {
      raced = true;
      await rm(destination);
      await symlink(outside, destination);
    });

    expect(raced).toBe(true);
    await expect(readFile(outside, "utf8")).resolves.toBe("outside must not change");
    await expect(readFile(destination, "utf8")).resolves.toBe(`${marker}\nnew`);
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
      name: "vs-devcontainer",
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
