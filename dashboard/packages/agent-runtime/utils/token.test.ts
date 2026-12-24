import { resolveTokens } from "./token.ts";
import { afterEach, describe, expect, it, vi } from "vitest";

const xrepo = { mode: "explicit" as const, read: ["site", "shared"], write: ["site"] };

describe("resolveTokens with an external GH_TOKEN", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads linked repositories with their own token when there is one", async () => {
    vi.stubEnv("GH_TOKEN", "fixture-run");
    vi.stubEnv("POLARIS_LINKED_READ_TOKEN", "fixture-linked");
    await using tokens = await resolveTokens({ push: "enabled", xrepo, oidc: null });
    expect(tokens.readToken).toBe("fixture-linked");
    expect(tokens.gitToken).toBe("fixture-run");
    expect(tokens.mcpToken).toBe("fixture-run");
  });

  it("reuses GH_TOKEN for reads without one", async () => {
    vi.stubEnv("GH_TOKEN", "fixture-run");
    vi.stubEnv("POLARIS_LINKED_READ_TOKEN", "");
    await using tokens = await resolveTokens({ push: "enabled", xrepo, oidc: null });
    expect(tokens.readToken).toBe("fixture-run");
  });
});
