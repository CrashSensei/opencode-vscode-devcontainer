# Active Devcontainer Routing Design

> **Historical naming:** `2026-11-25-vscode-devcontainer-naming-design.md` supersedes the public package, plugin, command, tool, command-file, and state-directory identifiers used in this original design.

## Summary

Build a Git-installable OpenCode server plugin that keeps OpenCode on the host while routing shell execution into the VS Code devcontainer already running for the current project. Host-side OpenCode retains its existing authentication, configuration, session history, and file access. The plugin never creates or manages containers.

Container routing is explicitly enabled per project and remains enabled across OpenCode restarts until the user disables it. When enabled, routing fails closed: a command must execute in the selected devcontainer or return a clear error. It must never silently execute on the host.

One repository-root package supports OpenCode V1 1.18.29 and newer and OpenCode V2 through separate adapters over shared routing logic. Version one supports Docker hosts on Linux and macOS. It requires the Docker CLI and a Dev Containers CLI whose `exec` command supports `--container-id`; version 0.91.0 is the initial tested version.

## Goals

- Run OpenCode itself on the host so user authentication and session history remain in the host home directory.
- Execute OpenCode shell commands in the active VS Code devcontainer for the project.
- Discover the existing container without starting, rebuilding, stopping, or replacing it.
- Require no committed host paths or per-project configuration.
- Install directly from the Git repository without requiring an npm release.
- Support OpenCode V1 1.18.29+ and V2 from one package.
- Preserve the devcontainer's configured remote user and environment by executing through the Dev Containers CLI.
- Recover automatically when VS Code rebuilds or restarts the container.
- Prevent accidental host command execution while routing is enabled.

## Non-Goals

- Running the OpenCode process inside the container.
- Mounting or copying OpenCode credentials into the container.
- Starting, stopping, rebuilding, or deleting devcontainers.
- Executing commands against arbitrary Docker containers.
- Routing OpenCode file tools through the container. They continue to operate on the shared host workspace.
- Supporting Windows or Podman in version one.
- OpenCode V1 releases older than 1.18.29 are explicitly unsupported because they lack the dual object entrypoint.
- Supporting working directories outside the mapped project workspace.

## User Experience

The plugin exposes one OpenCode command with three operations:

- `/devcontainer on` validates dependencies, discovers the active container, verifies execution, and persists routing for the current project.
- `/devcontainer off` removes persisted routing for the current project.
- `/devcontainer` or `/devcontainer status` reports whether routing is enabled and, when possible, the currently selected container and path mapping.

Installing the plugin does not change execution by itself. Projects that have not been enabled continue using OpenCode's normal host shell behavior.

Activation reports the selected container ID, container name, host project root, and container workspace root. If discovery finds no candidate or multiple candidates, activation makes no state change and explains what was found.

The repository root is an installable package. V2 users can install it with OpenCode's Git package support, for example `opencode plugin add github:<account>/<repository>`, or configure the same Git package under `plugins`. V1 users configure the Git package under the singular `plugin` key. HTTPS and SSH Git package specifications are also supported. Installation must not depend on generated files excluded from Git.

## Architecture

The plugin has five focused components.

### Package And Version Adapters

The repository root contains the package manifest and the default server entrypoint. The manifest exposes the server plugin from `.` so OpenCode can install a GitHub shortcut, HTTPS Git URL, SSH Git URL, branch, tag, or commit without a repository subdirectory selector. Runtime dependencies include the SDKs required by both supported OpenCode generations.

The default export uses OpenCode's official dual-version object shape:

```js
export default {
  ...Plugin.define({ id: "active-devcontainer", setup: setupV2 }),
  server: setupV1,
}
```

V2 invokes `setup()` and registers `shell.create.before` plus a command transform, making `/devcontainer` available immediately. V1 invokes `server()`, resolves OpenCode's host config directory locally without a client RPC, awaits the managed write of its packaged, marker-tagged `devcontainer.md` shim, and then returns a `tool.execute.before` hook plus the V1 `devcontainer` custom tool. It updates only a previously managed copy and reports rather than overwrites an unrelated command, permission failure, or symlink at the same path, without disabling the tool or routing hooks and without leaving an unhandled rejection. V1 discovers slash commands before plugin setup, so the custom tool is available in the first process; if the managed write succeeds, the persisted `/devcontainer` command is available in the next process. The shim exposes the same operations by invoking the custom tool. The adapters translate version-specific contexts and hook payloads into shared discovery, state, path-mapping, and command-building modules; routing policy is not duplicated.

The V1 adapter supports 1.18.29 and newer because that is the first V1 release supporting the dual object entrypoint. Older V1 releases would require a separate package version or entrypoint and are outside version-one scope.

### Project State

