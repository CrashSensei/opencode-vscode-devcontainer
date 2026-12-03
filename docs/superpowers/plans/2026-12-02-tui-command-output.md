# TUI Command Output Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver `/vs-devcontainer` results directly through TUI toasts without admitting them to session context, while showing an explicit unsupported-client error in OpenCode Desktop.

**Architecture:** The server plugin exposes the existing controller through typed plugin RPC and retains only shell routing. A TUI plugin owns the functional slash command, calls RPC, and renders the response. A minimal experimental GUI plugin owns a Desktop-only slash command that always renders an unsupported-client error.

**Tech Stack:** TypeScript, OpenCode V2 server/TUI/GUI/RPC APIs, Vite GUI preset, Vitest

**Spec:** `docs/superpowers/specs/2026-12-02-tui-command-output-design.md`

## Global Constraints

- Never call `session.prompt()`, `session.synthetic()`, or another session inbox API for V2 command output.
- Keep Docker, state, controller, and router logic server-side.
- Keep the package root's `server: setupV1` export and the V1 managed Markdown command unchanged.
- Keep TUI and GUI runtime imports out of the package root entrypoint.
- Desktop support is only an error guard; it must not call RPC or implement devcontainer control.
- Use the exact Desktop message `Unsupported client: /vs-devcontainer currently supports the OpenCode TUI only.`

## Review Focus

- Empty or whitespace-only TUI input must execute `status` and use an informational toast (Task 2).
- Mixed-case or padded `on`/`off` input must retain the controller's accepted behavior and use a success toast (Task 2).
- Invalid command input and RPC transport failures must produce an error toast without an unhandled rejection (Task 2).
- Plugin cleanup/reload must remove server registrations and the TUI keymap layer rather than accumulating commands (Tasks 1 and 2).
- Every Desktop invocation, including invocations with arguments, must show only the unsupported-client error and perform no RPC/session work (Task 3).

---

### Task 1: Typed server RPC and session-free V2 registration

**Files:**
- Create: `src/rpc.ts`
- Modify: `src/v2.ts:1-83`
- Modify: `test/adapters.test.ts:342-422`

**Interfaces:**
- Produces: `DevcontainerRpc`, an RPC definition with id `vscode-devcontainer`, method `execute({ input: string }): Promise<{ text: string }>`, and no events.
- Produces: `registerV2(context, router, controller, project)` registering the shell hook and RPC implementation and returning an async cleanup function.
- Consumes: existing `ControllerLike.execute(input?: string): Promise<string>` and `RouterLike.wrap(...)`.

- [ ] **Step 1: Rewrite the V2 adapter test to fail on the desired registration**

Replace the synthetic-message test with `registers shell routing and exposes controller commands through RPC`. Capture `rpc.register(DevcontainerRpc, implementation)`, invoke `implementation.execute({ input: "status" }, context)`, and assert `{ text: "result:status" }`. Assert cleanup disposes both RPC and shell registrations. Construct the registration context with only `shell` and `rpc`, proving command and session APIs are no longer dependencies.

- [ ] **Step 2: Add review-focus assertions to the failing test**

Assert a controller rejection from the captured RPC implementation rejects with the same error, and invoke cleanup twice only if the returned OpenCode registrations document idempotent disposal; otherwise assert one cleanup disposes each registration once.

- [ ] **Step 3: Run the focused test and verify it fails**

Run: `npx vitest run test/adapters.test.ts`

Expected: FAIL because `DevcontainerRpc` and `context.rpc.register` are not implemented.

- [ ] **Step 4: Define the RPC contract**

In `src/rpc.ts`, export `DevcontainerRpc` using `Rpc.define` from `@opencode/plugin/rpc` with:

- id: `vscode-devcontainer`
- required string input property: `input`
- required string output property: `text`
- `events: {}`

- [ ] **Step 5: Replace the V2 server command with RPC registration**

Change `V2RegistrationContext` to expose `shell.hook` and `rpc.register`. Register `DevcontainerRpc` with `execute: async ({ input }) => ({ text: await controller.execute(input) })`. Remove `command.transform`, `session.synthetic`, and all associated disposal. Cleanup must dispose RPC and shell registrations.

