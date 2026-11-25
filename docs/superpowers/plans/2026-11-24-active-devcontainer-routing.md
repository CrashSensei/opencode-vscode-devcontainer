# Active Devcontainer Routing Implementation Plan

> **Status:** Implemented. This plan records the intended task sequence; review-driven corrections in the committed implementation and the design specification supersede illustrative code here.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Git-installable OpenCode plugin that keeps OpenCode state on the host while routing opted-in project shell commands into the matching running VS Code devcontainer.

**Architecture:** A repository-root TypeScript package exports the official dual V1/V2 plugin object. Thin version adapters call shared state, Docker discovery, path mapping, controller, and command-building modules; V2 uses `shell.create.before`, while V1 uses `tool.execute.before` for the built-in `bash` tool. Every enabled command rediscovers the container and is rewritten through `devcontainer exec --container-id`, with no host fallback.

**Tech Stack:** TypeScript 7, Node.js APIs, Vitest 5, `@opencode/plugin` 2.4, `@opencode-ai/plugin` 1.19, Docker CLI, `@devcontainers/cli` 0.91+

---

## File Map

- `package.json`: repository-root Git package metadata, source export, dependencies, and verification scripts.
- `package-lock.json`: reproducible npm dependency graph committed for development and CI.
- `tsconfig.json`: strict, no-emit TypeScript configuration.
- `vitest.config.ts`: unit and integration test selection.
- `src/index.ts`: official dual V1/V2 default export.
- `src/process.ts`: injectable, argument-safe subprocess runner.
- `src/state.ts`: cross-version atomic per-project activation store.
- `src/discovery.ts`: Docker container discovery and host/container mount matching.
- `src/router.ts`: path mapping, POSIX quoting, remote-root probing, and command wrapping.
- `src/controller.ts`: `on`, `off`, and `status` orchestration.
- `src/v1.ts`: OpenCode V1 hook, tool, and managed command-shim adapter.
- `src/v2.ts`: OpenCode V2 shell hook and command-transform adapter.
- `command/devcontainer.md`: V1 slash-command shim managed by the V1 adapter.
- `test/state.test.ts`: state location, persistence, permissions, and corruption tests.
- `test/discovery.test.ts`: label and mount discovery tests.
- `test/router.test.ts`: quoting, mapping, rediscovery, and fail-closed tests.
- `test/controller.test.ts`: activation lifecycle and dependency validation tests.
- `test/adapters.test.ts`: V1/V2 adapter parity and dual-export tests.
- `test/integration/docker.test.ts`: opt-in Docker and Dev Containers CLI execution tests.
- `README.md`: installation, compatibility, usage, execution boundary, and troubleshooting.
- `.gitignore`: local dependency, coverage, and temporary artifact exclusions.

### Task 1: Repository-Root Dual-Version Package

**Files:**
- Create: `package.json`
- Create: `package-lock.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `src/index.ts`
- Create: `test/adapters.test.ts`

- [ ] **Step 1: Add package and test-runner scaffolding**

Create `package.json`:

```json
{
  "name": "opencode-active-devcontainer",
  "version": "0.1.0",
  "description": "Route host OpenCode shell commands into an active VS Code devcontainer",
  "type": "module",
  "exports": {
    ".": "./src/index.ts"
  },
  "files": [
    "src",
    "command",
    "README.md",
    "LICENSE"
  ],
  "engines": {
    "node": ">=20"
  },
  "scripts": {
    "test": "vitest run --exclude test/integration/**",
    "test:integration": "vitest run test/integration",
    "typecheck": "tsc --noEmit",
    "check": "npm run typecheck && npm test",
    "pack:check": "npm pack --dry-run"
  },
  "dependencies": {
    "@opencode-ai/plugin": "^1.19.6",
    "@opencode/plugin": "^2.4.1"
  },
  "devDependencies": {
    "@types/node": "^24.10.1",
    "typescript": "^7.0.2",
    "vitest": "^5.1.1"
  },
  "keywords": [
    "opencode",
    "devcontainer",
    "docker",
    "vscode"
  ],
  "license": "MIT"
}
```

Create `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noEmit": true,
    "verbatimModuleSyntax": true,
    "types": ["node", "vitest/globals"]
  },
  "include": ["src/**/*.ts", "test/**/*.ts", "vitest.config.ts"]
}
```

Create `vitest.config.ts`:

```ts
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    clearMocks: true,
    restoreMocks: true,
  },
})
```

Create `.gitignore`:

```gitignore
node_modules/
coverage/
*.tgz
.DS_Store
```

Run `npm install` to create `package-lock.json`.

- [ ] **Step 2: Write the failing dual-export test**

Create `test/adapters.test.ts`:

```ts
import { describe, expect, it } from "vitest"
import plugin from "../src/index.js"

