import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { assertSuccess, runProcess } from "../../src/process.js";
import { Router } from "../../src/router.js";

const integration = process.env.RUN_DOCKER_INTEGRATION === "1";
const suite = integration ? describe : describe.skip;
const timeout = 120_000;

let project = "";
let config = "";
let nested = "";
const containers = new Set<string>();

suite("Docker routing integration", () => {
  beforeAll(async () => {
    project = await mkdtemp(path.join(tmpdir(), "ocdc-project-"));
    config = path.join(project, ".devcontainer", "devcontainer.json");
    nested = path.join(project, "packages", "fixture");
    await mkdir(path.dirname(config), { recursive: true });
    await mkdir(nested, { recursive: true });
    await writeFile(
      config,
      `${JSON.stringify({ workspaceFolder: "/workspace/project", remoteUser: "root" })}\n`,
    );
    await writeFile(
      path.join(nested, "fixture.sh"),
      [
        "#!/bin/sh",
        "printf 'fixture:%s:%s\\n' \"$PWD\" \"$(id -u)\"",
        "printf 'fixture-stderr\\n' >&2",
        "exit 23",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
  }, timeout);

  afterEach(async () => {
    await cleanupContainers();
  }, timeout);

  afterAll(async () => {
    try {
      await cleanupContainers();
    } finally {
      if (project) await rm(project, { recursive: true, force: true });
    }
  }, timeout);

  it("discovers the full ID and executes a mounted fixture from a nested cwd", async () => {
    const container = await startContainer();
    expect(container).toMatch(/^[0-9a-f]{64}$/);
    const router = enabledRouter();

    const wrapped = await router.wrap(project, nested, "./fixture.sh");

    expect(wrapped).toContain(`devcontainer exec --container-id '${container}'`);
    const executed = await runProcess("/bin/sh", ["-lc", wrapped!], {
      timeoutMs: timeout,
    });
    expect(executed.code).toBe(23);
    expect(executed.stdout).toBe("fixture:/workspace/project/packages/fixture:0\n");
    expect(executed.stderr).toContain("fixture-stderr\n");
  }, timeout);

  it("fails closed after the selected container stops", async () => {
    const container = await startContainer();
    const router = enabledRouter();
    const marker = path.join(project, "host-side-effect");
    await expect(router.wrap(project, project, "true")).resolves.toContain(
      `--container-id '${container}'`,
    );

    await stopContainer(container);

    await expect(
      router.wrap(project, project, `touch ${JSON.stringify(marker)}`),
    ).rejects.toThrow("No running Dev Container matches");
    await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
  }, timeout);

  it("rejects two running containers with the same exact project label", async () => {
    const first = await startContainer();
    const second = await startContainer();

    const failure = await enabledRouter()
      .wrap(project, project, "true")
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("Ambiguous exact label matches");
    expect((failure as Error).message).toContain(first);
    expect((failure as Error).message).toContain(second);
  }, timeout);
});

function enabledRouter(): Router {
  return new Router({ state: { isEnabled: async () => true } });
}

async function startContainer(): Promise<string> {
  const result = assertSuccess(
    await runProcess(
      "docker",
      [
        "run",
        "--detach",
        "--rm",
        "--label",
        `devcontainer.local_folder=${project}`,
        "--label",
        `devcontainer.config_file=${config}`,
        "--mount",
        `type=bind,source=${project},target=/workspace/project`,
        "--workdir",
        "/workspace/project",
        "alpine:3.22",
        "sleep",
        "300",
      ],
      { timeoutMs: timeout },
    ),
    "Docker integration container startup",
  );
  const id = result.stdout.trim();
  if (!id) throw new Error("Docker did not return a container ID");
  containers.add(id);
  return id;
}

async function stopContainer(id: string): Promise<void> {
  const result = await runProcess("docker", ["rm", "--force", id], {
    timeoutMs: timeout,
  });
  if (result.code !== 0 && !result.stderr.includes("No such container")) {
    assertSuccess(result, `Docker integration container cleanup for ${id}`);
  }
  containers.delete(id);
}

async function cleanupContainers(): Promise<void> {
  const failures: unknown[] = [];
  for (const id of [...containers]) {
    try {
      await stopContainer(id);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) {
    throw new AggregateError(failures, "Could not clean up Docker integration containers");
  }
}
