# VS Code Devcontainer Naming Design

## Intent

Make the plugin's public identity accurately communicate its focused purpose: connecting host OpenCode to a devcontainer already launched by VS Code. Avoid collisions with community plugins and maintained forks that use `/devcontainer` for broader container and workspace management.

## Approaches

1. **Focused VS Code plugin:** rename all public identifiers around VS Code and publish the current functionality independently. Selected because it solves the immediate workflow without implying container lifecycle ownership.
2. **Generic plugin with a VS Code backend:** retain `/devcontainer`, add backend abstractions, and delay publication. Rejected because it introduces architecture for uncommitted future features and preserves the collision.
3. **General devcontainer manager:** merge clone, worktree, creation, and lifecycle features before publication. Rejected for now because it reverses current non-goals and substantially expands maintenance and security scope.

## Naming

- Package: `opencode-vscode-devcontainer`
- Plugin ID: `vscode-devcontainer`
- User command: `/vs-devcontainer`
- V1 tool: `vs_devcontainer`
- Managed V1 command file: `vs-devcontainer.md`
- State directory: `opencode/vscode-devcontainer/`

The old `/devcontainer` command and `devcontainer` tool will not remain as aliases because aliases would preserve the collision this change is intended to remove. The package has not been publicly released, so no state or identifier migration is required.

## Scope

Behavior remains unchanged. The plugin still discovers a running VS Code devcontainer, keeps OpenCode state on the host, and routes enabled shell commands through the exact running container. It does not create, start, stop, rebuild, clone, or otherwise manage devcontainers.

General devcontainer management remains a possible future project, not an extension point required by this rename.

## Verification

- Unit and integration tests use the new package, plugin, command, tool, command-file, and state-directory names.
- Git package installation and V1/V2 loader acceptance tests continue to pass.
- README examples consistently use `/vs-devcontainer` and explain the VS Code-specific scope.
- A repository-wide scan finds no active runtime or documentation references to the old public identifiers, except historical design and implementation-plan records clearly marked as historical.
