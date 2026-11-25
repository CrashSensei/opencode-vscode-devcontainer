import { homedir } from "node:os";

import { Plugin } from "@opencode/plugin";

import { Controller } from "./controller.js";
import { Router } from "./router.js";
import { defaultStateFile, StateStore } from "./state.js";

interface RouterLike {
  wrap(
    project: string,
    cwd: string,
    command: string,
  ): Promise<string | undefined>;
}

interface ControllerLike {
  execute(input?: string): Promise<string>;
}

export interface V2RegistrationContext {
  shell: Pick<Plugin.Context["shell"], "hook">;
  command: Pick<Plugin.Context["command"], "transform">;
  session: Pick<Plugin.Context["session"], "synthetic">;
}

export async function routeV2Shell(
  router: RouterLike,
  project: string,
  event: {
    command: string;
    cwd: string;
  },
): Promise<void> {
  const wrapped = await router.wrap(project, event.cwd, event.command);
  if (wrapped !== undefined) {
    event.command = wrapped;
  }
}

export async function registerV2(
  context: V2RegistrationContext,
  router: RouterLike,
  controller: ControllerLike,
  project: string,
): Promise<() => Promise<void>> {
  const shellRegistration = await context.shell.hook(
    "create.before",
    (event) => routeV2Shell(router, project, event),
  );
  const commandRegistration = await context.command.transform((editor) => {
    editor.add({
      name: "vs-devcontainer",
      description: "Manage routing to the active VS Code devcontainer",
      execute: async ({ sessionID, prompt }) => {
        const result = await controller.execute(prompt.text);
        await context.session.synthetic({ sessionID, text: result });
      },
    });
  });

  return async () => {
    await commandRegistration.dispose();
    await shellRegistration.dispose();
  };
}

export const setupV2: Parameters<typeof Plugin.define>[0]["setup"] = async (
  context,
) => {
  const project = context.location.directory;
  const state = new StateStore(
    defaultStateFile(
      process.platform,
      homedir(),
      process.env.XDG_STATE_HOME,
    ),
  );
  const router = new Router({ state });
  const controller = new Controller(project, { state, router });

  return registerV2(context, router, controller, project);
};
