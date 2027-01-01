import { issueFromTracker, refNumber } from "@/lib/polar/issues/shapes";
import { describe, expect, it } from "vitest";
import * as shapes from "@/lib/polar/issues/shapes";

describe("an issue from any code host", () => {
    it("reads GitHub and GitLab into one shape, linking only over https", () => {
        const github = shapes.rawIssueSchema.parse({
            number: 4,
            title: "Broken",
            state: "open",
            user: { login: "ada" },
            labels: [{ name: "bug" }],
            html_url: "javascript:alert(1)"
        });
        expect(shapes.issueFrom(github)).toMatchObject({
            number: 4,
            open: true,
            author: "ada",
            labels: ["bug"],
            url: ""
        });
        const gitlab = shapes.rawIssueSchema.parse({
            iid: 9,
            title: "Broken",
            state: "opened",
            author: { username: "lin" },
            labels: ["ui"],
            web_url: "https://gitlab.com/a/b/-/issues/9"
        });
        expect(shapes.issueFrom(gitlab)).toMatchObject({ number: 9, open: true, author: "lin" });
    });

    it("keeps a search inside its repository, and refuses an unknown change", () => {
        expect(shapes.searchWords("crash repo:other/x OR org:y")).toBe("crash");
        expect(
            shapes.issueChangeSchema.safeParse({ op: "delete", source: "https://x.y/a/b" }).success
        ).toBe(false);
    });
});

describe("a tracker's issues", () => {
    it("are named by their key and requested by a stable number", () => {
        const issue = issueFromTracker({
            id: "1",
            key: "ENG-12",
            title: "Fix it",
            description: "",
            url: "http://insecure",
            status: "Done",
            statusType: "done",
            assignee: "",
            updatedAt: ""
        });
        expect(issue).toMatchObject({ ref: "ENG-12", open: false, url: "", labels: ["Done"] });
        expect(issue.number).toBe(refNumber("ENG-12"));
        expect(refNumber("ENG-12")).not.toBe(refNumber("ENG-13"));
        expect(refNumber("ENG-12")).toBeGreaterThan(0);
    });
});