describe("package entrypoint", () => {
  it("exports both supported OpenCode plugin interfaces", () => {
    expect(plugin.id).toBe("active-devcontainer")
    expect(plugin.setup).toBeTypeOf("function")
    expect(plugin.server).toBeTypeOf("function")
  })
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm test -- test/adapters.test.ts`

Expected: FAIL because `src/index.ts` does not exist.

- [ ] **Step 4: Add the minimal official dual export**

Create `src/index.ts`:

```ts
import { Plugin } from "@opencode/plugin"

const v2 = Plugin.define({
  id: "active-devcontainer",
  setup() {},
})

export default {
  ...v2,
  async server() {
    return {}
  },
}
```

- [ ] **Step 5: Verify the scaffold**

Run: `npm test -- test/adapters.test.ts && npm run typecheck && npm run pack:check`

Expected: the test and typecheck pass, and the dry-run package contains `src/index.ts` at the package root export.

- [ ] **Step 6: Commit the package scaffold**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts .gitignore src/index.ts test/adapters.test.ts
git commit -m "build: scaffold dual-version plugin package"
```

### Task 2: Shared Atomic Activation State

**Files:**
- Create: `src/state.ts`
- Create: `test/state.test.ts`

- [ ] **Step 1: Write failing state tests**

Create `test/state.test.ts`:

```ts
import { mkdtemp, readFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { StateStore, defaultStateFile } from "../src/state.js"

describe("defaultStateFile", () => {
  it("uses XDG_STATE_HOME when configured", () => {
    expect(defaultStateFile("linux", "/home/me", "/state")).toBe(
      "/state/opencode/active-devcontainer/state.json",
    )
  })

  it("uses the documented platform fallbacks", () => {
    expect(defaultStateFile("linux", "/home/me")).toBe(
      "/home/me/.local/state/opencode/active-devcontainer/state.json",
    )
    expect(defaultStateFile("darwin", "/Users/me")).toBe(
      "/Users/me/Library/Application Support/opencode/active-devcontainer/state.json",
    )
  })
})

describe("StateStore", () => {
  it("persists activation by canonical project path", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-state-"))
    const project = path.join(root, "project")
    const store = new StateStore(path.join(root, "state.json"))

    expect(await store.isEnabled(project)).toBe(false)
    await store.setEnabled(project, true)
    expect(await new StateStore(path.join(root, "state.json")).isEnabled(project)).toBe(true)
    await store.setEnabled(project, false)
    expect(await store.isEnabled(project)).toBe(false)
  })

  it("writes versioned user-only state", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-state-"))
    const file = path.join(root, "state.json")
    await new StateStore(file).setEnabled("/workspace", true)

    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      version: 1,
      projects: { "/workspace": true },
    })
    expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  it("reports malformed state rather than silently replacing it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-state-"))
    const file = path.join(root, "state.json")
    await import("node:fs/promises").then((fs) => fs.writeFile(file, "not-json"))

    await expect(new StateStore(file).isEnabled("/workspace")).rejects.toThrow(
      "Cannot read active devcontainer state",
    )
  })
})
```

- [ ] **Step 2: Run state tests to verify they fail**

Run: `npm test -- test/state.test.ts`

Expected: FAIL because `src/state.ts` does not exist.

- [ ] **Step 3: Implement the state store**

Create `src/state.ts`:

```ts
import { chmod, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises"
import path from "node:path"

interface StateDocument {
  version: 1
  projects: Record<string, true>
}

const emptyState = (): StateDocument => ({ version: 1, projects: {} })

export function defaultStateFile(
  platform = process.platform,
  home = process.env.HOME ?? "",
  xdgStateHome = process.env.XDG_STATE_HOME,
): string {
  const base = xdgStateHome
    ? xdgStateHome
    : platform === "darwin"
      ? path.join(home, "Library", "Application Support")
      : path.join(home, ".local", "state")
  return path.join(base, "opencode", "active-devcontainer", "state.json")
}

export async function canonicalPath(input: string): Promise<string> {
  const resolved = path.resolve(input)
  try {
    return await realpath(resolved)
  } catch {
    return resolved
  }
}

export class StateStore {
  constructor(readonly file = defaultStateFile()) {}

  async isEnabled(project: string): Promise<boolean> {
    const state = await this.read()
    return state.projects[await canonicalPath(project)] === true
  }

  async setEnabled(project: string, enabled: boolean): Promise<void> {
    const state = await this.read()
    const key = await canonicalPath(project)
    if (enabled) state.projects[key] = true
    else delete state.projects[key]
    await this.write(state)
  }

  private async read(): Promise<StateDocument> {
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as StateDocument
      if (parsed.version !== 1 || typeof parsed.projects !== "object" || !parsed.projects) throw new Error()
      return parsed
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState()
      throw new Error(`Cannot read active devcontainer state at ${this.file}`, { cause: error })
    }
  }

  private async write(state: StateDocument): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, this.file)
    await chmod(this.file, 0o600)
  }
}
```

- [ ] **Step 4: Run state tests and typecheck**

Run: `npm test -- test/state.test.ts && npm run typecheck`

Expected: all state tests pass and TypeScript reports no errors.

- [ ] **Step 5: Commit shared state**

```bash
git add src/state.ts test/state.test.ts
git commit -m "feat: persist per-project container routing"
```

### Task 3: Docker Container Discovery

**Files:**
- Create: `src/process.ts`
- Create: `src/discovery.ts`
- Create: `test/discovery.test.ts`

- [ ] **Step 1: Write failing discovery tests**

Create `test/discovery.test.ts` with a scripted runner and these complete scenarios:

```ts
import { describe, expect, it } from "vitest"
import { discoverContainer } from "../src/discovery.js"
import type { Run } from "../src/process.js"

function scripted(inspects: unknown[], ids = "one\n"): Run {
  return async (command, args) => {
    if (command === "docker" && args[0] === "ps") return { stdout: ids, stderr: "", exitCode: 0 }
    if (command === "docker" && args[0] === "inspect") {
      return { stdout: JSON.stringify(inspects), stderr: "", exitCode: 0 }
    }
    throw new Error(`Unexpected command: ${command} ${args.join(" ")}`)
  }
}

const container = (overrides: Record<string, unknown> = {}) => ({
  Id: "one",
  Name: "/project-dev",
  State: { Running: true },
  Config: { Labels: { "devcontainer.local_folder": "/host/project" } },
  Mounts: [{ Type: "bind", Source: "/host/project", Destination: "/workspaces/project" }],
  ...overrides,
})

describe("discoverContainer", () => {
  it("prefers one exact local-folder label", async () => {
    await expect(discoverContainer("/host/project", scripted([container()]))).resolves.toMatchObject({
      id: "one",
      name: "project-dev",
      match: "label",
      configPath: undefined,
    })
  })

  it("uses the longest eligible bind mount as guarded fallback", async () => {
    const candidate = container({
      Config: { Labels: { "devcontainer.config_file": "/host/project/.devcontainer/devcontainer.json" } },
      Mounts: [
        { Type: "bind", Source: "/host", Destination: "/host" },
        { Type: "bind", Source: "/host/project", Destination: "/workspace" },
      ],
    })
    await expect(discoverContainer("/host/project/app", scripted([candidate]))).resolves.toMatchObject({
      match: "mount",
      containerProjectRoot: "/workspace/app",
    })
  })

  it("rejects unrelated mounted containers without devcontainer identity", async () => {
    const candidate = container({ Config: { Labels: {} } })
    await expect(discoverContainer("/host/project", scripted([candidate]))).rejects.toThrow(
      "No running Dev Container matches",
    )
  })

  it("rejects ambiguous exact matches", async () => {
    const second = container({ Id: "two", Name: "/second" })
    await expect(discoverContainer("/host/project", scripted([container(), second], "one\ntwo\n"))).rejects.toThrow(
      "Multiple running Dev Containers match",
    )
  })
})
```

- [ ] **Step 2: Run discovery tests to verify they fail**

Run: `npm test -- test/discovery.test.ts`

Expected: FAIL because the discovery and process modules do not exist.

- [ ] **Step 3: Implement the subprocess abstraction**

Create `src/process.ts`:

```ts
import { spawn } from "node:child_process"

export interface RunResult {
  stdout: string
  stderr: string
  exitCode: number
}

export type Run = (command: string, args: readonly string[]) => Promise<RunResult>

export const runProcess: Run = (command, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk))
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk))
    child.once("error", reject)
    child.once("close", (code) => resolve({ stdout, stderr, exitCode: code ?? 1 }))
  })

export function assertSuccess(result: RunResult, description: string): RunResult {
  if (result.exitCode !== 0) {
    throw new Error(`${description}: ${result.stderr.trim() || `exit ${result.exitCode}`}`)
  }
  return result
}
```

- [ ] **Step 4: Implement deterministic discovery**

Create `src/discovery.ts`:

```ts
import path from "node:path"
import { assertSuccess, runProcess, type Run } from "./process.js"
import { canonicalPath } from "./state.js"

interface InspectContainer {
  Id: string
  Name: string
  State: { Running: boolean }
  Config: { Labels?: Record<string, string> }
  Mounts: Array<{ Type: string; Source: string; Destination: string }>
}

export interface ContainerSelection {
  id: string
  name: string
  configPath?: string
  match: "label" | "mount"
  containerProjectRoot?: string
}

function inside(parent: string, child: string): string | undefined {
  const relative = path.relative(parent, child)
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative)) ? relative : undefined
}

export async function discoverContainer(project: string, run: Run = runProcess): Promise<ContainerSelection> {
  const root = await canonicalPath(project)
  const listed = assertSuccess(
    await run("docker", ["ps", "--filter", "label=devcontainer.local_folder", "--format", "{{.ID}}"]),
    "Cannot list running Dev Containers",
  )
  const configListed = assertSuccess(
    await run("docker", ["ps", "--filter", "label=devcontainer.config_file", "--format", "{{.ID}}"]),
    "Cannot list running Dev Containers",
  )
  const ids = [...new Set(`${listed.stdout}\n${configListed.stdout}`.split(/\s+/).filter(Boolean))]
  if (ids.length === 0) throw new Error(`No running Dev Container matches ${root}`)

  const inspected = assertSuccess(await run("docker", ["inspect", ...ids]), "Cannot inspect Dev Containers")
  const containers = (JSON.parse(inspected.stdout) as InspectContainer[]).filter((item) => item.State.Running)
  const exact = containers.filter((item) => {
    const localFolder = item.Config.Labels?.["devcontainer.local_folder"]
    return localFolder !== undefined && path.resolve(localFolder) === root
  })
  if (exact.length > 1) throw new Error(`Multiple running Dev Containers match ${root}: ${exact.map((item) => item.Id).join(", ")}`)
  if (exact.length === 1) return selection(exact[0], "label")

  const mounted = containers
    .map((item) => {
      const labels = item.Config.Labels ?? {}
      if (!("devcontainer.local_folder" in labels) && !("devcontainer.config_file" in labels)) return undefined
      const matches = item.Mounts.filter((mount) => mount.Type === "bind")
        .map((mount) => ({ mount, relative: inside(path.resolve(mount.Source), root) }))
        .filter((match): match is { mount: InspectContainer["Mounts"][number]; relative: string } => match.relative !== undefined)
        .sort((a, b) => b.mount.Source.length - a.mount.Source.length)
      const best = matches[0]
      return best
        ? { item, containerProjectRoot: path.posix.join(best.mount.Destination, ...best.relative.split(path.sep)) }
        : undefined
    })
    .filter((value): value is { item: InspectContainer; containerProjectRoot: string } => value !== undefined)

  if (mounted.length === 0) throw new Error(`No running Dev Container matches ${root}`)
  if (mounted.length > 1) throw new Error(`Multiple running Dev Containers match ${root}: ${mounted.map(({ item }) => item.Id).join(", ")}`)
  return { ...selection(mounted[0].item, "mount"), containerProjectRoot: mounted[0].containerProjectRoot }
}

function selection(item: InspectContainer, match: ContainerSelection["match"]): ContainerSelection {
  return {
    id: item.Id,
    name: item.Name.replace(/^\//, ""),
    configPath: item.Config.Labels?.["devcontainer.config_file"] || undefined,
    match,
  }
}
```

- [ ] **Step 5: Verify discovery**

Run: `npm test -- test/discovery.test.ts && npm run typecheck`

Expected: all discovery tests pass and TypeScript reports no errors.

- [ ] **Step 6: Commit discovery**

```bash
git add src/process.ts src/discovery.ts test/discovery.test.ts
git commit -m "feat: discover active project devcontainer"
```

### Task 4: Fail-Closed Command Router

**Files:**
- Create: `src/router.ts`
- Create: `test/router.test.ts`

- [ ] **Step 1: Write failing router tests**

Create `test/router.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest"
import { Router, mapContainerCwd, shellQuote } from "../src/router.js"
import type { ContainerSelection } from "../src/discovery.js"
import type { Run } from "../src/process.js"

const selected: ContainerSelection = {
  id: "abc123",
  name: "project-dev",
  match: "label",
  configPath: "/host/project/.devcontainer/devcontainer.json",
}

describe("shellQuote", () => {
  it("quotes spaces, operators, quotes, and newlines as one POSIX word", () => {
    expect(shellQuote("a b; 'c'\nd")).toBe("'a b; '\\''c'\\''\nd'")
  })
  it("rejects NUL", () => expect(() => shellQuote("a\0b")).toThrow("NUL"))
})

describe("mapContainerCwd", () => {
  it("maps nested host directories", () => {
    expect(mapContainerCwd("/host/project", "/workspace/project", "/host/project/packages/api")).toBe(
      "/workspace/project/packages/api",
    )
  })
  it("rejects a cwd outside the project", () => {
    expect(() => mapContainerCwd("/host/project", "/workspace/project", "/host/other")).toThrow(
      "outside the routed project",
    )
  })
})

describe("Router", () => {
  it("does not inspect Docker when routing is disabled", async () => {
    const discover = vi.fn()
    const router = new Router({
      state: { isEnabled: async () => false },
      discover,
      run: vi.fn(),
      readable: async () => true,
    })
    await expect(router.wrap("/host/project", "/host/project", "npm test")).resolves.toBeUndefined()
    expect(discover).not.toHaveBeenCalled()
  })

  it("rediscovers and wraps every enabled command by exact ID", async () => {
    const run: Run = async () => ({ stdout: "/workspace/project\n", stderr: "", exitCode: 0 })
    const discover = vi.fn(async () => selected)
    const router = new Router({ state: { isEnabled: async () => true }, discover, run, readable: async () => true })

    const wrapped = await router.wrap("/host/project", "/host/project/packages/api", "printf '%s' hello")
    expect(wrapped).toContain("devcontainer exec --container-id 'abc123'")
    expect(wrapped).toContain("--config '/host/project/.devcontainer/devcontainer.json'")
    expect(wrapped).toContain("/bin/sh -lc")
    expect(wrapped).toContain("/workspace/project/packages/api")
    await router.wrap("/host/project", "/host/project", "true")
    expect(discover).toHaveBeenCalledTimes(2)
  })

  it("throws routing errors without returning a host command", async () => {
    const router = new Router({
      state: { isEnabled: async () => true },
      discover: async () => { throw new Error("No running Dev Container matches /host/project") },
      run: vi.fn(),
      readable: async () => true,
    })
    await expect(router.wrap("/host/project", "/host/project", "rm -rf build")).rejects.toThrow(
      "No running Dev Container",
    )
  })
})
```

- [ ] **Step 2: Run router tests to verify they fail**

Run: `npm test -- test/router.test.ts`

Expected: FAIL because `src/router.ts` does not exist.

- [ ] **Step 3: Implement quoting, mapping, and wrapping**

Create `src/router.ts`:

```ts
import { access } from "node:fs/promises"
import path from "node:path"
import { discoverContainer, type ContainerSelection } from "./discovery.js"
import { assertSuccess, runProcess, type Run } from "./process.js"
import { canonicalPath, type StateStore } from "./state.js"

interface RouterDependencies {
  state: Pick<StateStore, "isEnabled">
  discover?: typeof discoverContainer
  run?: Run
  readable?: (file: string) => Promise<boolean>
}

export function shellQuote(value: string): string {
  if (value.includes("\0")) throw new Error("Cannot route a value containing NUL")
  return `'${value.replaceAll("'", `'\\''`)}'`
}

export function mapContainerCwd(project: string, containerRoot: string, cwd: string): string {
  const relative = path.relative(project, cwd)
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Working directory ${cwd} is outside the routed project ${project}`)
  }
  return path.posix.join(containerRoot, ...relative.split(path.sep).filter(Boolean))
}

export class Router {
  private readonly discover: typeof discoverContainer
  private readonly run: Run
  private readonly readable: (file: string) => Promise<boolean>

  constructor(private readonly dependencies: RouterDependencies) {
    this.discover = dependencies.discover ?? discoverContainer
    this.run = dependencies.run ?? runProcess
    this.readable = dependencies.readable ?? (async (file) => access(file).then(() => true, () => false))
  }

  async wrap(project: string, cwd: string, command: string): Promise<string | undefined> {
    const projectRoot = await canonicalPath(project)
    if (!(await this.dependencies.state.isEnabled(projectRoot))) return undefined
    const selection = await this.discover(projectRoot, this.run)
    const configPath = selection.configPath && (await this.readable(selection.configPath)) ? selection.configPath : undefined
    const probedRoot = await this.probeRoot(selection, configPath)
    const containerRoot = selection.containerProjectRoot ?? probedRoot
    const hostCwd = await canonicalPath(cwd)
    const containerCwd = mapContainerCwd(projectRoot, containerRoot, hostCwd)
    const script = `cd ${shellQuote(containerCwd)} && ${command}`
    const options = configPath ? ` --config ${shellQuote(configPath)}` : ""
    return `devcontainer exec --container-id ${shellQuote(selection.id)}${options} /bin/sh -lc ${shellQuote(script)}`
  }

  async resolve(project: string): Promise<{ selection: ContainerSelection; containerRoot: string; configPath?: string }> {
    const projectRoot = await canonicalPath(project)
    const selection = await this.discover(projectRoot, this.run)
    const configPath = selection.configPath && (await this.readable(selection.configPath)) ? selection.configPath : undefined
    const probedRoot = await this.probeRoot(selection, configPath)
    const containerRoot = selection.containerProjectRoot ?? probedRoot
    return { selection, containerRoot, configPath }
  }

  private async probeRoot(selection: ContainerSelection, configPath?: string): Promise<string> {
    const args = ["exec", "--container-id", selection.id]
    if (configPath) args.push("--config", configPath)
    args.push("pwd")
    const result = assertSuccess(await this.run("devcontainer", args), "Cannot execute in the selected Dev Container")
    const root = result.stdout.trim()
    if (!root.startsWith("/")) throw new Error(`Dev Containers CLI returned an invalid workspace path: ${root}`)
    return root
  }
}
```

- [ ] **Step 4: Verify router behavior**

Run: `npm test -- test/router.test.ts && npm run typecheck`

Expected: router tests pass, including rediscovery and fail-closed behavior.

- [ ] **Step 5: Commit the router**

```bash
git add src/router.ts test/router.test.ts
git commit -m "feat: route shell commands by container ID"
```

### Task 5: Activation Controller

**Files:**
- Create: `src/controller.ts`
- Create: `test/controller.test.ts`

- [ ] **Step 1: Write failing controller tests**

Create `test/controller.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest"
import { Controller } from "../src/controller.js"

describe("Controller", () => {
  it("validates dependencies and persists activation only after resolution", async () => {
    const setEnabled = vi.fn(async () => undefined)
    const run = vi.fn(async () => ({ stdout: "ok", stderr: "", exitCode: 0 }))
    const controller = new Controller("/host/project", {
      state: { isEnabled: async () => false, setEnabled },
      router: { resolve: async () => ({ selection: { id: "abc", name: "dev", match: "label" as const }, containerRoot: "/workspace" }) },
      run,
    })
    await expect(controller.execute("on")).resolves.toContain("Container: dev (abc)")
    expect(run).toHaveBeenNthCalledWith(1, "docker", ["version"])
    expect(run).toHaveBeenNthCalledWith(2, "devcontainer", ["--version"])
    expect(setEnabled).toHaveBeenCalledWith("/host/project", true)
  })

  it("does not persist activation when validation fails", async () => {
    const setEnabled = vi.fn()
    const controller = new Controller("/host/project", {
      state: { isEnabled: async () => false, setEnabled },
      router: { resolve: vi.fn() },
      run: async () => ({ stdout: "", stderr: "Docker unavailable", exitCode: 1 }),
    })
    await expect(controller.execute("on")).rejects.toThrow("Cannot communicate with Docker")
    expect(setEnabled).not.toHaveBeenCalled()
  })

  it("disables without requiring a running container", async () => {
    const setEnabled = vi.fn(async () => undefined)
    const controller = new Controller("/host/project", {
      state: { isEnabled: async () => true, setEnabled },
      router: { resolve: vi.fn() },
      run: vi.fn(),
    })
    await expect(controller.execute("off")).resolves.toBe("Devcontainer routing disabled for /host/project.")
    expect(setEnabled).toHaveBeenCalledWith("/host/project", false)
  })
})
```

- [ ] **Step 2: Run controller tests to verify they fail**

Run: `npm test -- test/controller.test.ts`

Expected: FAIL because `src/controller.ts` does not exist.

- [ ] **Step 3: Implement controller operations**

Create `src/controller.ts`:

```ts
import { assertSuccess, runProcess, type Run } from "./process.js"
import type { Router } from "./router.js"
import type { StateStore } from "./state.js"

export type Operation = "on" | "off" | "status"

interface ControllerDependencies {
  state: Pick<StateStore, "isEnabled" | "setEnabled">
  router: Pick<Router, "resolve">
  run?: Run
}

export function parseOperation(value: string | undefined): Operation {
  const normalized = value?.trim().toLowerCase() || "status"
  if (normalized === "on" || normalized === "off" || normalized === "status") return normalized
  throw new Error("Usage: /devcontainer on|off|status")
}

export class Controller {
  private readonly run: Run
  constructor(private readonly project: string, private readonly dependencies: ControllerDependencies) {
    this.run = dependencies.run ?? runProcess
  }

  async execute(input?: string): Promise<string> {
    const operation = parseOperation(input)
    if (operation === "off") {
      await this.dependencies.state.setEnabled(this.project, false)
      return `Devcontainer routing disabled for ${this.project}.`
    }
    if (operation === "status") {
      if (!(await this.dependencies.state.isEnabled(this.project))) {
        return `Devcontainer routing is disabled for ${this.project}.`
      }
      try {
        const target = await this.dependencies.router.resolve(this.project)
        return this.describe("enabled", target.selection.name, target.selection.id, target.containerRoot)
      } catch (error) {
        return `Devcontainer routing is enabled but unavailable: ${(error as Error).message}`
      }
    }

    assertSuccess(await this.run("docker", ["version"]), "Cannot communicate with Docker")
    assertSuccess(await this.run("devcontainer", ["--version"]), "Compatible Dev Containers CLI 0.91.0 or newer is required")
    const target = await this.dependencies.router.resolve(this.project)
    await this.dependencies.state.setEnabled(this.project, true)
    return this.describe("enabled", target.selection.name, target.selection.id, target.containerRoot)
  }

  private describe(state: string, name: string, id: string, root: string): string {
    return [
      `Devcontainer routing ${state} for ${this.project}.`,
      `Container: ${name} (${id})`,
      `Container workspace: ${root}`,
    ].join("\n")
  }
}
```

- [ ] **Step 4: Verify controller behavior**

Run: `npm test -- test/controller.test.ts && npm run typecheck`

Expected: controller tests pass, including no state change after failed validation.

- [ ] **Step 5: Commit the controller**

```bash
git add src/controller.ts test/controller.test.ts
git commit -m "feat: manage project routing activation"
```

### Task 6: OpenCode V1 And V2 Adapters

**Files:**
- Create: `src/v1.ts`
- Create: `src/v2.ts`
- Create: `command/devcontainer.md`
- Modify: `src/index.ts`
- Modify: `test/adapters.test.ts`

- [ ] **Step 1: Replace the entrypoint smoke test with failing adapter parity tests**

Extend `test/adapters.test.ts`:

```ts
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import plugin from "../src/index.js"
import { installV1Command, routeV1Bash } from "../src/v1.js"
import { routeV2Shell } from "../src/v2.js"

describe("package entrypoint", () => {
  it("exports both supported OpenCode plugin interfaces", () => {
    expect(plugin.id).toBe("active-devcontainer")
    expect(plugin.setup).toBeTypeOf("function")
    expect(plugin.server).toBeTypeOf("function")
  })
})

describe("adapter parity", () => {
  it("applies the same wrapper to V1 bash and V2 shell events", async () => {
    const router = { wrap: vi.fn(async () => "wrapped-command") }
    const v1Output = { args: { command: "npm test", workdir: "/project" } }
    await routeV1Bash(router, "/project", { tool: "bash" }, v1Output)
    const v2Event = { command: "npm test", cwd: "/project" }
    await routeV2Shell(router, "/project", v2Event)
    expect(v1Output.args.command).toBe("wrapped-command")
    expect(v2Event.command).toBe("wrapped-command")
  })

  it("leaves non-bash V1 tools unchanged", async () => {
    const router = { wrap: vi.fn() }
    const output = { args: { command: "ignored", workdir: "/project" } }
    await routeV1Bash(router, "/project", { tool: "read" }, output)
    expect(router.wrap).not.toHaveBeenCalled()
  })
})

describe("V1 command shim", () => {
  it("installs and updates only the managed command", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ocdc-command-"))
    const marker = "<!-- managed-by: opencode-active-devcontainer -->"
    await installV1Command(root, `${marker}\nmanaged v1`)
    await installV1Command(root, `${marker}\nmanaged v2`)
    expect(await readFile(path.join(root, "command", "devcontainer.md"), "utf8")).toBe(`${marker}\nmanaged v2`)
    await writeFile(path.join(root, "command", "devcontainer.md"), "user command")
    await expect(installV1Command(root, `${marker}\nmanaged v3`)).rejects.toThrow("Refusing to overwrite")
  })
})
```

- [ ] **Step 2: Run adapter tests to verify they fail**

Run: `npm test -- test/adapters.test.ts`

Expected: FAIL because `src/v1.ts` and `src/v2.ts` do not exist.

- [ ] **Step 3: Add the managed V1 command shim**

Create `command/devcontainer.md`:

```markdown
---
description: Manage routing to the active VS Code devcontainer
---
<!-- managed-by: opencode-active-devcontainer -->
Call the `devcontainer` tool with action `$ARGUMENTS`. Use `status` when no argument is provided. Return the tool result verbatim.
```

- [ ] **Step 4: Implement the V1 adapter**

Create `src/v1.ts`:

```ts
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { tool } from "@opencode-ai/plugin"
import { Controller } from "./controller.js"
import { Router } from "./router.js"
import { StateStore } from "./state.js"

const marker = "<!-- managed-by: opencode-active-devcontainer -->"

interface V1Context {
  directory: string
  client: { path: { get(): Promise<{ data?: { config?: string } }> } }
}

interface RouterLike {
  wrap(project: string, cwd: string, command: string): Promise<string | undefined>
}

export async function installV1Command(configDirectory: string, content: string): Promise<void> {
  const directory = path.join(configDirectory, "command")
  const destination = path.join(directory, "devcontainer.md")
  let existing: string | undefined
  try { existing = await readFile(destination, "utf8") } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  if (existing !== undefined && !existing.includes(marker)) {
    throw new Error(`Refusing to overwrite unrelated OpenCode command at ${destination}`)
  }
  await mkdir(directory, { recursive: true })
  await writeFile(destination, content)
}

export async function routeV1Bash(
  router: RouterLike,
  project: string,
  input: { tool: string },
  output: { args: { command?: string; workdir?: string } },
): Promise<void> {
  if (input.tool !== "bash" || !output.args.command) return
  const wrapped = await router.wrap(project, output.args.workdir ?? project, output.args.command)
  if (wrapped) output.args.command = wrapped
}

export async function setupV1({ directory, client }: V1Context) {
  const state = new StateStore()
  const router = new Router({ state })
  const controller = new Controller(directory, { state, router })
  const config = (await client.path.get()).data?.config
  if (!config) throw new Error("OpenCode did not report its V1 configuration directory")
  const commandFile = fileURLToPath(new URL("../command/devcontainer.md", import.meta.url))
  await installV1Command(config, await readFile(commandFile, "utf8"))

  return {
    tool: {
      devcontainer: tool({
        description: "Enable, disable, or inspect routing to the active VS Code devcontainer",
        args: { action: tool.schema.string().optional() },
        execute: async ({ action }: { action?: string }) => controller.execute(action),
      }),
    },
    "tool.execute.before": async (
      input: { tool: string },
      output: { args: { command?: string; workdir?: string } },
    ) => routeV1Bash(router, directory, input, output),
  }
}
```

- [ ] **Step 5: Implement the V2 adapter**

Create `src/v2.ts`:

```ts
import type { Plugin } from "@opencode/plugin"
import { Controller } from "./controller.js"
import { Router } from "./router.js"
import { StateStore } from "./state.js"

interface RouterLike {
  wrap(project: string, cwd: string, command: string): Promise<string | undefined>
}

export async function routeV2Shell(
  router: RouterLike,
  project: string,
  event: { command: string; cwd: string },
): Promise<void> {
  const wrapped = await router.wrap(project, event.cwd, event.command)
  if (wrapped) event.command = wrapped
}

export const setupV2: NonNullable<ReturnType<typeof Plugin.define>["setup"]> = async (ctx) => {
  const project = ctx.location.directory
  const state = new StateStore()
  const router = new Router({ state })
  const controller = new Controller(project, { state, router })

  await ctx.shell.hook("create.before", (event) => routeV2Shell(router, project, event))
  await ctx.command.transform((editor) => {
    editor.add({
      name: "devcontainer",
      description: "Manage routing to the active VS Code devcontainer",
      execute: async ({ sessionID, prompt }) => {
        const result = await controller.execute(prompt.text)
        await ctx.session.synthetic({ sessionID, text: result })
      },
    })
  })
}
```

- [ ] **Step 6: Wire the real dual export**

Replace `src/index.ts` with:

```ts
import { Plugin } from "@opencode/plugin"
import { setupV1 } from "./v1.js"
import { setupV2 } from "./v2.js"

export default {
  ...Plugin.define({
    id: "active-devcontainer",
    setup: setupV2,
  }),
  server: setupV1,
}
```

- [ ] **Step 7: Verify adapters and the V1 floor**

Run: `npm test -- test/adapters.test.ts && npm run typecheck`

Expected: adapter tests and typecheck pass.

Run: `npm install --no-save opencode-ai@1.18.29 && npm run pack:check`

Expected: dependency resolution succeeds and the package dry run includes `src/`, `command/devcontainer.md`, and the root manifest. Restore locked dependencies with `npm ci` afterward.

- [ ] **Step 8: Commit both adapters**

```bash
git add src/index.ts src/v1.ts src/v2.ts command/devcontainer.md test/adapters.test.ts
git commit -m "feat: support OpenCode V1 and V2 adapters"
```

### Task 7: Real Docker Integration Coverage

**Files:**
- Create: `test/integration/docker.test.ts`
- Modify: `vitest.config.ts`

- [ ] **Step 1: Add a failing opt-in integration test**

Create `test/integration/docker.test.ts`:

```ts
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { runProcess } from "../../src/process.js"
import { Router } from "../../src/router.js"

const enabled = process.env.RUN_DOCKER_INTEGRATION === "1"
const suite = enabled ? describe : describe.skip
let container = ""
let project = ""

suite("Docker routing integration", () => {
  beforeAll(async () => {
    project = await mkdtemp(path.join(tmpdir(), "ocdc-project-"))
    await writeFile(path.join(project, "fixture.txt"), "mounted\n")
    await mkdir(path.join(project, ".devcontainer"))
    const config = path.join(project, ".devcontainer", "devcontainer.json")
    await writeFile(config, JSON.stringify({ workspaceFolder: "/workspace/project", remoteUser: "root" }))
    const result = await runProcess("docker", [
      "run", "-d", "--rm",
      "--label", `devcontainer.local_folder=${project}`,
      "--label", `devcontainer.config_file=${config}`,
      "--mount", `type=bind,source=${project},target=/workspace/project`,
      "--workdir", "/workspace/project",
      "alpine:3.22", "sleep", "300",
    ])
    if (result.exitCode !== 0) throw new Error(result.stderr)
    container = result.stdout.trim()
  }, 120_000)

  afterAll(async () => {
    if (container) await runProcess("docker", ["rm", "-f", container])
  })

  it("discovers and executes in the exact running container", async () => {
    const router = new Router({ state: { isEnabled: async () => true } })
    const wrapped = await router.wrap(project, project, "cat fixture.txt && id -u")
    expect(wrapped).toContain(`--container-id '${container}'`)
    const executed = await runProcess("/bin/sh", ["-lc", wrapped!])
    expect(executed.exitCode).toBe(0)
    expect(executed.stdout).toContain("mounted")
  }, 120_000)

  it("fails after the selected container stops and never runs the host command", async () => {
    await runProcess("docker", ["rm", "-f", container])
    container = ""
    const router = new Router({ state: { isEnabled: async () => true } })
    await expect(router.wrap(project, project, "touch should-not-exist")).rejects.toThrow(
      "No running Dev Container",
    )
    const checked = await runProcess("test", ["!", "-e", path.join(project, "should-not-exist")])
    expect(checked.exitCode).toBe(0)
  }, 120_000)
})
```

- [ ] **Step 2: Run the integration test without opt-in**

Run: `npm run test:integration`

Expected: the Docker suite is skipped, proving normal test runs do not require Docker.

- [ ] **Step 3: Run the integration test against Docker**

Run: `RUN_DOCKER_INTEGRATION=1 npm run test:integration`

Expected: both tests PASS using `devcontainer exec --container-id`. A failure blocks Task 7 completion and must be diagnosed with the systematic-debugging skill; raw `docker exec` is not an acceptable replacement.

- [ ] **Step 4: Run all automated checks**

Run: `npm run check && RUN_DOCKER_INTEGRATION=1 npm run test:integration`

Expected: typecheck, all unit tests, and both Docker integration tests pass.

- [ ] **Step 5: Commit integration coverage**

```bash
git add test/integration/docker.test.ts vitest.config.ts
git commit -m "test: verify active container execution"
```

### Task 8: Git Installation Documentation And Final Verification

**Files:**
- Create: `README.md`
- Create: `LICENSE`

- [ ] **Step 1: Write the README as an executable acceptance checklist**

Create `README.md` with these exact sections and commands:

````markdown
# opencode-active-devcontainer

Run OpenCode on the host while routing shell commands into the VS Code devcontainer already running for the same project. OpenCode authentication, configuration, session history, and file tools remain on the host.

## Requirements

- Linux or macOS
- Docker
- Dev Containers CLI 0.91.0 or newer with `exec --container-id`
- OpenCode V1 1.18.29 or newer, or OpenCode V2

OpenCode V1 versions older than 1.18.29 are unsupported because they cannot load the dual V1/V2 package entrypoint.

## Install From Git

V2:

```sh
opencode plugin add github:ACCOUNT/REPOSITORY
```

V2 configuration alternative:

```jsonc
{
  "plugins": ["github:ACCOUNT/REPOSITORY"]
}
```

V1 configuration:

```jsonc
{
  "plugin": ["github:ACCOUNT/REPOSITORY"]
}
```

Replace `ACCOUNT/REPOSITORY` with this repository's GitHub location. Git branches, tags, commit hashes, HTTPS URLs, and SSH URLs use OpenCode's standard Git package syntax.

## Use

Open the project in a VS Code devcontainer. In a host terminal, change to the same project folder and start OpenCode.

```text
/devcontainer on
/devcontainer status
/devcontainer off
```

Activation is persisted per canonical project path and shared between supported V1 and V2 installations. Container IDs are rediscovered for every command, so rebuilding the VS Code container does not require reactivation.

## Execution Boundary

- OpenCode, credentials, session history, configuration, and file tools run on the host.
- Shell commands run through `devcontainer exec --container-id` as the devcontainer remote user.
- The plugin never creates, starts, stops, rebuilds, or deletes a container.
- When routing is enabled, discovery or execution failures stop the command. There is no host fallback.

## Container Selection

The plugin first matches the canonical project path against `devcontainer.local_folder`. If no exact label matches, it considers Dev Container-labeled running containers with a bind mount containing the project. No match or multiple matches is an error.

## Troubleshooting

- `Compatible Dev Containers CLI ... required`: install or update `@devcontainers/cli`, then verify `devcontainer exec --help` lists `--container-id`.
- `No running Dev Container matches`: open the same host folder in VS Code and confirm its devcontainer is running.
- `Multiple running Dev Containers match`: stop the duplicate project container; the plugin intentionally refuses to guess.
- `Working directory ... outside the routed project`: disable routing or run the command from within the project.

## Development

```sh
npm ci
npm run check
npm run pack:check
RUN_DOCKER_INTEGRATION=1 npm run test:integration
```
````

- [ ] **Step 2: Add the MIT license**

Create `LICENSE`:

```text
MIT License

Copyright (c) 2026 OpenCode Active Devcontainer contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

- [ ] **Step 3: Verify repository-root Git packaging**

Run: `npm run pack:check`

Expected: output includes `package.json`, `README.md`, `LICENSE`, `command/devcontainer.md`, and all runtime files under `src/`; it excludes tests, `node_modules`, and docs.

Run: `archive=$(npm pack --silent) && mkdir -p /tmp/opencode-active-devcontainer-install && npm install --prefix /tmp/opencode-active-devcontainer-install "git+file://$(pwd)" && test -f "/tmp/opencode-active-devcontainer-install/node_modules/opencode-active-devcontainer/src/index.ts" && rm -f "$archive"`

Expected: npm installs directly from the local Git repository and the exported source entrypoint exists in the installed package.

- [ ] **Step 4: Run the complete verification matrix**

Run: `npm ci && npm run check && npm run pack:check`

Expected: clean install succeeds, TypeScript reports no errors, all unit tests pass, and package contents are correct.

Run when Docker and Dev Containers CLI 0.91+ are available: `RUN_DOCKER_INTEGRATION=1 npm run test:integration`

Expected: both integration tests pass with commands executed by exact container ID.

Run against an installed OpenCode V1.18.29 fixture: configure the local Git repository under the singular `plugin` key, start OpenCode, invoke `/devcontainer status`, and confirm the V1 managed command calls the `devcontainer` tool without a plugin-load error.

Run against OpenCode V2: `opencode plugin add "git+file://$(pwd)"`, start OpenCode, invoke `/devcontainer status`, and confirm the registered V2 command returns disabled status without a plugin-load error.

- [ ] **Step 5: Inspect final changes and commit documentation**

Run: `git status --short && git diff --check && git log --oneline -10`

Expected: only `README.md` and `LICENSE` remain uncommitted; diff check has no output.

```bash
git add README.md LICENSE
git commit -m "docs: document Git-installed devcontainer routing"
```

- [ ] **Step 6: Verify the committed tree**

Run: `git status --short && npm run check && npm run pack:check`

Expected: Git status is empty, all checks pass, and the repository-root package is ready for a Git remote installation smoke test using `github:ACCOUNT/REPOSITORY` after the remote is configured.
