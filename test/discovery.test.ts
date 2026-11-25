import { describe, expect, it } from "vitest";

import { resolve } from "node:path";

import { discoverContainer } from "../src/discovery.js";
import {
  assertSuccess,
  runProcess,
  type Run,
  type RunResult,
} from "../src/process.js";

interface InspectContainer {
  Id: string;
  Name: string;
  State: { Running: boolean };
  Config: { Labels?: Record<string, string> | null };
  Mounts: Array<{ Type: string; Source: string; Destination: string }>;
}

const success = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" });

function scriptedRunner(results: readonly RunResult[]) {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  let index = 0;
  const run: Run = async (command, args) => {
    calls.push({ command, args });
    const result = results[index++];
    if (
      args.includes("label=devcontainer.metadata") &&
      (!result ||
        result.code !== 0 ||
        result.stdout.startsWith("[") ||
        result.stdout === "not-json")
    ) {
      index -= 1;
      return success();
    }
    if (!result) {
      throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
    }
    return result;
  };
  return { calls, run };
}

function inspect(containers: readonly InspectContainer[]): RunResult {
  return success(JSON.stringify(containers));
}

describe("process runner", () => {
  it("passes arguments literally without shell interpolation", async () => {
    const argument = "project with spaces; $(touch should-not-run)";
    const result = await runProcess(process.execPath, [
      "-e",
      "process.stdout.write(process.argv[1])",
      argument,
    ]);

    expect(assertSuccess(result, "Node probe").stdout).toBe(argument);
  });

  it("reports command failures with their stderr", async () => {
    const result = await runProcess(process.execPath, [
      "-e",
      "process.stderr.write('broken'); process.exit(7)",
    ]);

    expect(() => assertSuccess(result, "Node probe")).toThrow(
      "Node probe failed with exit code 7: broken",
    );
  });

  it("terminates and distinguishes timed-out processes", async () => {
    await expect(
      runProcess(
        process.execPath,
        ["-e", "setInterval(() => {}, 1_000)"],
        { timeoutMs: 25 },
      ),
    ).rejects.toMatchObject({
      name: "ProcessTimeoutError",
      message: expect.stringContaining("timed out after 25ms"),
    });
  });

  it("terminates and distinguishes aborted processes", async () => {
    const controller = new AbortController();
    const result = runProcess(
      process.execPath,
      ["-e", "setInterval(() => {}, 1_000)"],
      { signal: controller.signal, timeoutMs: 1_000 },
    );
    controller.abort();

    await expect(result).rejects.toMatchObject({
      name: "ProcessAbortError",
      message: expect.stringContaining("was aborted"),
    });
  });
});

