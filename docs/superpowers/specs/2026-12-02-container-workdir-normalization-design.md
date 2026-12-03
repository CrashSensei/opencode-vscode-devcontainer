# Container Workdir Normalization Design

## Intent

Prevent routed shell commands from failing when an AI reuses the container path returned by `pwd` as the shell tool's `workdir`. Shell routing should remain safe and predictable when host and container workspace paths differ.

## Goals

- Accept either the host project path or the resolved container workspace path as a routed shell `workdir`.
- Translate the container workspace root and its descendants back into the corresponding host project path before host canonicalization.
- Tell the AI explicitly to prefer the host project path for tool `workdir` values.
- Preserve fail-closed routing and existing shell quoting.

## Non-goals

- Supporting arbitrary paths elsewhere in the container.
- Routing file tools into the container.
- Changing container discovery, lifecycle, or persisted state.

## Constraints and Safety

- Container-path recognition is limited to the exact resolved container workspace root and lexical descendants of that root.
- Prefix-like siblings such as `/workspaces/project-other` remain outside the mapping and are rejected.
- The translated host path is still canonicalized, preserving existing symlink resolution and project-boundary checks. As today, a nonexistent path remains a normalized absolute path rather than failing solely because it does not exist.
- Host paths continue through the current mapping behavior unchanged.

## Approaches

1. **Guidance only:** explain that shell tool `workdir` must use the host path. This reduces mistakes but does not make routing robust when an AI reuses container `pwd` output.
2. **Normalization only:** translate recognized container paths automatically. This handles mistakes but leaves the tool contract unclear to the AI.
3. **Normalization plus guidance (selected):** accept both mapped path forms while explicitly directing the AI to use the host path. This provides robust behavior and prevents avoidable ambiguity.

## Design

`Router.wrap` will resolve the active container before canonicalizing the incoming working directory. A path-mapping helper will determine whether the supplied path is the container workspace root or one of its descendants. If so, it will replace the container root with the canonical host project root while preserving the relative suffix. The resulting host path will pass through the existing canonicalization and host-to-container mapping logic.

The controller's enabled/status output will state that shell tool `workdir` values should use the host project path and that the plugin maps them to the displayed container workspace. The README will document the same contract.

Tests will cover container workspace root normalization, nested normalization, prefix-sibling rejection, unchanged host-path routing, and the new controller guidance. Committed `dist` output will be regenerated through the existing build process.
