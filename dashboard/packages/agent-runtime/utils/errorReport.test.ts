import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deleteProgressCommentApi = vi.fn(async () => {});
const updateProgressComment = vi.fn(async () => {});
const createComment = vi.fn(async () => ({ data: { id: 7 } }));

vi.mock("./progressComment.ts", () => ({ deleteProgressCommentApi, updateProgressComment }));
vi.mock("./github.ts", () => ({
  createOctokit: () => ({ rest: { issues: { createComment } } }),
  parseRepoContext: () => ({ owner: "acme", name: "app" }),
}));
vi.mock("./token.ts", () => ({
  getGitHubInstallationToken: () => "fixture-token",
  getMcpTokenRefresh: () => undefined,
}));
vi.mock("./buildPolarisFooter.ts", () => ({ buildPolarisFooter: () => "" }));
vi.mock("./apiUrl.ts", () => ({ getApiUrl: () => "https://polaris.example" }));
vi.mock("../toolState.ts", () => ({ primaryRepoState: () => ({ issueNumber: 12 }) }));

const { reportErrorToComment } = await import("./errorReport.ts");

type State = Parameters<typeof reportErrorToComment>[0]["toolState"];
const stateWith = (progressComment: unknown) =>
  ({ progressComment, model: undefined, modelFallback: undefined }) as unknown as State;

describe("reportErrorToComment", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it("posts the failure where the server keeps no status comment", async () => {
    vi.stubEnv("POLARIS_STATUS_COMMENT", "");
    await reportErrorToComment({ toolState: stateWith(undefined), error: "**Run failed.**", createIfMissing: true });
    expect(createComment).toHaveBeenCalledOnce();
  });

  it("posts nothing of its own on a server run with no progress comment", async () => {
    vi.stubEnv("POLARIS_STATUS_COMMENT", "1");
    await reportErrorToComment({ toolState: stateWith(undefined), error: "**Run failed.**", createIfMissing: true });
    expect(createComment).not.toHaveBeenCalled();
    expect(updateProgressComment).not.toHaveBeenCalled();
  });

  it("removes the run's progress comment on a server run instead of writing the failure in it", async () => {
    vi.stubEnv("POLARIS_STATUS_COMMENT", "1");
    const toolState = stateWith({ id: 5, type: "issue" });
    await reportErrorToComment({ toolState, error: "**Run failed.**" });
    expect(deleteProgressCommentApi).toHaveBeenCalledOnce();
    expect(updateProgressComment).not.toHaveBeenCalled();
    expect(toolState.progressComment).toBeNull();
  });
});
