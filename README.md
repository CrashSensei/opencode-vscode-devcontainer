# opencode-vscode-devcontainer

Run OpenCode on the host while routing shell commands into the VS Code devcontainer already running for the same project. OpenCode authentication, configuration, session history, and file tools remain on the host.

## Requirements

- Linux or macOS
- Docker
- Dev Containers CLI 0.91.0 or newer with `exec --container-id`
- OpenCode V1 1.18.29 or newer, or the OpenCode V2 TUI

OpenCode V1 versions older than 1.18.29 are explicitly unsupported because they cannot load the dual V1/V2 package entrypoint.
V2 compatibility is tested against the `@opencode/plugin` 2.4.1 server, TUI, RPC, and experimental GUI APIs.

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

On the first V1 process after Git auto-install, the `vs_devcontainer` custom tool is available immediately, but V1 has already discovered slash commands before the plugin can install its managed command shim. During that run, ask OpenCode to use the `vs_devcontainer` tool with action `on`, `status`, or `off`. If managed shim installation succeeds, restart OpenCode once to make `/vs-devcontainer` available. A collision, permission error, or symlink at the command path is reported to stderr without disabling the immediate custom tool or routing hooks. The V2 TUI registers `/vs-devcontainer` immediately and does not require this restart.

Replace `ACCOUNT/REPOSITORY` with this repository's GitHub location. Git branches, tags, commit hashes, HTTPS URLs, and SSH URLs use OpenCode's standard Git package syntax.

OpenCode V1 1.18.29 has a defective on-demand installer for local `git+file://` package specifications. Local V1 acceptance testing therefore performs a standard npm Git installation first and configures the resulting preinstalled package directory by file URL. The final V1 `github:ACCOUNT/REPOSITORY` smoke requires this repository to have a configured remote. V2's automated local Git installation test continues to use `git+file://` directly.

## Use

Open the project in a VS Code devcontainer. In a host terminal, change to the same project folder and start OpenCode.

For V1's first process after installation, use the immediate custom tool alternative described above. After a successful managed shim installation, restart once before using these slash commands:

```text
/vs-devcontainer on
/vs-devcontainer status
/vs-devcontainer off
```

In OpenCode V2, these commands execute through the plugin's server RPC and display their results directly as TUI toasts. The invocation and result do not enter session history or agent context. OpenCode Desktop does not currently support these controls; invoking `/vs-devcontainer` there displays an explicit unsupported-client error instead of contacting the controller.

Activation is persisted per canonical project path and shared between supported V1 and V2 installations. Container IDs and path mappings are rediscovered for every command, so rebuilding the VS Code container does not require reactivation.

When setting a shell tool's `workdir`, use the host project path (or a descendant). The plugin maps it to the container workspace shown by `/vs-devcontainer status`. If a shell command returns a container workspace path and it is reused as `workdir`, the plugin defensively normalizes that recognized path back to the host project mapping.

## Execution Boundary

- OpenCode, credentials, session history, configuration, and file tools run on the host.
- Shell commands run through `devcontainer exec --container-id` as the devcontainer remote user.
- The plugin never creates, starts, stops, rebuilds, or deletes a container.
- When routing is enabled, discovery or execution failures stop the command. There is no host fallback.

## Container Selection

The plugin first matches the canonical project path exactly against `devcontainer.local_folder`. If no exact label matches, it considers only running containers with `devcontainer.local_folder`, `devcontainer.config_file`, or valid standard `devcontainer.metadata` identity and a bind mount containing the project. No match or multiple matches is an error; the plugin never guesses among ambiguous candidates.

## Troubleshooting

- `Compatible Dev Containers CLI ... required`: install or update `@devcontainers/cli`, then verify `devcontainer exec --help` lists `--container-id`.
- `No running Dev Container matches`: open the same host folder in VS Code and confirm its devcontainer is running.
- `Multiple running Dev Containers match`: stop the duplicate project container; the plugin intentionally refuses to guess.
- `Working directory ... outside the routed project`: disable routing or run the command from within the project.

Failures detected before the wrapper starts include `/vs-devcontainer status` and `/vs-devcontainer off` guidance. Once `devcontainer exec` launches, the plugin cannot reliably distinguish an infrastructure failure from an ordinary nonzero inner command, so it preserves output and exit status without adding potentially misleading diagnostics.

## Development

```sh
npm ci
npm run check
npm run pack:check
RUN_V1_ACCEPTANCE=1 npm run test:v1-acceptance
npm exec --yes --package=@devcontainers/cli@0.91.0 -- env RUN_DOCKER_INTEGRATION=1 npm run test:integration
```

The V1 acceptance command installs and invokes OpenCode 1.18.29 from its isolated fixture prefix. It uses the supported plugin fixture: a standard npm installation from a local Git repository followed by configuration of that preinstalled package. It does not claim that V1's defective on-demand `git+file://` installer works. A remote `github:ACCOUNT/REPOSITORY` smoke remains a release-time check.