Project state uses a small shared JSON file at `$XDG_STATE_HOME/opencode/active-devcontainer/state.json`. When `XDG_STATE_HOME` is unset, the fallback is `~/.local/state/opencode/active-devcontainer/state.json` on Linux and `~/Library/Application Support/opencode/active-devcontainer/state.json` on macOS. A key derived from the canonical project path stores only the enabled flag and a schema version. Container IDs and path mappings are not persisted because they become stale after a rebuild.

Both version adapters use this state store, so activation survives OpenCode restarts and an upgrade from V1 to V2. Updates use atomic replacement and user-only file permissions. The file contains no credentials or project content.

Canonicalization resolves symlinks where possible and removes insignificant trailing separators. Moving a project therefore creates a distinct state entry and requires activation at the new location.

### Container Discovery

Discovery performs these steps:

1. List running Docker containers whose `devcontainer.local_folder` label exactly equals the canonical project root.
2. If exactly one container matches, select it.
3. If none match, inspect running containers carrying Dev Container identity metadata and retain those with a bind mount whose source is the project root or an ancestor of it.
4. If the fallback has exactly one match, select it.
5. Return a descriptive no-match or ambiguity error for every other result.

Only running containers with `devcontainer.local_folder`, `devcontainer.config_file`, or a valid standard `devcontainer.metadata` label are eligible. A malformed metadata value does not grant identity, and an unrelated container is not eligible merely because it has a broad host mount. Exact label matches take precedence over mount fallback, but multiple exact matches remain an error rather than choosing the first result. Discovery also captures the optional `devcontainer.config_file` label so execution can load the same local configuration used to create the container.

Every shell execution runs discovery again. This ensures a newly rebuilt container is selected without changing plugin state. Docker inspection can be cached only within one execution attempt; no cross-command container identity cache is required for version one.

### Path Mapping

For an exact `devcontainer.local_folder` match, the canonical host project root maps to the default remote working directory reported by a harmless command executed through `devcontainer exec --container-id <id> pwd`.

For mount fallback, the mapping uses the longest bind-mount source that contains the host project root. The container project root is the corresponding mount destination plus the project's relative suffix within that source.

For each shell launch, the router canonicalizes the requested host CWD and requires it to be the project root or a descendant. It appends that relative suffix to the container project root. A CWD outside the mapped project is rejected.

### Shell Router

The V2 adapter registers OpenCode's `shell.create.before` hook. The V1 adapter applies the same router in `tool.execute.before` when the tool is the built-in `bash` tool. If routing is disabled for the current project, the adapter leaves the event or tool arguments unchanged. If routing is enabled, it:

1. Discovers exactly one current container.
2. Resolves the host CWD to a container CWD.
3. Rewrites the command to execute through the Dev Containers CLI by exact ID.
4. Leaves OpenCode responsible for the wrapper process timeout and cancellation.

When the selected container has a readable `devcontainer.config_file` label, the router passes it through `--config`. Otherwise the Dev Containers CLI uses metadata already stored on the selected container. The effective command is equivalent to:

```sh
devcontainer exec --container-id <id> [--config <config-path>] /bin/sh -lc 'cd <container-cwd> && <original-command>'
```

The implementation constructs this command with strict POSIX shell quoting for every dynamic value. It rejects NUL-containing inputs. The Dev Containers CLI applies the container's `remoteUser`, `remoteEnv`, and `userEnvProbe` metadata. The command's exit status is returned unchanged to OpenCode.

Version one uses `/bin/sh -lc` as the portable container command shell. Projects that require another shell can invoke it explicitly in their command; automatic shell selection is outside the initial scope.

## Dependency Validation

Activation validates all prerequisites before persisting state:

1. `docker version` can communicate with the active Docker daemon.
2. `devcontainer` is available on `PATH`.
3. The discovered container is running.
4. A harmless command succeeds through `devcontainer exec --container-id <id>`.
5. The returned container workspace directory can be mapped to the project.

The exact-ID probe is the authoritative compatibility check. If an older Dev Containers CLI rejects `--container-id`, the error states that a compatible CLI is required and that version 0.91.0 or newer is recommended.

## Error Handling

When routing is enabled, all routing failures prevent command execution. Errors distinguish at least these cases:

- Docker CLI missing or daemon unavailable.
- Dev Containers CLI missing or incompatible.
- No running Dev Container matches the project.
- Multiple matching containers make selection ambiguous.
- The selected container exits between discovery and execution.
- The host CWD is outside the mapped workspace.
- The container lacks `/bin/sh` or rejects the command.
- The Dev Containers CLI fails before starting or communicating with the inner command.

