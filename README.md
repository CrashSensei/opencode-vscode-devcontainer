# opencode-active-devcontainer

Run OpenCode on the host while routing shell commands into the VS Code devcontainer already running for the same project. OpenCode authentication, configuration, session history, and file tools remain on the host.

## Requirements

- Linux or macOS
- Docker
- Dev Containers CLI 0.91.0 or newer with `exec --container-id`
- OpenCode V1 1.18.29 or newer, or OpenCode V2

OpenCode V1 versions older than 1.18.29 are explicitly unsupported because they cannot load the dual V1/V2 package entrypoint.
V2 compatibility is tested against the `@opencode/plugin` 2.4.1 API and its Node host fixture.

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

Activation is persisted per canonical project path and shared between supported V1 and V2 installations. Container IDs and path mappings are rediscovered for every command, so rebuilding the VS Code container does not require reactivation.

## Execution Boundary

- OpenCode, credentials, session history, configuration, and file tools run on the host.
- Shell commands run through `devcontainer exec --container-id` as the devcontainer remote user.
- The plugin never creates, starts, stops, rebuilds, or deletes a container.
- When routing is enabled, discovery or execution failures stop the command. There is no host fallback.

## Container Selection

The plugin first matches the canonical project path exactly against `devcontainer.local_folder`. If no exact label matches, it considers only Dev Container-labeled running containers with a bind mount containing the project. No match or multiple matches is an error; the plugin never guesses among ambiguous candidates.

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
