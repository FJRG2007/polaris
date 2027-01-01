import { describe, expect, it } from "vitest";
import * as projects from "@/lib/polar/issues/projects";

describe("a project board", () => {
    it("leaves out a card whose issue cannot be read and links only over https", () => {
        expect(projects.cardFrom({ id: "a", content: {} })).toBeNull();
        expect(
            projects.cardFrom({
                id: "a",
                content: {
                    title: "Fix",
                    number: 3,
                    url: "javascript:alert(1)",
                    repository: { nameWithOwner: "me/web" }
                }
            })
        ).toEqual({ id: "a", title: "Fix", ref: "me/web#3", url: "", column: "" });
    });

    it("takes a move only with plain ids and nothing extra", () => {
        const move = { project: "PVT_1", login: "me", item: "PVTI_1", field: "F_1", column: "ab" };
        expect(projects.projectMoveSchema.safeParse(move).success).toBe(true);
        expect(projects.projectMoveSchema.safeParse({ ...move, item: "a b" }).success).toBe(false);
        expect(projects.projectMoveSchema.safeParse({ ...move, more: 1 }).success).toBe(false);
    });
});