An inner command that runs and returns nonzero is a normal command failure; its output and exit status pass through unchanged. Infrastructure failures detected before wrapper launch add concise routing context and suggest `/devcontainer status` or `/devcontainer off`. After wrapper launch, the plugin cannot reliably distinguish a Dev Containers CLI infrastructure failure from an ordinary inner-command nonzero exit, so it adds no diagnostic that could misclassify the command and preserves the original output and status. The plugin never retries a command in another container or on the host because doing so could duplicate side effects.

## Security

- No credentials or OpenCode state are mounted, copied, or forwarded into the container.
- Host environment variables are available to the host-side Docker and Dev Containers CLIs but are not explicitly forwarded to the inner command.
- Container selection accepts only running containers with Dev Container identity metadata.
- Dynamic shell values are POSIX-quoted; container IDs originate from Docker inspection rather than user input.
- Ambiguous discovery fails instead of guessing.
- Enabled routing fails closed instead of falling back to host execution.
- The plugin does not expose container lifecycle operations.
- The shared state file uses atomic writes and user-only permissions.

## Testing

### Unit Tests

Unit tests use injected process and storage adapters to cover:

- Canonical project keys and persisted enable/disable behavior.
- Shared state compatibility between V1 and V2 adapters.
- Exact `devcontainer.local_folder` selection.
- Dev Container metadata filtering.
- Bind-mount fallback and longest-prefix mapping.
- No-match and ambiguous-match errors.
- Nested CWD mapping and outside-workspace rejection.
- POSIX quoting for spaces, quotes, newlines, and shell operators.
- Rejection of NUL-containing values.
- Shell events remaining untouched when routing is disabled.
- Shell rewriting when routing is enabled.
- Failure without host fallback for every routing error.
- Rediscovery selecting a replacement container after rebuild.
- Dependency and exact-ID capability probe failures.
- Equivalent V1 tool-hook and V2 shell-hook command construction.

### Integration Tests

Docker integration tests create disposable, labeled containers with temporary bind mounts and verify:

- Selection by exact Dev Container label.
- Selection by the guarded mount fallback.
- Execution in the exact discovered container ID.
- Nested working-directory behavior.
- Exit-code and output propagation.
- Ambiguity handling with two eligible containers.
- Failure after the selected container stops.

Tests that require Docker or the Dev Containers CLI are separately marked so unit tests remain runnable without either dependency. The Docker acceptance fixture verifies standard metadata-only fallback, a created non-root `remoteUser`, `remoteEnv`, `userEnvProbe`-derived environment, original nonzero output/status, and replacement-container rediscovery without reactivation.

Package acceptance tests install the plugin from a local Git repository for V2 and load the installed JavaScript through the supported V2 Node Host. OpenCode V1 1.18.29's on-demand `git+file://` installer is defective and unsupported for this acceptance path: V1 validation first performs a standard npm Git installation, then configures the resulting preinstalled package directory by file URL. The opt-in V1 test runs the actual 1.18.29 executable, verifies that first bootstrap sets up the custom tool and persists the managed shim before exit, and verifies that a second process recognizes `/devcontainer status`. Separate installed-package processes verify persisted activation-state visibility across restart and disable behavior. The final V1 `github:ACCOUNT/REPOSITORY` smoke requires a configured remote and verifies the standard remote Git package path before release.

## Documentation

The README will document:

- Git repository installation through GitHub shortcuts, HTTPS, and SSH.
- V1 `plugin` and V2 `plugins` configuration examples.
- The V1 first-process custom tool, conditional one-restart slash-command lifecycle after successful shim installation, and immediate V2 command behavior.
- The V1 1.18.29 minimum and the tested V2 version.
- Docker and Dev Containers CLI prerequisites.
- The tested CLI version and exact-ID capability requirement.
- The activation, status, and disable commands.
- The host/file-tool versus container/shell-tool execution boundary.
- Discovery rules and ambiguity resolution.
- Fail-closed behavior and troubleshooting steps.
- Linux and macOS support boundaries.

## Acceptance Criteria

- A user opens a project in a VS Code devcontainer, starts OpenCode from the same host project folder, runs `/devcontainer on`, and subsequent shell commands execute as the devcontainer remote user.
- OpenCode authentication and session history remain in the host user's normal OpenCode directories.
- File tools edit the host workspace and changes are immediately visible inside the bind-mounted container.
- Rebuilding the VS Code devcontainer does not require reactivation; the next shell command discovers the replacement container.
- Missing, stopped, or ambiguous containers cause a routing error and never execute the command on the host.
- No repository configuration contains user-specific absolute paths.
- The plugin installs from the repository root through a Git package specification.
- On V1, the first process after Git auto-install exposes the `devcontainer` custom tool while attempting the managed shim write; the next process recognizes `/devcontainer status` only when that write succeeds, while failures remain visible and do not disable the custom tool.
- On V2, `/devcontainer` is registered in the first process.
- The same installed package routes commands on OpenCode V1 1.18.29 and V2, with activation state retained when moving between them.
