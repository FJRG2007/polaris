/** A person's own instructions for each recurring job. */

import { describe, expect, it } from "vitest";
import * as jobs from "@/lib/polar/job-notes-shared";

describe("instructions for a job", () => {
    it("reads what was stored, and none from what does not read", () => {
        expect(jobs.readJobNotes({ checks: " Run the tests. " })).toEqual({
            commit: "",
            pull: "",
            checks: "Run the tests.",
            review: "",
            conflicts: ""
        });
        for (const bad of [null, undefined, "x", { deploy: "now" }, { commit: 3 }])
            expect(Object.values(jobs.readJobNotes(bad)).join("")).toBe("");
    });

    it("goes under the job's own text, and never makes a job out of nothing", () => {
        expect(jobs.withNote("Fix the check.", "Run the tests.")).toBe("Fix the check.\n\nRun the tests.");
        expect(jobs.withNote("Fix the check.", "")).toBe("Fix the check.");
        expect(jobs.withNote("", "Run the tests.")).toBe("");
    });

    it("refuses one too long to send", () => {
        const long = "a".repeat(jobs.JOB_NOTE_MAX + 1);
        expect(jobs.jobNotesSchema.safeParse({ commit: long }).success).toBe(false);
    });
});