- [ ] **Step 6: Run the focused test and verify it passes**

Run: `npx vitest run test/adapters.test.ts`

Expected: PASS.

- [ ] **Step 7: Commit the server boundary**

```bash
git add src/rpc.ts src/v2.ts test/adapters.test.ts
git commit -m "refactor: expose devcontainer commands through rpc"
```

### Task 2: Functional TUI slash command and toasts

**Files:**
- Create: `src/tui.ts`
- Create: `test/tui.test.ts`

**Interfaces:**
- Consumes: `DevcontainerRpc` from Task 1.
- Produces: default TUI `Plugin.define({ id: "vscode-devcontainer.tui", setup })` entrypoint.
- Produces: exported `registerTui(context)` helper returning the keymap layer cleanup function for isolated tests.

- [ ] **Step 1: Write failing registration and success tests**

In `test/tui.test.ts`, mock a context containing `client.rpc`, `keymap.layer`, and `ui.toast.show`. Capture the layer's `vs-devcontainer` command and assert:

- id is `vscode-devcontainer`
- slash is `{ name: "vs-devcontainer", arguments: true }`
- `run("status")` calls RPC with `{ input: "status" }`
- `{ text: "routing unavailable" }` produces `{ title: "VS Devcontainer", message: "routing unavailable", variant: "info" }`
- `run("on")` and `run("off")` produce `success` toasts
- `registerTui` returns the cleanup function returned by `keymap.layer`

- [ ] **Step 2: Add failing normalization and error tests**

Assert empty, whitespace-only, mixed-case, and padded operations are forwarded unchanged to RPC, while toast selection normalizes only for presentation. Assert both `Error("Docker unavailable")` and a non-Error rejection produce error toasts with title `VS Devcontainer`, no success/info toast, and no rejected `run()` promise.

- [ ] **Step 3: Run the focused test and verify it fails**

Run: `npx vitest run test/tui.test.ts`

Expected: FAIL because `src/tui.ts` does not exist.

- [ ] **Step 4: Implement the TUI plugin**

Implement `registerTui(context)` using `context.keymap.layer()`. The command handler calls `context.client.rpc(DevcontainerRpc).execute({ input: input ?? "" })`; it shows `success` for normalized `on`/`off`, `info` otherwise, and catches unknown failures with `error instanceof Error ? error.message : String(error)` before showing an `error` toast. Default-export `Plugin.define` with a stable TUI id and `setup: registerTui`.

- [ ] **Step 5: Run the focused test and verify it passes**

