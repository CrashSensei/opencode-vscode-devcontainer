import {
  chmod,
  mkdir,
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
    await this.withLock(async () => {
      const state = await this.read();

      if (enabled) {
        state.projects[projectPath] = true;
      } else {
        delete state.projects[projectPath];
      }

      await this.write(state);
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

  private async write(state: State): Promise<void> {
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
      await rename(temporaryFile, this.stateFile);
    } catch (error) {
      await rm(temporaryFile, { force: true });
      throw error;
    }
  }

  private async withLock<T>(action: () => Promise<T>): Promise<T> {
    const token = await this.acquireLock();
    try {
      return await action();
    } finally {
      await this.releaseLock(token);
    }
  }

  private async acquireLock(): Promise<string> {
    const lockDirectory = `${this.stateFile}.lock`;
    await this.createPrivateDirectories(dirname(this.stateFile));

    while (true) {
      const token = randomUUID();
      let created = false;
      try {
        await mkdir(lockDirectory, { mode: 0o700 });
        created = true;
        await chmod(lockDirectory, 0o700);
      } catch (error) {
        if (created) {
          await rm(lockDirectory, { recursive: true, force: true });
          throw error;
        }
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
        await this.removeStaleLock(lockDirectory);
        await new Promise((resolveDelay) => setTimeout(resolveDelay, lockRetryMs));
        continue;
      }

      try {
        const ownerFile = join(lockDirectory, "owner.json");
        await writeFile(
          ownerFile,
          JSON.stringify({ pid: process.pid, token } satisfies LockOwner),
          { encoding: "utf8", flag: "wx", mode: 0o600 },
        );
        await chmod(ownerFile, 0o600);
        return token;
      } catch (error) {
        await rm(lockDirectory, { recursive: true, force: true });
        throw error;
      }
    }
  }

  private async removeStaleLock(lockDirectory: string): Promise<void> {
    let lockStat;
    try {
      lockStat = await stat(lockDirectory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }

    if (!(await this.isStaleLock(lockDirectory, lockStat.mtimeMs))) {
      return;
    }

    const cleanupDirectory = `${lockDirectory}.cleanup-${lockStat.dev}-${lockStat.ino}`;
    let cleanupCreated = false;
    try {
      await mkdir(cleanupDirectory, { mode: 0o700 });
      cleanupCreated = true;
      await chmod(cleanupDirectory, 0o700);
    } catch (error) {
      if (cleanupCreated) {
        await rm(cleanupDirectory, { recursive: true, force: true });
        throw error;
      }
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        await this.removeAbandonedCleanup(cleanupDirectory);
        return;
      }
      throw error;
    }

    try {
      let currentStat;
      try {
        currentStat = await stat(lockDirectory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
      if (
        currentStat === undefined ||
        currentStat.dev !== lockStat.dev ||
        currentStat.ino !== lockStat.ino ||
        !(await this.isStaleLock(lockDirectory, currentStat.mtimeMs))
      ) {
        return;
      }

      const quarantine = `${lockDirectory}.stale-${randomUUID()}`;
      await rename(lockDirectory, quarantine);
      await rm(quarantine, { recursive: true, force: true });
    } finally {
      await rm(cleanupDirectory, { recursive: true, force: true });
    }
  }

  private async removeAbandonedCleanup(cleanupDirectory: string): Promise<void> {
    try {
      const cleanupStat = await stat(cleanupDirectory);
      if (Date.now() - cleanupStat.mtimeMs <= staleLockAgeMs) {
        return;
      }

      const quarantine = `${cleanupDirectory}.stale-${randomUUID()}`;
      await rename(cleanupDirectory, quarantine);
      await rm(quarantine, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  private async isStaleLock(
    lockDirectory: string,
    modifiedAt: number,
  ): Promise<boolean> {
    try {
      const owner = JSON.parse(
        await readFile(join(lockDirectory, "owner.json"), "utf8"),
      ) as Partial<LockOwner>;
      if (
        typeof owner.pid !== "number" ||
        !Number.isInteger(owner.pid) ||
        typeof owner.token !== "string" ||
        owner.token.length === 0
      ) {
        return Date.now() - modifiedAt > staleLockAgeMs;
      }

      try {
        process.kill(owner.pid, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    } catch {
      return Date.now() - modifiedAt > staleLockAgeMs;
    }
  }

  private async releaseLock(token: string): Promise<void> {
    const lockDirectory = `${this.stateFile}.lock`;
    try {
      const owner = JSON.parse(
        await readFile(join(lockDirectory, "owner.json"), "utf8"),
      ) as Partial<LockOwner>;
      if (owner.pid !== process.pid || owner.token !== token) {
        return;
      }

      const quarantine = `${lockDirectory}.release-${token}`;
      await rename(lockDirectory, quarantine);
      await rm(quarantine, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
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
