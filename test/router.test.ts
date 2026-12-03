import { mkdir, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  Router,
  mapContainerCwd,
  normalizeShellCwd,
  shellQuote,
} from "../src/router.js";

describe("shellQuote", () => {
  it.each([
    ["", "''"],
    ["plain", "'plain'"],
    ["two words", "'two words'"],
    ["it's", "'it'\"'\"'s'"],
    ["line one\nline two", "'line one\nline two'"],
    ["$(touch nope); && | > <", "'$(touch nope); && | > <'"],
  ])("quotes %j as one POSIX shell word", (value, expected) => {
    expect(shellQuote(value)).toBe(expected);
  });

  it("rejects NUL bytes", () => {
    expect(() => shellQuote("before\0after")).toThrow(/NUL/);
  });
});

describe("mapContainerCwd", () => {
  it("maps the project root", () => {
    expect(mapContainerCwd("/host/project", "/host/project", "/workspace/app")).toBe(
      "/workspace/app",
    );
  });

  it("maps nested host directories with POSIX separators", () => {
    expect(
      mapContainerCwd(
        "/host/project",
        "/host/project/src/deep",
        "/workspace/app",
      ),
    ).toBe("/workspace/app/src/deep");
  });

  it.each(["/host/other", "/host/project-sibling"])(
    "rejects an outside directory: %s",
    (cwd) => {
      expect(() => mapContainerCwd("/host/project", cwd, "/workspace/app")).toThrow(
        /outside/i,
      );
    },
  );
});

describe("normalizeShellCwd", () => {
  it.each([
    ["/host/project", "/workspaces/project", "/workspaces/project", "/host/project"],
    [
      "/host/project",
      "/workspaces/project/src/deep",
      "/workspaces/project",
      "/host/project/src/deep",
    ],
    [
      "/host/my app",
      "/workspaces/my app/src",
      "/workspaces/my app",
      "/host/my app/src",
    ],
    [
      "/host/project",
      "/workspaces/project//src/./deep",
      "/workspaces/project",
      "/host/project/src/deep",
    ],
    [
      "/host/project",
      "/workspaces/project-other",
      "/workspaces/project",
      "/workspaces/project-other",
    ],
    [
      "/host/project",
      "/workspaces/project/../other",
      "/workspaces/project",
      "/workspaces/project/../other",
    ],
    [
      "/host/project",
      "/host/project/src",
      "/workspaces/project",
      "/host/project/src",
    ],
  ])("maps %s and %s against %s to %s", (project, cwd, containerRoot, expected) => {
    expect(normalizeShellCwd(project, cwd, containerRoot)).toBe(expected);
  });
});