describe("discoverContainer", () => {
  it("rechecks running containers once when a listed container disappears before inspection", async () => {
    let listingRound = 0;
    const calls: Array<readonly string[]> = [];
    const run: Run = async (_command, args) => {
      calls.push(args);
      if (args[0] === "ps") {
        const isLocalFolder = args.includes("label=devcontainer.local_folder");
        if (isLocalFolder) listingRound += 1;
        return success(listingRound === 1 && isLocalFolder ? "stale-id\n" : "");
      }
      if (args[0] === "inspect") {
        return {
          code: 1,
          stdout: "",
          stderr: "Error: No such object: stale-id",
        };
      }
      throw new Error(`Unexpected command: ${args.join(" ")}`);
    };

    await expect(discoverContainer("/host/project", run)).rejects.toThrow(
      "No running Dev Container matches",
    );
    expect(calls.filter((args) => args[0] === "ps")).toHaveLength(6);
    expect(calls.filter((args) => args[0] === "inspect")).toHaveLength(1);
  });

  it("prefers one exact local-folder label and captures its config", async () => {
    const project = resolve("/host/project");
    const runner = scriptedRunner([
      success("exact-short\n"),
      success("exact-short\n"),
      success("fallback-short\n"),
      inspect([
        {
          Id: "exact-full",
          Name: "/project-devcontainer",
          State: { Running: true },
          Config: {
            Labels: {
              "devcontainer.local_folder": project,
              "devcontainer.config_file": "/host/project/.devcontainer/devcontainer.json",
            },
          },
          Mounts: [],
        },
        {
          Id: "fallback-full",
          Name: "/broad-mount",
          State: { Running: true },
          Config: {
            Labels: { "devcontainer.metadata": "[{}]" },
          },
          Mounts: [
            { Type: "bind", Source: "/host", Destination: "/host-mount" },
          ],
        },
      ]),
    ]);

    await expect(discoverContainer(project, runner.run)).resolves.toEqual({
      id: "exact-full",
      name: "project-devcontainer",
      configPath: "/host/project/.devcontainer/devcontainer.json",
      match: "label",
    });
    expect(runner.calls).toEqual([
      {
        command: "docker",
        args: [
          "ps",
          "--filter",
          "label=devcontainer.local_folder",
          "--format",
          "{{.ID}}",
        ],
      },
      {
        command: "docker",
        args: [
          "ps",
          "--filter",
          "label=devcontainer.config_file",
          "--format",
          "{{.ID}}",
        ],
      },
      {
        command: "docker",
        args: [
          "ps",
          "--filter",
          "label=devcontainer.metadata",
          "--format",
          "{{.ID}}",
        ],
      },
      {
        command: "docker",
        args: ["inspect", "exact-short", "fallback-short"],
      },
    ]);
  });

  it("omits configPath when the exact container has no config label", async () => {
    const project = resolve("/host/no-config");
    const runner = scriptedRunner([
      success("short\n"),
      success(),
      inspect([
        {
          Id: "full",
          Name: "/no-config",
          State: { Running: true },
          Config: { Labels: { "devcontainer.local_folder": project } },
          Mounts: [],
        },
      ]),
    ]);

    await expect(discoverContainer(project, runner.run)).resolves.toEqual({
      id: "full",
      name: "no-config",
      match: "label",
    });
  });

  it("uses the longest containing bind mount and POSIX mapping", async () => {
    const project = resolve("/host/projects/my app");
    const runner = scriptedRunner([
      success(),
      success("short\n"),
      inspect([
        {
          Id: "full",
          Name: "/mounted",
          State: { Running: true },
          Config: {
            Labels: { "devcontainer.config_file": "/host/config.json" },
          },
          Mounts: [
            { Type: "bind", Source: "/host", Destination: "/mnt/host" },
            {
              Type: "bind",
              Source: "/host/projects",
              Destination: "/workspaces",
            },
            { Type: "volume", Source: project, Destination: "/ignored" },
          ],
        },
      ]),
    ]);

    await expect(discoverContainer(project, runner.run)).resolves.toEqual({
      id: "full",
      name: "mounted",
      configPath: "/host/config.json",
      match: "mount",
      containerProjectRoot: "/workspaces/my app",
    });
  });

  it("rejects an unrelated container even when it mounts the project", async () => {
    const project = resolve("/host/project");
    const runner = scriptedRunner([
      success("stale-short\n"),
      success(),
      inspect([
        {
          Id: "unrelated-full",
          Name: "/unrelated",
          State: { Running: true },
          Config: { Labels: {} },
          Mounts: [
            { Type: "bind", Source: project, Destination: "/workspace" },
          ],
        },
      ]),
    ]);

    await expect(discoverContainer(project, runner.run)).rejects.toThrow(
      `No running Dev Container matches ${project}`,
    );
  });

  it("reports no match when no labelled containers are running", async () => {
    const project = resolve("/host/missing");
    const runner = scriptedRunner([success(), success()]);

    await expect(discoverContainer(project, runner.run)).rejects.toThrow(
      `No running Dev Container matches ${project}`,
    );
    expect(runner.calls).toHaveLength(3);
  });

  it("reports every exact-match ID as ambiguous", async () => {
    const project = resolve("/host/project");
    const runner = scriptedRunner([
      success("one\ntwo\n"),
      success(),
      inspect([
        {
          Id: "full-one",
          Name: "/one",
          State: { Running: true },
          Config: { Labels: { "devcontainer.local_folder": project } },
          Mounts: [],
        },
        {
          Id: "full-two",
          Name: "/two",
          State: { Running: true },
          Config: { Labels: { "devcontainer.local_folder": project } },
          Mounts: [],
        },
      ]),
    ]);

    await expect(discoverContainer(project, runner.run)).rejects.toThrow(
      /Ambiguous.*exact.*full-one.*full-two/i,
    );
  });

  it("reports every fallback container ID as ambiguous", async () => {
    const project = resolve("/host/project");
    const mounted = (id: string): InspectContainer => ({
      Id: id,
      Name: `/${id}`,
      State: { Running: true },
      Config: { Labels: { "devcontainer.config_file": `/configs/${id}.json` } },
      Mounts: [{ Type: "bind", Source: "/host", Destination: "/workspace" }],
    });
    const runner = scriptedRunner([
      success(),
      success("one\ntwo\n"),
      inspect([mounted("full-one"), mounted("full-two")]),
    ]);

    await expect(discoverContainer(project, runner.run)).rejects.toThrow(
      /Ambiguous.*mount.*full-one.*full-two/i,
    );
  });

  it("excludes stopped containers returned by inspection", async () => {
    const project = resolve("/host/project");
    const runner = scriptedRunner([
      success("short\n"),
      success(),
      inspect([
        {
          Id: "stopped-full",
          Name: "/stopped",
          State: { Running: false },
          Config: { Labels: { "devcontainer.local_folder": project } },
          Mounts: [],
        },
      ]),
    ]);

    await expect(discoverContainer(project, runner.run)).rejects.toThrow(
      `No running Dev Container matches ${project}`,
    );
  });

  it("describes Docker listing and inspection failures", async () => {
    const listFailure: RunResult = {
      code: 1,
      stdout: "",
      stderr: "daemon unavailable",
    };
    await expect(
      discoverContainer("/host/project", scriptedRunner([listFailure]).run),
    ).rejects.toThrow(
      "Docker container listing failed with exit code 1: daemon unavailable",
    );

    const inspectFailure: RunResult = {
      code: 2,
      stdout: "",
      stderr: "container disappeared",
    };
    await expect(
      discoverContainer(
        "/host/project",
        scriptedRunner([success("short\n"), success(), inspectFailure]).run,
      ),
    ).rejects.toThrow(
      "Docker container inspection failed with exit code 2: container disappeared",
    );
  });

  it("treats malformed inspection JSON as an error rather than host fallback", async () => {
    const runner = scriptedRunner([
      success("short\n"),
      success(),
      success("not-json"),
    ]);

    await expect(discoverContainer("/host/project", runner.run)).rejects.toThrow(
      "Cannot parse Docker inspect output",
    );
  });

  it.each([
    ["entry", null, "entry 0 must be an object"],
    [
      "Id",
      { Id: 7, Name: "/bad", State: { Running: true }, Config: { Labels: {} }, Mounts: [] },
      "entry 0.Id must be a string",
    ],
    [
      "Name",
      { Id: "id", State: { Running: true }, Config: { Labels: {} }, Mounts: [] },
      "entry 0.Name must be a string",
    ],
    [
      "State.Running",
      { Id: "id", Name: "/bad", State: { Running: "yes" }, Config: { Labels: {} }, Mounts: [] },
      "entry 0.State.Running must be a boolean",
    ],
    [
      "Config.Labels",
      { Id: "id", Name: "/bad", State: { Running: true }, Config: { Labels: [] }, Mounts: [] },
      "entry 0.Config.Labels must be null or an object of strings",
    ],
    [
      "Config",
      { Id: "id", Name: "/bad", State: { Running: true }, Config: null, Mounts: [] },
      "entry 0.Config must be an object",
    ],
    [
      "Config.Labels value",
      { Id: "id", Name: "/bad", State: { Running: true }, Config: { Labels: { bad: 7 } }, Mounts: [] },
      "entry 0.Config.Labels must be null or an object of strings",
    ],
    [
      "Mounts",
      { Id: "id", Name: "/bad", State: { Running: true }, Config: { Labels: {} }, Mounts: {} },
      "entry 0.Mounts must be an array",
    ],
    [
      "Mounts entry",
      { Id: "id", Name: "/bad", State: { Running: true }, Config: { Labels: {} }, Mounts: [{}] },
      "entry 0.Mounts[0] must contain string Type, Source, and Destination",
    ],
  ])("rejects malformed valid JSON at %s", async (_field, container, detail) => {
    const runner = scriptedRunner([
      success("short\n"),
      success(),
      success(JSON.stringify([container])),
    ]);

    await expect(discoverContainer("/host/project", runner.run)).rejects.toThrow(
      `Cannot parse Docker inspect output: ${detail}`,
    );
  });

  it("uses valid devcontainer metadata for guarded bind fallback", async () => {
    const project = resolve("/host/project");
    const runner = scriptedRunner([
      success(),
      success(),
      success("metadata-short\n"),
      inspect([
        {
          Id: "metadata-full",
          Name: "/metadata-only",
          State: { Running: true },
          Config: {
            Labels: { "devcontainer.metadata": '[{"remoteUser":"vscode"}]' },
          },
          Mounts: [
            { Type: "bind", Source: "/host", Destination: "/workspace" },
          ],
        },
      ]),
    ]);

    await expect(discoverContainer(project, runner.run)).resolves.toEqual({
      id: "metadata-full",
      name: "metadata-only",
      match: "mount",
      containerProjectRoot: "/workspace/project",
    });
  });

  it("reports metadata-only bind fallback ambiguity", async () => {
    const project = resolve("/host/project");
    const container = (id: string): InspectContainer => ({
      Id: id,
      Name: `/${id}`,
      State: { Running: true },
      Config: { Labels: { "devcontainer.metadata": "[{}]" } },
      Mounts: [{ Type: "bind", Source: project, Destination: "/workspace" }],
    });
    const runner = scriptedRunner([
      success(),
      success(),
      success("one\ntwo\n"),
      inspect([container("full-one"), container("full-two")]),
    ]);

    await expect(discoverContainer(project, runner.run)).rejects.toThrow(
      /Ambiguous.*mount.*full-one.*full-two/i,
    );
  });

  it("does not broaden fallback for malformed metadata", async () => {
    const project = resolve("/host/project");
    const runner = scriptedRunner([
      success(),
      success(),
      success("malformed-short\n"),
      inspect([
        {
          Id: "malformed-full",
          Name: "/malformed",
          State: { Running: true },
          Config: { Labels: { "devcontainer.metadata": "not-json" } },
          Mounts: [{ Type: "bind", Source: "/", Destination: "/host" }],
        },
      ]),
    ]);

    await expect(discoverContainer(project, runner.run)).rejects.toThrow(
      `No running Dev Container matches ${project}`,
    );
  });
});
