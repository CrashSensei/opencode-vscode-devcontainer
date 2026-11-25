# V1 Command Installation Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make OpenCode V1 bootstrap return its custom tool and hooks immediately while installing the managed slash-command shim nonblockingly for discovery after one restart.

**Architecture:** Keep `scheduleV1CommandInstallation` as a nonblocking filesystem operation using the OpenCode config directory derived from XDG and supported platform defaults, and remove the ineffective runtime `config.command` mutation and bootstrap client RPC. V1's first process uses the immediately registered `devcontainer` custom tool; the asynchronously written managed command is discovered by the next process. V2 remains unchanged.

**Tech Stack:** TypeScript, Vitest, OpenCode V1.18.29 CLI, OpenCode V2 Host API, npm, Docker, Dev Containers CLI 0.91.0

---

### Task 1: Lock The V1 Lifecycle In Tests

**Files:**
- Modify: `test/adapters.test.ts`
- Modify: `src/v1.ts`

- [ ] **Step 1: Replace config injection tests with a failing contract assertion**

Assert that `createV1Hooks(...)` has no `config` hook while retaining `tool.devcontainer` and `tool.execute.before`.

- [ ] **Step 2: Run the focused test and verify it fails**

Run: `npm test -- test/adapters.test.ts`

Expected: FAIL because `createV1Hooks` still returns `config`.

- [ ] **Step 3: Remove runtime command injection**

Delete `commandTemplate` and the `config` hook from `createV1Hooks`. Keep the custom tool, shell hook, and `void scheduleV1CommandInstallation(client)` unchanged.

- [ ] **Step 4: Run focused tests**

Run: `npm test -- test/adapters.test.ts`

Expected: PASS, including immediate setup and deferred managed-shim installation.

### Task 2: Document The Approved Lifecycle

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-11-24-active-devcontainer-routing-design.md`

- [ ] **Step 1: Update user documentation**

State that after V1 Git auto-install the `devcontainer` custom tool is immediately available, background shim installation occurs during that run, `/devcontainer` is available after one restart, and V2 commands remain immediate.

- [ ] **Step 2: Update the approved design and acceptance behavior**

Replace the synchronous V1 setup statement with the nonblocking lifecycle and update package acceptance criteria to require a first bootstrap plus second-process `/devcontainer status` recognition.

### Task 3: Verify Installed Behavior And Commit

**Files:**
- Verify: package and runtime files

- [ ] **Step 1: Run clean and package checks**

Run: `npm ci && npm run check && npm run pack:check`

Expected: clean install, typecheck, unit tests, and runtime-only package manifest pass.

- [ ] **Step 2: Verify local Git installation and V2 Host loading**

Install `git+file://$(pwd)` into an isolated prefix and load its exported entrypoint through the Host fixture.

- [ ] **Step 3: Verify the V1 two-process lifecycle**

With isolated HOME/XDG directories and OpenCode 1.18.29, run `opencode debug config` once to load the plugin and write the managed shim, then run it again and verify the resolved `command.devcontainer` entry recognizes `/devcontainer status`.

- [ ] **Step 4: Run Docker integration**

Run: `npm exec --yes --package=@devcontainers/cli@0.91.0 -- env RUN_DOCKER_INTEGRATION=1 npm run test:integration`

Expected: all exact-container integration tests pass.

- [ ] **Step 5: Inspect and commit**

Run: `git status --short && git diff --check && git diff`

Commit: `docs: clarify V1 command installation lifecycle`
