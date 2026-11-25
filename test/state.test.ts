import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const readBarrier = vi.hoisted(() => ({
  arrivals: 0,
  release: undefined as (() => void) | undefined,
  released: undefined as Promise<void> | undefined,
  stateFile: undefined as string | undefined,
}));
const replacementRace = vi.hoisted(() => ({
  cleanupComplete: undefined as (() => void) | undefined,
  injected: false,
  lockFile: undefined as string | undefined,
  replacementToken: "replacement-token",
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const synchronizedReadFile = (async (...args: unknown[]) => {
    const read = actual.readFile as unknown as (
      ...readArgs: unknown[]
    ) => Promise<unknown>;
    const result = await read(...args);

    if (String(args[0]) === readBarrier.stateFile) {
      readBarrier.arrivals += 1;
      try {
        await actual.stat(`${readBarrier.stateFile}.lock`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
        if (readBarrier.arrivals === 2) {
          readBarrier.release?.();
        }
        await readBarrier.released;
      }
    }

    return result;
  }) as typeof actual.readFile;
  const synchronizedRename = (async (...args: unknown[]) => {
    const [source, destination] = args.map(String);
    if (
      source === replacementRace.lockFile &&
      destination.includes(`${replacementRace.lockFile}.stale-`) &&
      !replacementRace.injected
    ) {
      replacementRace.injected = true;
      await actual.rm(source, { recursive: true, force: true });
      await actual.writeFile(
        source,
        JSON.stringify({
          pid: process.pid,
          token: replacementRace.replacementToken,
        }),
        { mode: 0o600 },
      );
    }
    return actual.rename(
      args[0] as Parameters<typeof actual.rename>[0],
      args[1] as Parameters<typeof actual.rename>[1],
    );
  }) as typeof actual.rename;
  const synchronizedRm = (async (...args: unknown[]) => {
    const remove = actual.rm as unknown as (
      ...removeArgs: unknown[]
    ) => Promise<void>;
    const result = await remove(...args);
    if (
      replacementRace.injected &&
      String(args[0]).includes(`${replacementRace.lockFile}.stale-`)
    ) {
      replacementRace.cleanupComplete?.();
    }
    return result;
  }) as typeof actual.rm;

  return {
    ...actual,
    readFile: synchronizedReadFile,
    rename: synchronizedRename,
    rm: synchronizedRm,
  };
});

import { canonicalPath, defaultStateFile, StateStore } from "../src/state.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "active-devcontainer-state-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("defaultStateFile", () => {
  it("uses XDG_STATE_HOME on every platform", () => {
    expect(defaultStateFile("linux", "/home/alice", "/state")).toBe(
      "/state/opencode/active-devcontainer/state.json",
    );
    expect(defaultStateFile("darwin", "/Users/alice", "/state")).toBe(
      "/state/opencode/active-devcontainer/state.json",
    );
  });

  it("uses the Linux home fallback", () => {
    expect(defaultStateFile("linux", "/home/alice", undefined)).toBe(
      "/home/alice/.local/state/opencode/active-devcontainer/state.json",
    );
  });

  it("uses the macOS home fallback", () => {
    expect(defaultStateFile("darwin", "/Users/alice", undefined)).toBe(
      "/Users/alice/Library/Application Support/opencode/active-devcontainer/state.json",
    );
  });
});

describe("canonicalPath", () => {
  it("resolves a missing path to an absolute path", async () => {
    const root = await temporaryDirectory();
    const missing = join(root, "project", "..", "missing");

    await expect(canonicalPath(missing)).resolves.toBe(resolve(root, "missing"));
  });

  it("uses the real path when the project exists", async () => {
    const root = await temporaryDirectory();
    const project = join(root, "project");
    const alias = join(root, "alias");
    await mkdir(project);
    await symlink(project, alias, "dir");

    await expect(canonicalPath(alias)).resolves.toBe(project);
  });
});

describe("StateStore", () => {
  it("defaults to disabled when the state file is absent", async () => {
    const root = await temporaryDirectory();
    const store = new StateStore(join(root, "state", "state.json"));

    await expect(store.isEnabled(join(root, "project"))).resolves.toBe(false);
  });

  it("persists enabled projects across instances with the exact state shape", async () => {
    const root = await temporaryDirectory();
    const stateFile = join(root, "state", "nested", "state.json");
    const project = join(root, "project");
    await mkdir(project);

    await new StateStore(stateFile).setEnabled(project, true);

    await expect(new StateStore(stateFile).isEnabled(project)).resolves.toBe(true);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({
      version: 1,
      projects: { [project]: true },
    });
  });

  it("removes a project when disabled", async () => {
    const root = await temporaryDirectory();
    const stateFile = join(root, "state", "state.json");
    const project = join(root, "project");
    const store = new StateStore(stateFile);

    await store.setEnabled(project, true);
    await store.setEnabled(project, false);

    await expect(new StateStore(stateFile).isEnabled(project)).resolves.toBe(false);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({
      version: 1,
      projects: {},
    });
  });

  it("stores canonical project keys", async () => {
    const root = await temporaryDirectory();
    const stateFile = join(root, "state", "state.json");
    const project = join(root, "project");
    const alias = join(root, "alias");
    await mkdir(project);
    await symlink(project, alias, "dir");

    await new StateStore(stateFile).setEnabled(alias, true);

    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({
      version: 1,
      projects: { [project]: true },
    });
  });

  it("preserves concurrent updates from separate store instances", async () => {
    const root = await temporaryDirectory();
    const stateFile = join(root, "state.json");
    const firstProject = join(root, "first");
    const secondProject = join(root, "second");
    await writeFile(stateFile, JSON.stringify({ version: 1, projects: {} }));
    readBarrier.arrivals = 0;
    readBarrier.stateFile = stateFile;
    readBarrier.released = new Promise((resolve) => {
      readBarrier.release = resolve;
    });

    try {
      await Promise.all([
        new StateStore(stateFile).setEnabled(firstProject, true),
        new StateStore(stateFile).setEnabled(secondProject, true),
      ]);
    } finally {
      readBarrier.release?.();
      readBarrier.stateFile = undefined;
    }

    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({
      version: 1,
      projects: { [firstProject]: true, [secondProject]: true },
    });
  });

  it("does not delete a replacement lock during stale cleanup", async () => {
    const root = await temporaryDirectory();
    const stateFile = join(root, "state.json");
    const lockFile = `${stateFile}.lock`;
    await writeFile(lockFile, "incomplete", { mode: 0o600 });
    await utimes(lockFile, new Date(0), new Date(0));
    replacementRace.injected = false;
    replacementRace.lockFile = lockFile;
    const cleanupCompleted = new Promise<void>((resolve) => {
      replacementRace.cleanupComplete = resolve;
    });
    const update = new StateStore(stateFile).setEnabled(
      join(root, "project"),
      true,
    );

    try {
      await cleanupCompleted;
      expect(JSON.parse(await readFile(lockFile, "utf8"))).toMatchObject({
        token: replacementRace.replacementToken,
      });
    } finally {
      replacementRace.lockFile = undefined;
      await rm(lockFile, { recursive: true, force: true });
      await update;
    }
  });

  it("reclaims an expired lock even when its PID appears live", async () => {
    const root = await temporaryDirectory();
    const stateFile = join(root, "state.json");
    const lockDirectory = `${stateFile}.lock`;
    await mkdir(lockDirectory, { mode: 0o700 });
    await writeFile(
      join(lockDirectory, "owner.json"),
      JSON.stringify({ pid: process.pid, token: "expired-token" }),
    );
    await utimes(lockDirectory, new Date(0), new Date(0));
    let pidWasConsulted = false;
    const originalKill = process.kill.bind(process);
    const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === process.pid && signal === 0) {
        pidWasConsulted = true;
        void rm(lockDirectory, { recursive: true, force: true });
        return true;
      }
      return originalKill(pid, signal);
    });

    try {
      await new StateStore(stateFile).setEnabled(join(root, "project"), true);
    } finally {
      kill.mockRestore();
    }

    expect(pidWasConsulted).toBe(false);
    await expect(stat(lockDirectory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("creates private directories and a mode 0600 state file", async () => {
    const root = await temporaryDirectory();
    const stateDirectory = join(root, "private", "nested");
    const stateFile = join(stateDirectory, "state.json");

    await new StateStore(stateFile).setEnabled(join(root, "project"), true);

    expect((await stat(stateDirectory)).mode & 0o777).toBe(0o700);
    expect((await stat(stateFile)).mode & 0o777).toBe(0o600);
  });

  it("enforces private modes despite the process umask", async () => {
    const root = await temporaryDirectory();
    const stateDirectory = join(root, "private", "nested");
    const stateFile = join(stateDirectory, "state.json");
    const previousUmask = process.umask(0o777);
    let directoryMode: number | undefined;
    let fileMode: number | undefined;

    try {
      await new StateStore(stateFile).setEnabled(join(root, "project"), true);
      directoryMode = (await stat(stateDirectory)).mode & 0o777;
      fileMode = (await stat(stateFile)).mode & 0o777;
    } finally {
      process.umask(previousUmask);
      await chmod(join(root, "private"), 0o700).catch(() => undefined);
      await chmod(stateDirectory, 0o700).catch(() => undefined);
    }

    expect(directoryMode).toBe(0o700);
    expect(fileMode).toBe(0o600);
  });

  it.each([
    ["malformed JSON", "not-json"],
    ["the wrong version", JSON.stringify({ version: 2, projects: {} })],
  ])("rejects %s without replacing it", async (_description, contents) => {
    const root = await temporaryDirectory();
    const stateFile = join(root, "state.json");
    await writeFile(stateFile, contents);
    const store = new StateStore(stateFile);

    await expect(store.isEnabled(root)).rejects.toThrow(
      `Cannot read active devcontainer state at ${stateFile}`,
    );
    await expect(store.setEnabled(root, true)).rejects.toThrow(
      `Cannot read active devcontainer state at ${stateFile}`,
    );
    await expect(readFile(stateFile, "utf8")).resolves.toBe(contents);
    await expect(stat(`${stateFile}.lock`)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
