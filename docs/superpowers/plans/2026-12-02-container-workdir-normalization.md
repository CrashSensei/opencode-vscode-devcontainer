# Container Workdir Normalization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route shell commands when `workdir` is expressed as either the host project path or the active devcontainer workspace path, while telling AI clients to prefer host paths.

**Architecture:** Resolve the container mapping before canonicalizing the incoming working directory. A pure helper translates only the resolved container root and its lexical descendants to host-space candidates; existing host canonicalization and project-boundary validation remain authoritative. Controller output and README text document the preferred host-path contract.

**Tech Stack:** TypeScript, Node.js path APIs, Vitest, npm/tsc

**Spec:** `docs/superpowers/specs/2026-12-02-container-workdir-normalization-design.md`

## Global Constraints

- Accept host project paths and the resolved container workspace root or its descendants.
- Do not accept arbitrary container paths or prefix-like workspace siblings.
- Canonicalize translated host paths so existing symlink resolution and project-boundary checks remain in force; preserve current handling of nonexistent paths.
- Preserve fail-closed routing, existing shell quoting, container discovery, and persisted state behavior.
- Continue supporting Node.js 20 or newer on Linux and macOS without new dependencies.

## Review Focus

- A container root containing spaces must map without splitting path components; Task 1 tests this.
- A recognized container descendant that does not yet exist on the host must preserve current lexical handling; Task 1 tests this.
- A `..` traversal escaping the container root must not become a host-project path; Task 1 tests this.
- A translated host descendant that resolves through a symlink outside the project must still be rejected; Task 1 tests this.
- Guidance must interpolate paths as plain output rather than shell syntax, including spaces; Task 2 tests exact multiline output.

---

### Task 1: Normalize recognized container working directories

**Files:**
- Modify: `src/router.ts:3-145`
- Test: `test/router.test.ts:22-278`

**Interfaces:**
- Produces: `normalizeShellCwd(project: string, cwd: string, containerProjectRoot: string): string`, exported from `src/router.ts`; returns the corresponding host-space path for a recognized container root/descendant and otherwise returns `cwd` unchanged.
- Updates: `Router.wrap(project: string, cwd: string, command: string): Promise<string | undefined>` without changing its public signature.

- [ ] **Step 1: Add failing pure-helper tests**

Import `normalizeShellCwd` in `test/router.test.ts` and add cases asserting:

```ts
expect(normalizeShellCwd("/host/project", "/workspaces/project", "/workspaces/project"))
  .toBe("/host/project");
expect(normalizeShellCwd("/host/project", "/workspaces/project/src/deep", "/workspaces/project"))
  .toBe("/host/project/src/deep");
expect(normalizeShellCwd("/host/my app", "/workspaces/my app/src", "/workspaces/my app"))
  .toBe("/host/my app/src");
expect(normalizeShellCwd("/host/project", "/workspaces/project//src/./deep", "/workspaces/project"))
  .toBe("/host/project/src/deep");
expect(normalizeShellCwd("/host/project", "/workspaces/project-other", "/workspaces/project"))
  .toBe("/workspaces/project-other");
expect(normalizeShellCwd("/host/project", "/workspaces/project/../other", "/workspaces/project"))
  .toBe("/workspaces/project/../other");
expect(normalizeShellCwd("/host/project", "/host/project/src", "/workspaces/project"))
  .toBe("/host/project/src");
```

- [ ] **Step 2: Run the helper tests to verify they fail**

Run: `npx vitest run test/router.test.ts`

Expected: FAIL because `normalizeShellCwd` is not exported.

- [ ] **Step 3: Implement the pure path translation helper**

In `src/router.ts`, implement `normalizeShellCwd(project: string, cwd: string, containerProjectRoot: string): string` using `node:path.posix.relative` for the container-side boundary and the host `join` function for accepted suffixes. Accept only an empty suffix or a suffix that is neither absolute nor `..`/`../...`; return unrecognized input unchanged.

- [ ] **Step 4: Run the helper tests to verify they pass**

