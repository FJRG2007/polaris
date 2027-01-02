import { describe, expect, it } from "vitest";
import * as extra from "@/lib/agents/extra-repos";

describe("a session's other repositories", () => {
    it("gives each a folder that is not the checkout's", () => {
        expect(extra.extraReposFor("me/web", ["me/api", "them/web", "me/web", "me/API"])).toEqual([
            { repo: "me/api", dir: "api" },
            { repo: "them/web", dir: "them-web" }
        ]);
        expect(extra.extraReposFor("me/web", ["me/repo", "x/y;rm", "a/b/c", "a/.."])).toEqual([
            { repo: "me/repo", dir: "me-repo" }
        ]);
    });

    it("reads back only what is a plain name", () => {
        expect(
            extra.storedExtraRepos([
                { repo: "me/api", dir: "api" },
                { repo: "me/api", dir: "../etc" },
                { repo: "me", dir: "api" },
                null
            ])
        ).toEqual([{ repo: "me/api", dir: "api" }]);
    });

    it("maps a marked path only into a folder the session has", () => {
        const repos = [{ repo: "me/api", dir: "api" }];
        expect(extra.splitExtraPath("@@api/src/a.ts", repos)).toEqual({
            dir: "api",
            path: "src/a.ts"
        });
        expect(extra.splitExtraPath("@@other/a", repos)).toBeNull();
        expect(extra.splitExtraPath("api/a", repos)).toBeNull();
        expect(extra.siblingDir("/session/repo", "api")).toBe("/session/api");
        expect(extra.shownPath("@@api/a")).toBe("api/a");
    });

    it("answers git only for the repositories the session was started with", () => {
        const repos = [{ repo: "me/api", dir: "api" }];
        expect(extra.askedRepository("me/web.git", "me/web", repos)).toEqual({ kind: "primary" });
        expect(extra.askedRepository("ME/API.git/", "me/web", repos)).toEqual({
            kind: "extra",
            repo: "me/api"
        });
        expect(extra.askedRepository("me/secrets.git", "me/web", repos)).toEqual({ kind: "other" });
        // A session with one repository is answered as it always was.
        expect(extra.askedRepository("me/secrets", "me/web", [])).toEqual({ kind: "primary" });
        expect(extra.askedRepository("", "me/web", repos)).toEqual({ kind: "primary" });
    });

    it("never leaves a field of a clone line empty", () => {
        expect(
            extra.extraCloneLines([
                { repo: "me/api", dir: "api", header: null },
                { repo: "me/ui", dir: "ui", header: "Authorization: Basic x", base: "polaris/a" }
            ])
        ).toBe("api\tme/api\t-\t-\nui\tme/ui\tAuthorization: Basic x\tpolaris/a\n");
    });
});
