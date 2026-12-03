import { mkdtemp, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  Controller,
  parseOperation,
  type Operation,
} from "../src/controller.js";

const project = "/host/project";
const fullId = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function target(id = fullId, name = "project-dev") {
  return {
    selection: { id, name, match: "label" as const },
    containerRoot: "/workspaces/project",
  };
}

describe("parseOperation", () => {
  it.each([
    [undefined, "status"],
    ["", "status"],
    ["   ", "status"],
    [" ON ", "on"],
    ["Off", "off"],
    [" STATUS\t", "status"],
  ] satisfies Array<[string | undefined, Operation]>) (
    "parses %j as %s",
    (input, expected) => {
      expect(parseOperation(input)).toBe(expected);
    },
  );

  it("rejects unsupported operations with usage", () => {
    expect(() => parseOperation("restart")).toThrow(
      "Usage: /vs-devcontainer on|off|status",
    );
  });
});

describe("Controller", () => {
  it("disables the canonical project without Docker or container resolution", async () => {
    const calls: string[] = [];
    const root = await mkdtemp(join(tmpdir(), "controller-project-"));
    const realProject = join(root, "real-project");
    const linkedProject = join(root, "linked-project");
    await mkdir(realProject);
    await symlink(realProject, linkedProject);
    const controller = new Controller(linkedProject, {
      state: {
        isEnabled: async () => {
          calls.push("isEnabled");
          return true;
        },
        setEnabled: async (receivedProject, enabled) => {
          calls.push(`set:${receivedProject}:${enabled}`);
        },
      },
      router: {
        resolve: async () => {
          calls.push("resolve");
          return target();
        },
      },
      run: async () => {
        calls.push("run");
        return { code: 0, stdout: "", stderr: "" };
      },
    });

    await expect(controller.execute("off")).resolves.toBe(
      `Devcontainer routing disabled for ${realProject}.`,
    );
    expect(calls).toEqual([`set:${realProject}:false`]);
  });

  it("reports disabled status without Docker or container resolution", async () => {
    const calls: string[] = [];
    const controller = new Controller(project, {
      state: {
        isEnabled: async (receivedProject) => {
          calls.push(`enabled:${receivedProject}`);
          return false;
        },
        setEnabled: async () => {
          calls.push("set");
        },
      },
      router: {
        resolve: async () => {
          calls.push("resolve");
          return target();
        },
      },
      run: async () => {
        calls.push("run");
        return { code: 0, stdout: "", stderr: "" };
      },
    });

    await expect(controller.execute()).resolves.toBe(
      "Devcontainer routing is disabled for /host/project.",
    );
    expect(calls).toEqual(["enabled:/host/project"]);
  });

  it("reports the current enabled container with its full ID and workspace", async () => {
    const controller = new Controller("/host/my project", {
      state: {
        isEnabled: async () => true,
        setEnabled: async () => undefined,
      },
      router: {
        resolve: async () => ({
          ...target(),
          containerRoot: "/workspaces/my project",
        }),
      },
    });

    await expect(controller.execute("status")).resolves.toBe(
      [
        "Devcontainer routing enabled for /host/my project.",
        `Container: project-dev (${fullId})`,
        "Container workspace: /workspaces/my project",
        "Shell tool workdir: use the host path /host/my project (or a descendant), not the container workspace path; the plugin maps it automatically.",
      ].join("\n"),
    );
  });

  it("reports enabled-but-unavailable status without disabling the project", async () => {
    const stateChanges: boolean[] = [];
    const controller = new Controller(project, {
      state: {
        isEnabled: async () => true,
        setEnabled: async (_project, enabled) => {
          stateChanges.push(enabled);
        },
      },
      router: {
        resolve: async () => {
          throw new Error("No running Dev Container matches /host/project");
        },
      },
      run: async () => {
        throw new Error("Docker must not be checked directly");
      },
    });

    await expect(controller.execute("status")).resolves.toBe(
      "Devcontainer routing is enabled but unavailable for /host/project: No running Dev Container matches /host/project",
    );
    expect(stateChanges).toEqual([]);
  });

  it("validates in order and persists only after the exact-ID resolution probe", async () => {
    const calls: string[] = [];
    const controller = new Controller(project, {
      state: {
        isEnabled: async () => false,
        setEnabled: async (receivedProject, enabled) => {
          calls.push(`set:${receivedProject}:${enabled}`);
        },
      },
      router: {
        resolve: async (receivedProject) => {
          calls.push(`resolve:${receivedProject}`);
          return target();
        },
      },
      run: async (command, args) => {
        calls.push(`${command} ${args.join(" ")}`);
        return { code: 0, stdout: "ok\n", stderr: "" };
      },
    });

    await expect(controller.execute(" On ")).resolves.toContain(
      `Container: project-dev (${fullId})`,
    );
    expect(calls).toEqual([
      "docker version",
      "devcontainer --version",
      "resolve:/host/project",
      "set:/host/project:true",
    ]);
  });

  it("revalidates repeated activation and reports a replacement container", async () => {
    const calls: string[] = [];
    const resolutions = [target("old-full-id", "old-dev"), target("new-full-id", "new-dev")];
    const controller = new Controller(project, {
      state: {
        isEnabled: async () => true,
        setEnabled: async (_project, enabled) => {
          calls.push(`set:${enabled}`);
        },
      },
      router: {
        resolve: async () => {
          calls.push("resolve");
          return resolutions.shift()!;
        },
      },
      run: async (command, args) => {
        calls.push(`${command} ${args.join(" ")}`);
        return { code: 0, stdout: "ok\n", stderr: "" };
      },
    });

    await expect(controller.execute("on")).resolves.toContain(
      "Container: old-dev (old-full-id)",
    );
    await expect(controller.execute("on")).resolves.toContain(
      "Container: new-dev (new-full-id)",
    );
    expect(calls).toEqual([
      "docker version",
      "devcontainer --version",
      "resolve",
      "set:true",
      "docker version",
      "devcontainer --version",
      "resolve",
      "set:true",
    ]);
  });

  it.each([
    {
      name: "Docker daemon exits unsuccessfully",
      failure: { code: 1, stdout: "", stderr: "daemon unavailable" },
      expected: /Cannot communicate with Docker.*daemon unavailable/,
    },
    {
      name: "Docker executable cannot start",
      failure: new Error("spawn docker ENOENT"),
      expected: /Cannot communicate with Docker.*spawn docker ENOENT/,
    },
  ])("does not mutate state when $name", async ({ failure, expected }) => {
    const calls: string[] = [];
    const controller = new Controller(project, {
      state: {
        isEnabled: async () => false,
        setEnabled: async () => {
          calls.push("set");
        },
      },
      router: {
        resolve: async () => {
          calls.push("resolve");
          return target();
        },
      },
      run: async () => {
        calls.push("docker");
        if (failure instanceof Error) throw failure;
        return failure;
      },
    });

    await expect(controller.execute("on")).rejects.toThrow(expected);
    expect(calls).toEqual(["docker"]);
  });

  it.each([
    {
      name: "version command exits unsuccessfully",
      failure: { code: 2, stdout: "", stderr: "unknown command" },
      expected: /Compatible Dev Containers CLI 0\.91\.0 or newer is required.*unknown command/,
    },
    {
      name: "executable cannot start",
      failure: new Error("spawn devcontainer ENOENT"),
      expected: /Compatible Dev Containers CLI 0\.91\.0 or newer is required.*spawn devcontainer ENOENT/,
    },
  ])("does not mutate state when the Dev Containers CLI $name", async ({ failure, expected }) => {
    const calls: string[] = [];
    const controller = new Controller(project, {
      state: {
        isEnabled: async () => false,
        setEnabled: async () => {
          calls.push("set");
        },
      },
      router: {
        resolve: async () => {
          calls.push("resolve");
          return target();
        },
      },
      run: async (command) => {
        calls.push(command);
        if (command === "docker") return { code: 0, stdout: "ok\n", stderr: "" };
        if (failure instanceof Error) throw failure;
        return failure;
      },
    });

    await expect(controller.execute("on")).rejects.toThrow(expected);
    expect(calls).toEqual(["docker", "devcontainer"]);
  });

  it("does not mutate state when exact-ID capability probing fails", async () => {
    const calls: string[] = [];
    const controller = new Controller(project, {
      state: {
        isEnabled: async () => false,
        setEnabled: async () => {
          calls.push("set");
        },
      },
      router: {
        resolve: async () => {
          calls.push("resolve");
          throw new Error(
            "A compatible Dev Containers CLI with exec --container-id support is required",
          );
        },
      },
      run: async (command) => {
        calls.push(command);
        return { code: 0, stdout: "ok\n", stderr: "" };
      },
    });

    await expect(controller.execute("on")).rejects.toThrow(
      "exec --container-id support is required",
    );
    expect(calls).toEqual(["docker", "devcontainer", "resolve"]);
  });
});
