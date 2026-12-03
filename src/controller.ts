import { assertSuccess, runProcess, type Run } from "./process.js";
import type { RouterResolution } from "./router.js";
import { canonicalPath } from "./state.js";

export type Operation = "on" | "off" | "status";

interface ControllerDependencies {
  state: {
    isEnabled(project: string): Promise<boolean>;
    setEnabled(project: string, enabled: boolean): Promise<void>;
  };
  router: {
    resolve(project: string): Promise<RouterResolution>;
  };
  run?: Run;
}

export function parseOperation(value: string | undefined): Operation {
  const operation = value?.trim().toLowerCase() || "status";
  if (operation === "on" || operation === "off" || operation === "status") {
    return operation;
  }
  throw new Error("Usage: /vs-devcontainer on|off|status");
}

export class Controller {
  private readonly project: string;
  private readonly dependencies: ControllerDependencies;
  private readonly run: Run;

  constructor(project: string, dependencies: ControllerDependencies) {
    this.project = project;
    this.dependencies = dependencies;
    this.run = dependencies.run ?? runProcess;
  }

  async execute(input?: string): Promise<string> {
    const operation = parseOperation(input);
    const project = await canonicalPath(this.project);

    if (operation === "off") {
      await this.dependencies.state.setEnabled(project, false);
      return `Devcontainer routing disabled for ${project}.`;
    }

    if (operation === "status") {
      if (!(await this.dependencies.state.isEnabled(project))) {
        return `Devcontainer routing is disabled for ${project}.`;
      }
      try {
        return this.describe(project, await this.dependencies.router.resolve(project));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return `Devcontainer routing is enabled but unavailable for ${project}: ${detail}`;
      }
    }

    await this.validate(
      "docker",
      ["version"],
      "Cannot communicate with Docker",
    );
    await this.validate(
      "devcontainer",
      ["--version"],
      "Compatible Dev Containers CLI 0.91.0 or newer is required",
    );
    const resolution = await this.dependencies.router.resolve(project);
    await this.dependencies.state.setEnabled(project, true);
    return this.describe(project, resolution);
  }

  private async validate(
    command: string,
    args: readonly string[],
    description: string,
  ): Promise<void> {
    let result;
    try {
      result = await this.run(command, args);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`${description}: ${detail}`, { cause });
    }
    assertSuccess(result, description);
  }

  private describe(project: string, resolution: RouterResolution): string {
    return [
      `Devcontainer routing enabled for ${project}.`,
      `Container: ${resolution.selection.name} (${resolution.selection.id})`,
      `Container workspace: ${resolution.containerRoot}`,
      `Shell tool workdir: use the host path ${project} (or a descendant), not the container workspace path; the plugin maps it automatically.`,
    ].join("\n");
  }
}
