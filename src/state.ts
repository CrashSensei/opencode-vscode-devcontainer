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
import { lock } from "proper-lockfile";

interface State {
  version: 1;
  projects: Record<string, true>;
}

const emptyState = (): State => ({ version: 1, projects: {} });

export function defaultStateFile(
  platform: NodeJS.Platform,
  home: string,
  xdgStateHome: string | undefined,
): string {
  if (xdgStateHome) {
    return join(xdgStateHome, "opencode", "vscode-devcontainer", "state.json");
  }

  const stateHome =
    platform === "darwin"
      ? join(home, "Library", "Application Support")
      : join(home, ".local", "state");
  return join(stateHome, "opencode", "vscode-devcontainer", "state.json");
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
  private readonly stateFile: string;

  constructor(stateFile: string) {
    this.stateFile = stateFile;
  }

  async isEnabled(project: string): Promise<boolean> {
    const [state, projectPath] = await Promise.all([
      this.read(),
      canonicalPath(project),
    ]);
    return state.projects[projectPath] === true;
  }

  async setEnabled(project: string, enabled: boolean): Promise<void> {
    const projectPath = await canonicalPath(project);
    await this.withLock(async (assertLockHealthy) => {
      const state = await this.read();

      if (enabled) {
        state.projects[projectPath] = true;
      } else {
        delete state.projects[projectPath];
      }

      await this.write(state, assertLockHealthy);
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

  private async write(
    state: State,
    assertLockHealthy: () => void,
  ): Promise<void> {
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
      assertLockHealthy();
      await rename(temporaryFile, this.stateFile);
    } catch (error) {
      await rm(temporaryFile, { force: true });
      throw error;
    }
  }

  private async withLock(
    action: (assertLockHealthy: () => void) => Promise<void>,
  ): Promise<void> {
    await this.createPrivateDirectories(dirname(this.stateFile));
    let compromised: Error | undefined;
    const release = await lock(this.stateFile, {
      realpath: false,
      stale: 10_000,
      update: 2_000,
      retries: {
        retries: 10,
        factor: 1.5,
        minTimeout: 25,
        maxTimeout: 250,
        randomize: true,
      },
      onCompromised(error) {
        compromised = error;
      },
    });
    const assertLockHealthy = () => {
      if (compromised) {
        throw compromised;
      }
    };

    let operationError: unknown;
    try {
      await action(assertLockHealthy);
      assertLockHealthy();
    } catch (error) {
      operationError = error;
    }

    try {
      await release();
    } catch (error) {
      operationError ??= compromised ?? error;
    }
    if (operationError) {
      throw operationError;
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
