import {
  chmod,
  link,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";

interface State {
  version: 1;
  projects: Record<string, true>;
}

interface LockOwner {
  pid: number;
  token: string;
}

interface LockSnapshot {
  contents: string;
  modifiedAt: number;
}

class LockLostError extends Error {}

const emptyState = (): State => ({ version: 1, projects: {} });
const staleLockAgeMs = 30_000;
const lockRetryMs = 10;

export function defaultStateFile(
  platform: NodeJS.Platform,
  home: string,
  xdgStateHome: string | undefined,
): string {
  if (xdgStateHome) {
    return join(xdgStateHome, "opencode", "active-devcontainer", "state.json");
  }

  const stateHome =
    platform === "darwin"
      ? join(home, "Library", "Application Support")
      : join(home, ".local", "state");
  return join(stateHome, "opencode", "active-devcontainer", "state.json");
}

export async function canonicalPath(path: string): Promise<string> {
  const absolutePath = resolve(path);
  try {
    return await realpath(absolutePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return absolutePath;
    }
    throw error;
  }
}

function isState(value: unknown): value is State {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== 2 ||
    record.version !== 1 ||
    typeof record.projects !== "object" ||
    record.projects === null ||
    Array.isArray(record.projects)
  ) {
    return false;
  }

  return Object.values(record.projects).every((enabled) => enabled === true);
}

export class StateStore {
  constructor(private readonly stateFile: string) {}

  async isEnabled(project: string): Promise<boolean> {
    const [state, projectPath] = await Promise.all([
      this.read(),
      canonicalPath(project),
    ]);
    return state.projects[projectPath] === true;
  }

  async setEnabled(project: string, enabled: boolean): Promise<void> {
    const projectPath = await canonicalPath(project);
    await this.withLock(async (token) => {
      const state = await this.read();

      if (enabled) {
        state.projects[projectPath] = true;
      } else {
        delete state.projects[projectPath];
      }

      await this.write(state, token);
    });
  }

  private async read(): Promise<State> {
    let contents: string;
    try {
      contents = await readFile(this.stateFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return emptyState();
      }
      throw this.readError(error);
    }

    try {
      const state: unknown = JSON.parse(contents);
      if (!isState(state)) {
        throw new Error("Unsupported state schema");
      }
      return state;
    } catch (error) {
      throw this.readError(error);
    }
  }

  private async write(state: State, lockToken: string): Promise<void> {
    const directory = dirname(this.stateFile);
    await this.createPrivateDirectories(directory);

    const temporaryFile = join(
      directory,
      `.${basename(this.stateFile)}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      await writeFile(temporaryFile, JSON.stringify(state), {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await chmod(temporaryFile, 0o600);
      if (!(await this.ownsLock(lockToken))) {
        throw new LockLostError();
      }
      await rename(temporaryFile, this.stateFile);
    } catch (error) {
      await rm(temporaryFile, { force: true });
      throw error;
    }
  }

  private async withLock<T>(action: (token: string) => Promise<T>): Promise<T> {
    while (true) {
      const owner = await this.acquireLock();
      try {
        return await action(owner.token);
      } catch (error) {
        if (!(error instanceof LockLostError)) {
          throw error;
        }
      } finally {
        await this.releaseLock(owner.contents);
      }
    }
  }

  private async acquireLock(): Promise<LockOwner & { contents: string }> {
    const lockFile = `${this.stateFile}.lock`;
    await this.createPrivateDirectories(dirname(this.stateFile));

    while (true) {
      const token = randomUUID();
      const owner = { pid: process.pid, token } satisfies LockOwner;
      const contents = JSON.stringify(owner);
      let handle;
      try {
        handle = await open(lockFile, "wx", 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
        await this.removeStaleLock(lockFile);
        await new Promise((resolveDelay) => setTimeout(resolveDelay, lockRetryMs));
        continue;
      }

      try {
        await handle.writeFile(contents, "utf8");
        await handle.chmod(0o600);
        await handle.sync();
        return { ...owner, contents };
      } catch (error) {
        await handle.close();
        handle = undefined;
        const partialContents = await readFile(lockFile, "utf8").catch(
          () => undefined,
        );
        if (partialContents !== undefined) {
          await this.removeMatchingLock(lockFile, partialContents);
        }
        throw error;
      } finally {
        await handle?.close();
      }
    }
  }

  private async removeStaleLock(lockFile: string): Promise<void> {
    const snapshot = await this.readLock(lockFile);
    if (
      snapshot !== undefined &&
      Date.now() - snapshot.modifiedAt > staleLockAgeMs
    ) {
      await this.removeMatchingLock(lockFile, snapshot.contents);
    }
  }

  private async readLock(lockFile: string): Promise<LockSnapshot | undefined> {
    let handle;
    try {
      handle = await open(lockFile, "r");
      const lockStat = await handle.stat();
      if (!lockStat.isDirectory()) {
        const contents = await handle.readFile("utf8");
        return { contents, modifiedAt: lockStat.mtimeMs };
      }

      await handle.close();
      handle = undefined;
      const contents = await readFile(join(lockFile, "owner.json"), "utf8");
      const currentStat = await stat(lockFile);
      if (
        currentStat.dev !== lockStat.dev ||
        currentStat.ino !== lockStat.ino
      ) {
        return undefined;
      }
      return { contents, modifiedAt: currentStat.mtimeMs };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw error;
    } finally {
      await handle?.close();
    }
  }

  private async removeMatchingLock(
    lockFile: string,
    expectedContents: string,
  ): Promise<boolean> {
    const quarantine = `${lockFile}.stale-${randomUUID()}`;
    try {
      await rename(lockFile, quarantine);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return false;
      }
      throw error;
    }

    const movedLock = await this.readLock(quarantine);
    if (movedLock?.contents === expectedContents) {
      await rm(quarantine, { recursive: true, force: true });
      return true;
    }

    try {
      await link(quarantine, lockFile);
      await rm(quarantine, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
    }
    return false;
  }

  private async ownsLock(token: string): Promise<boolean> {
    const snapshot = await this.readLock(`${this.stateFile}.lock`);
    if (snapshot === undefined) {
      return false;
    }
    try {
      return (JSON.parse(snapshot.contents) as Partial<LockOwner>).token === token;
    } catch {
      return false;
    }
  }

  private async releaseLock(contents: string): Promise<void> {
    const lockFile = `${this.stateFile}.lock`;
    const snapshot = await this.readLock(lockFile);
    if (snapshot?.contents === contents) {
      await this.removeMatchingLock(lockFile, contents);
    }
  }

  private async createPrivateDirectories(directory: string): Promise<void> {
    const missingDirectories: string[] = [];
    let candidate = directory;

    while (true) {
      try {
        await stat(candidate);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }

      missingDirectories.push(candidate);
      const parent = dirname(candidate);
      if (parent === candidate) {
        break;
      }
      candidate = parent;
    }

    for (const missingDirectory of missingDirectories.reverse()) {
      try {
        await mkdir(missingDirectory, { mode: 0o700 });
        await chmod(missingDirectory, 0o700);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      }
    }
  }

  private readError(cause: unknown): Error {
    return new Error(
      `Cannot read active devcontainer state at ${this.stateFile}`,
      { cause },
    );
  }
}
