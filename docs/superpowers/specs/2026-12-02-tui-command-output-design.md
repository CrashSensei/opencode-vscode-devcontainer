# TUI Command Output Design

## Intent

Make `/vs-devcontainer on|off|status` behave as a native OpenCode TUI command. Command results must be shown directly to the user and must never enter the session context or cause an agent response.

## Goals

- Register `/vs-devcontainer` in the TUI.
- Execute devcontainer operations in the server plugin through typed plugin RPC.
- Show successful controller results in a TUI toast.
- Show controller or transport failures in an error toast.
- Remove the V2 command's use of `session.synthetic()`.
- Load the TUI part automatically with the existing plugin package.
- Register a Desktop-only guard that shows an explicit unsupported-client error when `/vs-devcontainer` is invoked.

## Non-goals

- Changing V1 command behavior.
- Implementing devcontainer control in OpenCode Desktop.
- Changing shell-routing failure presentation; this design concerns explicit `/vs-devcontainer` commands.
- Persisting command invocations or results in session history.

## Constraints

- Docker, state, and devcontainer resolution remain server-side.
- The TUI must not duplicate controller logic.
- Existing shell routing remains registered by the server plugin.
- The package remains a single installation; its `./tui` and `./rpc` exports load alongside its server entrypoint.
- The package root continues exposing `server: setupV1`; V1 must not import or load the TUI entrypoint.
- The Desktop guard uses OpenCode's experimental `./gui-experimental` API and contains no controller or routing logic.

## Approaches Considered

### TUI command calling server RPC — selected

The TUI registers the slash command, calls a typed RPC method implemented by the server plugin, and displays the returned text. This gives the invoking client a direct request/response path and does not involve the session inbox.

### Server command broadcasting an event — rejected

The server command could emit an event consumed by TUI clients. This requires session/client correlation and risks displaying a result in multiple connected clients. It is unnecessary for a command initiated by one TUI.

## Design

Define a plugin RPC contract with one method accepting the command argument text and returning `{ text: string }`. The server plugin registers an implementation that delegates to the existing `Controller.execute()`.

The TUI plugin registers `/vs-devcontainer` through `context.keymap.layer()`. Its handler calls the RPC method with the provided argument text:

- A successful RPC response is displayed verbatim in a toast. State-changing `on` and `off` operations use a success toast; `status` uses an informational toast.
- A thrown controller, RPC, or connection error is converted to a concise error toast.
- No `session.prompt()`, `session.synthetic()`, or other session inbox API is called.

The server entrypoint continues to register the shell routing hook, but no longer registers the V2 server command. Package exports add `./tui` and `./rpc`, and the build emits their JavaScript and declaration files.

The package also exports a prebuilt `./gui-experimental` bundle. Its only contribution is a Desktop slash command named `vs-devcontainer`; invoking it shows an error toast with the exact message `Unsupported client: /vs-devcontainer currently supports the OpenCode TUI only.` It never calls RPC or modifies a session.

## Verification

- Unit-test RPC delegation and error propagation.
- Unit-test TUI command registration, argument forwarding, success/info variants, and error toast behavior.
- Unit-test the Desktop guard's command registration and exact unsupported-client error toast.
- Update the V2 adapter test to prove no synthetic session dependency or command registration remains.
- Run the existing OpenCode 1.18.29 acceptance test to prove the managed Markdown command and `vs_devcontainer` tool still work.
- Run typecheck, unit tests, distribution checks, and package dry-run.
