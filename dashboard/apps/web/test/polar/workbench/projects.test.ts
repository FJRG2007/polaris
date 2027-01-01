/**
 * The sidebar's tree: sessions and chats under the project both belong to, and
 * nothing that needs a person filtered away.
 */

import { describe, expect, it } from "vitest";
import type { PolarCodeRow } from "@/lib/polar/code";
import * as tree from "@/lib/polar/workbench/projects";
import { polarCodeEditSchema } from "@/lib/polar/code-history";
import { projectRepoSchema, type PolarProjectRow } from "@/lib/polar/shared";

const row = (
    id: string,
    repo: string,
    state: string,
    at: number,
    extra: Partial<PolarCodeRow> = {}
) =>
    ({
        id,
        title: `Task ${id}`,
        repo,
        branch: "",
        state,
        stateLabel: state,
        live: !["stopped", "failed"].includes(state),
        createdAt: `2026-12-31T10:0${at}:00.000Z`,
        cli: "claude",
        ...extra
    }) as PolarCodeRow;
const project = (id: string, name: string, repo = "", shared = false): PolarProjectRow => ({
    id,
    name,
    instructions: "",
    repo,
    ...(shared ? { shared } : {})
});
const view = (extra: Partial<tree.TreeView> = {}): tree.TreeView => ({
    ...tree.FIRST_VIEW,
    ...extra
});
const shape = (groups: tree.TreeGroup[]) =>
    groups.map((group) => [
        group.label || group.status || group.kind,
        group.rows.map((each) => each.id)
    ]);

const ROWS = [
    row("a", "acme/web", "idle", 1),
    row("b", "acme/web", "waiting", 2),
    row("c", "acme/api", "working", 5),
    row("d", "", "stopped", 0),
    row("e", "acme/api", "stopped", 3, { cli: "codex" })
];

describe("by project", () => {
    it("lists a project's sessions under it, and folders of chats after", () => {
        const groups = tree.treeGroups(
            ROWS,
            [project("p1", "Marketing"), project("p2", "Shop", "acme/web")],
            view()
        );
        expect(shape(groups)).toEqual([
            ["api", ["c", "e"]],
            ["Shop", ["b", "a"]],
            ["project", ["d"]],
            ["Marketing", []]
        ]);
        expect(groups[1]!.project?.id).toBe("p2");
        // Making a project of a repository keeps it folded or hidden as it was.
        expect(groups[1]!.key).toBe("acme/web");
    });

    it("lists a project about a repository nobody has worked on yet", () => {
        expect(shape(tree.treeGroups([], [project("p", "Docs", "acme/docs")], view()))).toEqual([
            ["Docs", []]
        ]);
    });

    it("keeps a second project about one repository, and a shared one, by themselves", () => {
        const groups = tree.treeGroups(
            ROWS.slice(0, 1),
            [
                project("s", "Theirs", "acme/web", true),
                project("p", "Mine", "acme/web"),
                project("q", "Also", "acme/web")
            ],
            view()
        );
        expect(shape(groups)).toEqual([
            ["Mine", ["a"]],
            ["Theirs", []],
            ["Also", []]
        ]);
        expect(new Set(groups.map((group) => group.key)).size).toBe(3);
    });

    it("says whose a repository is when two share its name", () => {
        const rows = [row("a", "acme/web", "idle", 1), row("b", "other/web", "idle", 2)];
        expect(tree.treeGroups(rows, [], view()).map((group) => group.label)).toEqual([
            "other/web",
            "acme/web"
        ]);
    });

    it("leaves pinned sessions to their own section, the newest pin first", () => {
        const rows = [
            row("a", "acme/web", "idle", 1, { pinnedAt: "2026-12-30T00:00:00.000Z" }),
            row("b", "acme/web", "idle", 2, { pinnedAt: "2026-12-31T00:00:00.000Z" })
        ];
        expect(tree.pinnedRows(rows).map((each) => each.id)).toEqual(["b", "a"]);
        expect(tree.treeGroups(rows, [], view())).toEqual([]);
    });
});

describe("the other views", () => {
    it("groups by what each waits for", () => {
        expect(
            shape(
                tree.treeGroups(
                    ROWS,
                    [project("p", "X")],
                    view({ group: "status" }),
                    new Set(["a"])
                )
            )
        ).toEqual([
            ["needs", ["b"]],
            ["working", ["c"]],
            ["unread", ["a"]],
            ["ended", ["e", "d"]],
            // Its chats are still reached from it.
            ["X", []]
        ]);
    });

    it("puts what needs a person first in one list", () => {
        const groups = tree.treeGroups(
            ROWS,
            [],
            view({ group: "none", sort: "attention" }),
            new Set(["d"])
        );
        expect(shape(groups)).toEqual([["all", ["b", "d", "c", "e", "a"]]]);
    });

    it("hides what ended, but never a failure or an unseen answer", () => {
        const rows = [...ROWS, row("f", "acme/api", "failed", 0)];
        const shown = tree.shownRows(rows, view({ hideEnded: true }), new Set(["d"]));
        expect(shown.map((each) => each.id)).toEqual(["a", "b", "c", "d", "f"]);
        expect(
            tree.shownRows(rows, view({ agent: "codex" }), new Set()).map((each) => each.id)
        ).toEqual(["e"]);
    });

    it("reads back only a view it knows", () => {
        const kept = view({
            group: "status",
            sort: "name",
            hideEnded: true,
            agent: "codex",
            hidden: ["acme/web"]
        });
        expect(tree.readView(JSON.stringify(kept))).toEqual(kept);
        for (const broken of [
            null,
            "",
            "{",
            "[]",
            "null",
            '{"group":"x","sort":1,"hidden":[1],"agent":{}}'
        ])
            expect(tree.readView(broken)).toEqual(tree.FIRST_VIEW);
    });
});

describe("what the list sends", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    it("takes several sessions at once, up to its limit", () => {
        const ok = (body: unknown) => polarCodeEditSchema.safeParse(body).success;
        expect(ok({ action: "pin", sessionIds: [id] })).toBe(true);
        expect(ok({ action: "archive", sessionIds: Array.from({ length: 100 }, () => id) })).toBe(
            true
        );
        expect(ok({ action: "archive", sessionIds: Array.from({ length: 101 }, () => id) })).toBe(
            false
        );
        expect(ok({ action: "archive", sessionIds: [] })).toBe(false);
        expect(ok({ action: "delete", sessionIds: [id] })).toBe(false);
    });

    it("takes a repository's name and nothing else", () => {
        for (const name of ["", "acme/web", "group/sub/web", "a-b.c/d_e"])
            expect(projectRepoSchema.safeParse(name).success).toBe(true);
        for (const name of [
            "web",
            "/web",
            "acme/",
            "acme/we b",
            "https://example.com/a",
            "../../x/"
        ])
            expect(projectRepoSchema.safeParse(name).success).toBe(false);
    });
});

describe("a task let go between two others", () => {
    it("lands before or after the one it was over, within its own list", () => {
        const shown = ["a", "b", "c"];
        expect(tree.placedInOrder(["z"], shown, "c", "a", false)).toEqual(["c", "a", "b", "z"]);
        expect(tree.placedInOrder([], shown, "a", "b", true)).toEqual(["b", "a", "c"]);
        expect(tree.placedInOrder([], shown, "a", "b", false)).toBeNull();
        expect(tree.placedInOrder([], shown, "x", "b", false)).toBeNull();
    });
});
