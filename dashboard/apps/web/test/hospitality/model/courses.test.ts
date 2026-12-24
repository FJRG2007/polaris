/**
 * Course hold ("marchar"): drinks always go, a held send fires only the course
 * the table is on, and "Fire next" names the lowest course still waiting.
 */

import { describe, expect, it } from "vitest";
import { byCourse, courseKey, currentCourse, firesNow, nextCourse } from "@polaris-app/hospitality/src/model/courses";

const l = (course: number, status = "pending") => ({ course, status });

describe("hospitality courses", () => {
    it("has no current course with only drinks or nothing", () => {
        expect(currentCourse([])).toBeNull();
        expect(currentCourse([l(0), l(0, "sent")])).toBeNull();
    });

    it("is the first course taken when nothing numbered is fired", () => {
        expect(currentCourse([l(3), l(2), l(0, "sent")])).toBe(2);
    });

    it("is the highest course fired once one is, voids not counted", () => {
        expect(currentCourse([l(1, "sent"), l(2, "ready"), l(3)])).toBe(2);
        expect(currentCourse([l(1, "sent"), l(3, "void"), l(2)])).toBe(1);
    });

    it("fires everything pending without hold, and never a sent line", () => {
        const all = [l(0), l(1), l(3), l(2, "sent")];
        expect(all.map((x) => firesNow(x, all, false))).toEqual([true, true, true, false]);
    });

    it("holds later courses: drinks and the current course go, the rest wait", () => {
        const all = [l(0), l(1), l(2), l(3)];
        expect(all.map((x) => firesNow(x, all, true))).toEqual([true, true, false, false]);
        expect(nextCourse(all)).toBe(2);
    });

    it("a line added to a course already fired goes with the next send", () => {
        const all = [l(1, "sent"), l(2, "sent"), l(1), l(2), l(3)];
        expect(all.map((x) => firesNow(x, all, true))).toEqual([false, false, true, true, false]);
        expect(nextCourse(all)).toBe(3);
    });

    it("has nothing next when no course is held", () => {
        expect(nextCourse([l(0), l(1, "sent")])).toBeNull();
        expect(nextCourse([l(1, "sent"), l(1)])).toBeNull();
    });

    it("fire next then hold again walks the courses in order", () => {
        let lines = [l(1), l(2), l(3)];
        const fired: number[] = [];
        for (let round = 0; round < 3; round++) {
            const go = round === 0 ? lines.filter((x) => firesNow(x, lines, true)) : lines.filter((x) => x.status === "pending" && x.course === nextCourse(lines));
            fired.push(...go.map((x) => x.course));
            lines = lines.map((x) => (go.includes(x) ? { ...x, status: "sent" } : x));
        }
        expect(fired).toEqual([1, 2, 3]);
        expect(nextCourse(lines)).toBeNull();
    });

    it("groups a ticket by course, earliest first, keeping the send order inside each", () => {
        const lines = [{ id: "a", course: 2 }, { id: "b", course: 0 }, { id: "c", course: 2 }, { id: "d", course: 1 }];
        expect(byCourse(lines).map((g) => [g.course, g.lines.map((x) => x.id)])).toEqual([[0, ["b"]], [1, ["d"]], [2, ["a", "c"]]]);
        expect(byCourse([])).toEqual([]);
    });

    it("names any course past dessert as dessert", () => {
        expect([0, 1, 2, 3, 7, -1].map(courseKey)).toEqual(["0", "1", "2", "3", "3", "0"]);
    });

    describe("send later", () => {
        const h = (course: number, status = "pending") => ({ course, status, held: true });

        it("keeps a held line back on every send of the round, with or without hold", () => {
            const all = [l(0), h(0), l(1), h(1)];
            expect(all.map((x) => firesNow(x, all, true))).toEqual([true, false, true, false]);
            expect(all.map((x) => firesNow(x, all, false))).toEqual([true, false, true, false]);
        });

        it("leaves held lines out of the course the table is on", () => {
            // Only the held starter and an unheld main: the main is what fires now.
            const all = [h(1), l(2)];
            expect(currentCourse(all)).toBe(2);
            expect(all.map((x) => firesNow(x, all, true))).toEqual([false, true]);
        });

        it("names a held line's course for Fire next, drinks included", () => {
            expect(nextCourse([l(1, "sent"), h(1)])).toBe(1);
            expect(nextCourse([l(0, "sent"), h(0)])).toBe(0);
            expect(nextCourse([l(1), h(3), l(2)])).toBe(2);
        });

        it("treats lines from before it as never held", () => {
            const all = [l(0), l(1)];
            expect(all.every((x) => firesNow(x, all, true))).toBe(true);
        });
    });
});