Run: `npx vitest run test/router.test.ts`

Expected: PASS.

- [ ] **Step 5: Add failing router integration tests**

Add tests proving `Router.wrap`:

- accepts `/workspaces/project/src` and emits `cd '/workspaces/project/src'` when the host project is `/host/project`;
- accepts a recognized nested container path whose corresponding host path does not exist, preserving current lexical canonicalization behavior;
- still accepts `/host/project/src` unchanged;
- rejects `/workspaces/project-other` rather than wrapping it;
- creates a temporary host project with a symlink descendant pointing outside, receives the equivalent container descendant, and rejects it as outside the project after canonicalization.

- [ ] **Step 6: Run the router tests to verify the container-path cases fail**

Run: `npx vitest run test/router.test.ts`

Expected: the accepted container root/descendant assertions FAIL under the current canonicalize-before-resolve order; rejection assertions guard the existing safety boundary.

- [ ] **Step 7: Reorder resolution and canonicalization in `Router.wrap`**

Canonicalize `project`, resolve the container mapping, pass `cwd` through `normalizeShellCwd`, canonicalize that resulting host candidate, and then call existing `mapContainerCwd`. Keep disabled routing's early return and the existing contextual error wrapper unchanged.

- [ ] **Step 8: Run focused routing tests**

Run: `npx vitest run test/router.test.ts test/adapters.test.ts`

Expected: PASS.

- [ ] **Step 9: Commit the routing behavior**

```bash
git add src/router.ts test/router.test.ts
git commit -m "fix: normalize devcontainer shell workdirs"
```

### Task 2: Explain the shell workdir contract

**Files:**
- Modify: `src/controller.ts:88-94`
- Modify: `test/controller.test.ts:111-127`
- Modify: `README.md:45-64`
- Regenerate: `dist/router.js`
- Regenerate: `dist/controller.js`

**Interfaces:**
- Consumes: the dual-path routing behavior from Task 1.
- Updates: enabled/status controller output with one additional guidance line; no signature changes.

- [ ] **Step 1: Add the failing controller-output assertion**

Update the enabled-status test to use host and container roots containing spaces and expect this exact final line:

```text
Shell tool workdir: use the host path /host/my project (or a descendant), not the container workspace path; the plugin maps it automatically.
```

Retain assertions for the enabled project, full container ID, and `Container workspace: /workspaces/my project` lines.

- [ ] **Step 2: Run the controller test to verify it fails**

Run: `npx vitest run test/controller.test.ts`

Expected: FAIL because `Controller.describe` does not include workdir guidance.

- [ ] **Step 3: Add exact guidance to `Controller.describe`**

Append:

```ts
`Shell tool workdir: use the host path ${project} (or a descendant), not the container workspace path; the plugin maps it automatically.`
```

- [ ] **Step 4: Run the controller test to verify it passes**

Run: `npx vitest run test/controller.test.ts`

Expected: PASS.

- [ ] **Step 5: Document preferred and tolerated workdir forms**

In README's **Use** or **Execution Boundary** section, state that shell tool `workdir` should use the host project path or a descendant, that the plugin maps it to the displayed container workspace, and that recognized container workspace paths are normalized defensively when reused.

- [ ] **Step 6: Regenerate committed runtime output**

Run: `npm run build`

Expected: `dist/router.js` and `dist/controller.js` reflect source changes with no unrelated generated changes.

- [ ] **Step 7: Run complete verification**

Run: `npm run check`

Expected: typecheck, all non-integration tests, build, and committed-dist check PASS.

Run: `npm run pack:check`

Expected: package dry run succeeds and includes the updated `dist`, `src`, and README files.

- [ ] **Step 8: Commit guidance, documentation, and generated output**

```bash
git add src/controller.ts test/controller.test.ts README.md dist/router.js dist/controller.js docs/superpowers/specs/2026-12-02-container-workdir-normalization-design.md docs/superpowers/plans/2026-12-02-container-workdir-normalization.md
git commit -m "docs: clarify routed shell workdirs"
```
