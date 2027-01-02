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
    it("make a board by state, in the order work goes, last touched first", () => {
        const at = (key: string, status: string, statusType: "open" | "active" | "done", day: number) => ({
            id: key,
            key,
            title: `Work ${key}`,
            description: "",
            url: "",
            status,
            statusType,
            assignee: "",
            updatedAt: `2027-01-0${day}T00:00:00.000Z`
        });
        const source = { url: "tracker:x", host: "linear", name: "x", login: "x" } as const;
        const issues = [at("A-1", "Done", "done", 1), at("A-2", "Todo", "open", 2), at("A-3", "Doing", "active", 3)];
        const board = shapes.boardOf(source, issues, "");
        expect(board.columns).toEqual(["Todo", "Doing", "Done"]);
        expect(board.cards.map((card) => card.ref)).toEqual(["A-3", "A-2", "A-1"]);
        expect(shapes.boardOf(source, issues, "a-2").columns).toEqual(["Todo"]);
    });

    it("are named by their key and requested by a stable number", () => {
        const issue = shapes.issueFromTracker({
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
        expect(issue.number).toBe(shapes.refNumber("ENG-12"));
        expect(shapes.refNumber("ENG-12")).not.toBe(shapes.refNumber("ENG-13"));
        expect(shapes.refNumber("ENG-12")).toBeGreaterThan(0);
    });
});
