import { expect, it } from "vitest";
import { commitEnv } from "@/lib/deploy/commit-env";

it("names the commit and the branch, and nothing it does not know", () => {
    expect(commitEnv({ commitSha: "abc123", branch: "main" })).toEqual({
        POLARIS_GIT_COMMIT_SHA: "abc123",
        POLARIS_GIT_BRANCH: "main"
    });
    expect(commitEnv({ commitSha: null, branch: null })).toEqual({});
});
