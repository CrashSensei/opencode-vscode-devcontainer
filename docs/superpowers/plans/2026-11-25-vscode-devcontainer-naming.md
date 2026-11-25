# VS Code Devcontainer Naming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename every active public identifier so the plugin clearly targets devcontainers launched by VS Code and does not collide with general `/devcontainer` plugins.

**Architecture:** Preserve all routing and discovery behavior. Change package, plugin, command, tool, command-file, and state-directory identifiers as one atomic consistency update, regenerate committed runtime output, and verify both OpenCode generations plus Docker execution.

**Tech Stack:** TypeScript 7, Vitest 5, OpenCode V1.18.29+, OpenCode V2 plugin API 2.4.1, Docker, Dev Containers CLI 0.91+

**Spec:** `docs/superpowers/specs/2026-11-25-vscode-devcontainer-naming-design.md`

## Global Constraints

- Package name is exactly `opencode-vscode-devcontainer`.
- Plugin ID is exactly `vscode-devcontainer`.
- User command is exactly `/vs-devcontainer`.
- V1 tool name is exactly `vs_devcontainer`.
- Managed V1 command file is exactly `vs-devcontainer.md`.
- State directory is exactly `opencode/vscode-devcontainer/` beneath the existing platform state root.
- Do not retain `/devcontainer`, `devcontainer`, or the previous package/plugin/state identifiers as active aliases.
- No persisted-state migration or backward-compatibility layer is required because the package has not been publicly released.
- Routing, discovery, fail-closed behavior, V1 first-run lifecycle, platform scope, and container lifecycle non-goals remain unchanged.

## Review Focus

- A stale `/devcontainer` command or `devcontainer` tool registration must not remain active in either adapter.
- V1 must install, discover, update, and protect `vs-devcontainer.md` without touching an unrelated legacy `devcontainer.md`.
- A prior state file under `active-devcontainer` must not silently activate the newly named plugin.
- Built `dist/`, package lock metadata, Git installation, and package acceptance must all carry the new package/plugin names.
- Historical specs and plans may mention old identifiers, but current README, runtime, tests, and package artifacts must not.

---

### Task 1: Rename The VS Code Plugin Consistently

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `README.md`
- Modify: `command/devcontainer.md` and rename to `command/vs-devcontainer.md`
- Modify: `src/index.ts`
- Modify: `src/state.ts`
- Modify: `src/controller.ts`
- Modify: `src/router.ts`
- Modify: `src/v1.ts`
- Modify: `src/v2.ts`
- Modify: `test/adapters.test.ts`
- Modify: `test/controller.test.ts`
- Modify: `test/integration/docker.test.ts`
- Modify: `test/integration/v1.test.ts`
- Modify: `test/package.test.ts`
- Modify: `test/router.test.ts`
- Modify: `test/state.test.ts`
- Regenerate: `dist/*.js`

**Interfaces:**
- Consumes: existing dual V1/V2 adapters, `defaultStateFile()`, controller operations, managed-command installation, and committed TypeScript build output.
- Produces: Git-installable package `opencode-vscode-devcontainer`, plugin ID `vscode-devcontainer`, V2 command `/vs-devcontainer`, V1 tool `vs_devcontainer`, managed file `vs-devcontainer.md`, and state path ending in `opencode/vscode-devcontainer/state.json`.

- [ ] **Step 1: Add failing public-identity tests**

Update focused tests to assert:

```ts
expect(plugin.id).toBe("vscode-devcontainer")
expect(packageJson.name).toBe("opencode-vscode-devcontainer")
expect(defaultStateFile("linux", "/home/me", "/state")).toBe(
  "/state/opencode/vscode-devcontainer/state.json",
)
expect(v1Hooks.tool).toHaveProperty("vs_devcontainer")
expect(v1Hooks.tool).not.toHaveProperty("devcontainer")
expect(registeredV2Command.name).toBe("vs-devcontainer")
```

Add V1 managed-command tests asserting the destination is `command/vs-devcontainer.md`, a legacy `command/devcontainer.md` remains unchanged, managed updates retain symlink/collision protections, and command text calls `vs_devcontainer`.

Add a state-isolation test that creates an enabled legacy `active-devcontainer/state.json` and confirms the new default store remains disabled.

- [ ] **Step 2: Run focused tests to verify they fail**

Run: `npm test -- test/adapters.test.ts test/state.test.ts test/package.test.ts`

Expected: FAIL with old package, plugin, command, tool, command-file, and state-directory names.

- [ ] **Step 3: Rename runtime and package interfaces**

Apply the exact Global Constraints across package metadata, both adapters, state-path construction, command guidance, managed-command source/destination, and user-facing controller/router messages. Rename the command template file rather than retaining a duplicate. Update `package-lock.json` through npm so its root package metadata matches `opencode-vscode-devcontainer`.

Do not change Docker discovery, command wrapping, state format, or container lifecycle behavior.

- [ ] **Step 4: Update current documentation and acceptance fixtures**

Update README installation examples, V1 lifecycle instructions, usage, troubleshooting, local Git fixture paths, temporary names, and package lookup paths to the new identifiers. Update current tests and integration fixtures consistently.

Leave historical design and implementation-plan records unchanged unless they claim to describe the current public interface; the new naming spec is authoritative.

- [ ] **Step 5: Regenerate committed runtime output**

Run: `npm run build`

Expected: `dist/index.js`, `dist/state.js`, `dist/controller.js`, `dist/router.js`, `dist/v1.js`, and `dist/v2.js` contain only the new active identifiers.

- [ ] **Step 6: Run focused and full verification**

Run: `npm run check && npm run pack:check`

Expected: all unit tests, typecheck, build, and complete-tree dist gate pass; package dry-run reports `opencode-vscode-devcontainer` and includes `command/vs-devcontainer.md` but not `command/devcontainer.md`.

Run: `RUN_V1_ACCEPTANCE=1 npm run test:v1-acceptance`

Expected: the isolated V1.18.29 fixture installs `opencode-vscode-devcontainer`, exposes `vs_devcontainer` immediately, discovers `/vs-devcontainer` after the documented restart, and preserves status/off behavior.

Run with Dev Containers CLI 0.91+ available: `RUN_DOCKER_INTEGRATION=1 npm run test:integration`

Expected: all Docker routing tests pass unchanged except for new fixture/user-facing names.

- [ ] **Step 7: Scan for stale active identifiers**

Search runtime, current tests, README, package metadata, command templates, and committed `dist/` for:

```text
opencode-active-devcontainer
active-devcontainer
/devcontainer
tool.devcontainer
command/devcontainer.md
```

Expected: no active references remain. Any match in a historical spec or historical plan must be clearly historical and outside packaged/runtime files.

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json README.md command src dist test
git commit -m "refactor: rename plugin for VS Code devcontainers"
```
