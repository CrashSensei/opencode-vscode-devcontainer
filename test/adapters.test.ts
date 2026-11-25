import { describe, expect, it } from "vitest";

import plugin from "../src/index.js";

describe("plugin adapters", () => {
  it("exposes the shared plugin contract", () => {
    expect(plugin.id).toBe("active-devcontainer");
    expect(plugin.setup).toBeTypeOf("function");
    expect(plugin.server).toBeTypeOf("function");
  });
});