describe("Router", () => {
  it("does no discovery or process work when routing is disabled", async () => {
    let discovered = false;
    let ran = false;
    let checkedReadable = false;
    const router = new Router({
      state: { isEnabled: async () => false },
      discover: async () => {
        discovered = true;
        throw new Error("must not discover");
      },
      run: async () => {
        ran = true;
        throw new Error("must not run");
      },
      readable: async () => {
        checkedReadable = true;
        return true;
      },
    });

    await expect(router.wrap("/host/project", "/host/project", "pwd")).resolves.toBe(
      undefined,
    );
    expect({ discovered, ran, checkedReadable }).toEqual({
      discovered: false,
      ran: false,
      checkedReadable: false,
    });
  });

  it("resolves a selection with a readable config and always probes by exact ID", async () => {
    const selection = {
      id: "container-full-id",
      name: "project",
      configPath: "/host/project/.devcontainer/devcontainer.json",
      match: "label" as const,
    };
    const calls: Array<{
      command: string;
      args: readonly string[];
      options: unknown;
    }> = [];
    const run = async (
      command: string,
      args: readonly string[],
      options?: unknown,
    ) => {
      calls.push({ command, args, options });
      return { code: 0, stdout: "/workspaces/project\n", stderr: "" };
    };
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async (project, injectedRun) => {
        expect(project).toBe("/host/project");
        expect(injectedRun).toBe(run);
        return selection;
      },
      run,
      readable: async (path) => path === selection.configPath,
    });

    await expect(router.resolve("/host/project")).resolves.toEqual({
      selection,
      containerRoot: "/workspaces/project",
      configPath: selection.configPath,
    });
    expect(calls).toEqual([
      {
        command: "devcontainer",
        args: [
          "exec",
          "--container-id",
          "container-full-id",
          "--config",
          selection.configPath,
          "pwd",
        ],
        options: { timeoutMs: 30_000 },
      },
    ]);
  });

  it("returns the exact safely quoted host wrapper", async () => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-full-id",
        name: "project",
        configPath: "/host/project/.devcontainer/devcontainer.json",
        match: "label",
      }),
      run: async () => ({
        code: 0,
        stdout: "/workspaces/project\n",
        stderr: "",
      }),
      readable: async () => true,
    });

    await expect(
      router.wrap(
        "/host/project",
        "/host/project/src dir",
        `printf '%s\\n' "hello"`,
      ),
    ).resolves.toBe(
      `devcontainer exec --container-id 'container-full-id' --config '/host/project/.devcontainer/devcontainer.json' /bin/sh -lc 'cd '"'"'/workspaces/project/src dir'"'"' && printf '"'"'%s\\n'"'"' "hello"'`,
    );
  });

  it.each([
    ["nested container workdir", "/workspaces/project/src"],
    ["nonexistent container workdir", "/workspaces/project/future/output"],
  ])("normalizes a %s", async (_name, cwd) => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => ({
        code: 0,
        stdout: "/workspaces/project\n",
        stderr: "",
      }),
    });

    await expect(router.wrap("/host/project", cwd, "pwd")).resolves.toBe(
      `devcontainer exec --container-id 'container-id' /bin/sh -lc 'cd '"'"'${cwd}'"'"' && pwd'`,
    );
  });

  it("continues to map a host workdir", async () => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => ({
        code: 0,
        stdout: "/workspaces/project\n",
        stderr: "",
      }),
    });

    await expect(
      router.wrap("/host/project", "/host/project/src", "pwd"),
    ).resolves.toContain(`cd '"'"'/workspaces/project/src'"'"' && pwd`);
  });

  it("rejects a container workspace prefix sibling", async () => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => ({
        code: 0,
        stdout: "/workspaces/project\n",
        stderr: "",
      }),
    });

    await expect(
      router.wrap("/host/project", "/workspaces/project-other", "pwd"),
    ).rejects.toThrow(/outside/i);
  });

  it("rejects a normalized container workdir whose host symlink escapes the project", async () => {
    const root = await mkdtemp(join(tmpdir(), "router-container-cwd-"));
    const project = join(root, "project");
    const outside = join(root, "outside");
    await mkdir(project);
    await mkdir(outside);
    await symlink(outside, join(project, "linked-outside"));
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => ({
        code: 0,
        stdout: "/workspaces/project\n",
        stderr: "",
      }),
    });

    await expect(
      router.wrap(project, "/workspaces/project/linked-outside", "pwd"),
    ).rejects.toThrow(/outside/i);
  });

  it("omits an unreadable config from both the probe and wrapper", async () => {
    const calls: string[][] = [];
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        configPath: "/unreadable/devcontainer.json",
        match: "label",
      }),
      run: async (_command, args) => {
        calls.push([...args]);
        return { code: 0, stdout: "/workspace\n", stderr: "" };
      },
      readable: async () => false,
    });

    await expect(router.wrap("/host/project", "/host/project", "pwd")).resolves.toBe(
      `devcontainer exec --container-id 'container-id' /bin/sh -lc 'cd '"'"'/workspace'"'"' && pwd'`,
    );
    expect(calls).toEqual([
      ["exec", "--container-id", "container-id", "pwd"],
    ]);
  });

  it("still probes a mount fallback but uses its mapped container root", async () => {
    const calls: string[][] = [];
    const selection = {
      id: "fallback-id",
      name: "fallback",
      match: "mount" as const,
      containerProjectRoot: "/mounted/projects/app",
    };
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => selection,
      run: async (_command, args) => {
        calls.push([...args]);
        return { code: 0, stdout: "/probe/root\n", stderr: "" };
      },
    });

    await expect(router.resolve("/host/project")).resolves.toEqual({
      selection,
      containerRoot: "/mounted/projects/app",
    });
    expect(calls).toEqual([
      ["exec", "--container-id", "fallback-id", "pwd"],
    ]);
  });

  it("rediscovers a replacement container on every wrap call", async () => {
    let discovery = 0;
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => {
        discovery += 1;
        return {
          id: `container-${discovery}`,
          name: `container-${discovery}`,
          match: "label",
        };
      },
      run: async (_command, args) => ({
        code: 0,
        stdout: `/workspace-${args[2]?.at(-1)}\n`,
        stderr: "",
      }),
    });

    const first = await router.wrap("/host/project", "/host/project", "pwd");
    const second = await router.wrap("/host/project", "/host/project", "pwd");

    expect(first).toContain("--container-id 'container-1'");
    expect(second).toContain("--container-id 'container-2'");
    expect(discovery).toBe(2);
  });

  it("fails closed with status and disable guidance when discovery fails", async () => {
    let ran = false;
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => {
        throw new Error("no matching container");
      },
      run: async () => {
        ran = true;
        return { code: 0, stdout: "/workspace\n", stderr: "" };
      },
    });

    await expect(
      router.wrap("/host/project", "/host/project", "touch host-file"),
    ).rejects.toThrow(
      /Cannot route shell command for \/host\/project: no matching container.*\/vs-devcontainer status.*\/vs-devcontainer off/s,
    );
    expect(ran).toBe(false);
  });

  it("rejects an outside cwd after probing rather than returning a host command", async () => {
    let probes = 0;
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => {
        probes += 1;
        return { code: 0, stdout: "/workspace\n", stderr: "" };
      },
    });

    await expect(
      router.wrap("/host/project", "/host/project-sibling", "pwd"),
    ).rejects.toThrow(/outside/i);
    expect(probes).toBe(1);
  });

  it("adds exact-ID context when the probe process cannot run", async () => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => {
        throw new Error("spawn ENOENT");
      },
    });

    await expect(router.resolve("/host/project")).rejects.toThrow(
      "Cannot probe Dev Container container-id by exact container ID",
    );
  });

  it("rejects a nonzero exact-ID probe with stderr context", async () => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => ({ code: 7, stdout: "", stderr: "unsupported option" }),
    });

    await expect(router.resolve("/host/project")).rejects.toThrow(
      "Dev Container exact-ID probe for container-id failed with exit code 7: unsupported option",
    );
  });

  it("explains exact-ID CLI compatibility without hiding probe failure detail", async () => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => ({ code: 7, stdout: "", stderr: "unsupported option" }),
    });

    await expect(router.resolve("/host/project")).rejects.toThrow(
      /compatible Dev Containers CLI.*exec --container-id.*required.*0\.91\.0.*recommended.*exit code 7.*unsupported option/i,
    );
  });

  it("rejects a successful probe that returns a non-absolute path", async () => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => ({ code: 0, stdout: "relative/path\n", stderr: "" }),
    });

    await expect(router.resolve("/host/project")).rejects.toThrow(
      /exact-ID probe.*non-absolute path.*relative\/path/i,
    );
  });

  it.each([
    ["/workspace/trailing space \n", "/workspace/trailing space "],
    ["/workspace/trailing-tab\t\n", "/workspace/trailing-tab\t"],
    ["/workspace/trailing-cr\r\n", "/workspace/trailing-cr\r"],
  ])("preserves path whitespace before the pwd line ending", async (stdout, expected) => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => ({ code: 0, stdout, stderr: "" }),
    });

    await expect(router.resolve("/host/project")).resolves.toMatchObject({
      containerRoot: expected,
    });
  });

  it.each(["/workspace\nextra output\n", "/workspace"])(
    "rejects pwd output without exactly one trailing LF: %j",
    async (stdout) => {
      const router = new Router({
        state: { isEnabled: async () => true },
        discover: async () => ({
          id: "container-id",
          name: "project",
          match: "label",
        }),
        run: async () => ({ code: 0, stdout, stderr: "" }),
      });

      await expect(router.resolve("/host/project")).rejects.toThrow(
        /exactly one trailing LF/i,
      );
    },
  );

  it("rejects NUL in the original command", async () => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => ({
        id: "container-id",
        name: "project",
        match: "label",
      }),
      run: async () => ({ code: 0, stdout: "/workspace\n", stderr: "" }),
    });

    await expect(
      router.wrap("/host/project", "/host/project", "printf '\0'"),
    ).rejects.toThrow(/NUL/);
  });
});
