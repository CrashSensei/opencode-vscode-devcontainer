import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { assertSuccess, runProcess } from "../../src/process.js";
import { Router } from "../../src/router.js";

const integration = process.env.RUN_DOCKER_INTEGRATION === "1";
const suite = integration ? describe : describe.skip;
const processTimeout = 30_000;
const timeoutMargin = 30_000;
// Tests allow eight sequential processes; concurrent cleanup allows one, plus margin.
const testTimeout = 8 * processTimeout + timeoutMargin;
const cleanupTimeout = processTimeout + timeoutMargin;

let project = "";
let config = "";
let nested = "";
let containerSequence = 0;
const containerNames = new Set<string>();

interface TestContainer {
  id: string;
  name: string;
}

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
  }, testTimeout);

  afterEach(async () => {
    await cleanupContainers();
  }, cleanupTimeout);

  afterAll(async () => {
    try {
      await cleanupContainers();
    } finally {
      if (project) await rm(project, { recursive: true, force: true });
    }
  }, cleanupTimeout);

  it("discovers the full ID and executes a mounted fixture from a nested cwd", async () => {
    const container = await startContainer();
    expect(container.id).toMatch(/^[0-9a-f]{64}$/);
    const router = enabledRouter();

    const wrapped = await router.wrap(project, nested, "./fixture.sh");

    expect(wrapped).toContain(`devcontainer exec --container-id '${container.id}'`);
    const executed = await runProcess("/bin/sh", ["-lc", wrapped!], {
      timeoutMs: processTimeout,
    });
    expect(executed.code).toBe(23);
    expect(executed.stdout).toBe("fixture:/workspace/project/packages/fixture:0\n");
    expect(executed.stderr).toContain("fixture-stderr\n");
  }, testTimeout);

  it("fails closed after the selected container stops", async () => {
    const container = await startContainer();
    const router = enabledRouter();
    const marker = path.join(project, "host-side-effect");
    await expect(router.wrap(project, project, "true")).resolves.toContain(
      `--container-id '${container.id}'`,
    );

    await stopContainer(container.name);

    await expect(
      router.wrap(project, project, `touch ${JSON.stringify(marker)}`),
    ).rejects.toThrow("No running Dev Container matches");
    await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
  }, testTimeout);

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
    expect((failure as Error).message).toContain(first.id);
    expect((failure as Error).message).toContain(second.id);
  }, testTimeout);
});

function enabledRouter(): Router {
  return new Router({ state: { isEnabled: async () => true } });
}

async function startContainer(): Promise<TestContainer> {
  const name = `ocdc-integration-${process.pid}-${++containerSequence}`;
  containerNames.add(name);
  const result = assertSuccess(
    await runProcess(
      "docker",
      [
        "run",
        "--detach",
        "--rm",
        "--name",
        name,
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
      { timeoutMs: processTimeout },
    ),
    "Docker integration container startup",
  );
  const id = result.stdout.trim();
  if (!id) throw new Error("Docker did not return a container ID");
  return { id, name };
}

async function stopContainer(name: string): Promise<void> {
  const result = await runProcess("docker", ["rm", "--force", name], {
    timeoutMs: processTimeout,
  });
  const missing =
    result.code !== 0 &&
    result.stdout === "" &&
    result.stderr.trim() === `Error response from daemon: No such container: ${name}`;
  if (result.code !== 0 && !missing) {
    assertSuccess(result, `Docker integration container cleanup for ${name}`);
  }
  containerNames.delete(name);
}

async function cleanupContainers(): Promise<void> {
  const results = await Promise.allSettled([...containerNames].map(stopContainer));
  const failures = results
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => result.reason as unknown);
  if (failures.length) {
    throw new AggregateError(failures, "Could not clean up Docker integration containers");
  }
}