Run: `npx vitest run test/tui.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit the TUI command**

```bash
git add src/tui.ts test/tui.test.ts
git commit -m "feat: show devcontainer command results in TUI toasts"
```

### Task 3: Desktop guard, package exports, and GUI bundle

**Files:**
- Create: `src/gui.ts`
- Create: `test/gui.test.ts`
- Create: `vite.config.ts`
- Modify: `package.json:5-35`
- Modify: `package-lock.json`
- Modify: `test/package.test.ts:14-179`

**Interfaces:**
- Produces: default experimental GUI `Plugin.define({ setup })` entrypoint with no server/controller dependency.
- Produces: exported `registerDesktopGuard(context)` helper for isolated tests.
- Produces package exports `./tui`, `./rpc`, and `./gui-experimental`.

- [ ] **Step 1: Write the failing Desktop guard test**

In `test/gui.test.ts`, capture the `Command` supplied through `context.add`. Assert command id `vs-devcontainer`, slash `{ name: "vs-devcontainer", arguments: true }`, and every `run(input)` call shows exactly:

```ts
{
  variant: "error",
  title: "Unsupported client: /vs-devcontainer currently supports the OpenCode TUI only.",
}
```

Assert the test context has no RPC or session dependency.

- [ ] **Step 2: Run the focused guard test and verify it fails**

Run: `npx vitest run test/gui.test.ts`

Expected: FAIL because `src/gui.ts` does not exist.

- [ ] **Step 3: Implement the Desktop-only guard**

Default-export `Plugin.define({ setup })` from `@opencode/plugin/gui`. `registerDesktopGuard(context)` registers one slash command and shows only the exact error toast; it ignores arguments and performs no RPC call.

- [ ] **Step 4: Run the focused guard test and verify it passes**

Run: `npx vitest run test/gui.test.ts`

Expected: PASS.

- [ ] **Step 5: Add package/build tests before changing packaging**

Extend `test/package.test.ts` to assert:

- `exports["./tui"] === "./dist/tui.js"`
- `exports["./rpc"] === "./dist/rpc.js"`
- `exports["./gui-experimental"] === "./dist/gui-experimental.cjs"`
- a fresh installed package contains all four exported files
- the root export still exposes both V2 `setup` and V1 `server`
- the managed V1 command and `vs_devcontainer` tool remain present

- [ ] **Step 6: Run package tests and verify the new assertions fail**

Run: `npx vitest run test/package.test.ts`

Expected: FAIL because the new exports and GUI bundle are absent.

- [ ] **Step 7: Configure package exports and GUI bundling**

Add the three exports to `package.json`. Add exact dev dependencies `vite@7.3.7`, `vite-plugin-solid@2.11.10`, and `solid-js@1.9.17`, matching the `@opencode/plugin` 2.4.1 development matrix. Create `vite.config.ts` using `gui({ entry: "src/gui.ts", outFile: "dist/gui-experimental.cjs" })`. Set `build` to `vite build && tsc -p tsconfig.build.json`, so Vite may clean/create `dist` before TypeScript adds the server/TUI/RPC output. Regenerate `package-lock.json` with `npm install`.

- [ ] **Step 8: Run package and build checks**

Run: `npx vitest run test/gui.test.ts test/package.test.ts`

Expected: PASS.

Run: `npm run build`

Expected: PASS with `dist/gui-experimental.cjs`, `dist/tui.js`, and `dist/rpc.js` present.

- [ ] **Step 9: Commit packaging and Desktop guard**

```bash
git add src/gui.ts test/gui.test.ts vite.config.ts package.json package-lock.json test/package.test.ts dist
git commit -m "feat: add TUI and Desktop plugin entrypoints"
```

### Task 4: Documentation and full compatibility verification

**Files:**
- Modify: `README.md:10-59`
- Modify: `docs/superpowers/specs/2026-12-02-tui-command-output-design.md`
- Add: `docs/superpowers/plans/2026-12-02-tui-command-output.md`

**Interfaces:**
- Consumes: completed server, TUI, RPC, and GUI entrypoints from Tasks 1–3.
- Produces: user-facing compatibility and command-output documentation.

- [ ] **Step 1: Update README behavior and compatibility**

Document that V2 `/vs-devcontainer` is functional in the TUI, reports through toasts without entering session history/context, and intentionally shows an unsupported-client error in Desktop. Keep the V1 installation and managed-command guidance unchanged.

- [ ] **Step 2: Run all normal verification**

Run: `npm run typecheck`

Expected: exit 0.

Run: `npm test`

Expected: all non-integration tests pass.

Run: `npm run check:dist`

Expected: exit 0 with no stale or uncommitted `dist` output.

Run: `npm run pack:check`

Expected: dry-run package includes `dist/index.js`, `dist/tui.js`, `dist/rpc.js`, `dist/gui-experimental.cjs`, and `command/vs-devcontainer.md`.

- [ ] **Step 3: Run the V1 acceptance test**

Run: `RUN_V1_ACCEPTANCE=1 npm run test:v1-acceptance`

Expected: OpenCode 1.18.29 acceptance passes, including the managed command, `vs_devcontainer` tool, status, and off operations.

- [ ] **Step 4: Commit documentation and final generated output**

```bash
git add README.md docs/superpowers/specs/2026-12-02-tui-command-output-design.md docs/superpowers/plans/2026-12-02-tui-command-output.md dist
git commit -m "docs: describe client-specific devcontainer commands"
```
