import { describe, expect, it } from "vitest";
import { argumentsProblem, launchOptionsSchema } from "@/lib/agents/launch-options";

const saved = { cli: "claude-code", args: "", variables: [] };

describe("a person's own launch options", () => {
    it("takes plain arguments", () => {
        expect(argumentsProblem("--verbose --add-dir=../shared -d")).toBeNull();
    });

    it("refuses anything a shell would read into", () => {
        for (const text of ["$(id)", "a;b", "a|b", "`x`", "'q'", "a>b", "*"])
            expect(argumentsProblem(text)?.kind).toBe("shape");
    });

    it("refuses what Polaris decides, however it is written", () => {
        for (const text of ["--dangerously-skip-permissions", "--permission-mode=auto", "-ahttps", "--yolo"])
            expect(argumentsProblem(text)?.kind).toBe("owned");
    });

    it("refuses a variable Polaris sets, and one named twice", () => {
        const one = { name: "POLARIS_HOME", value: "x", secret: false };
        expect(launchOptionsSchema.safeParse({ ...saved, variables: [one] }).success).toBe(false);
        const two = { name: "A", value: "x", secret: false };
        expect(launchOptionsSchema.safeParse({ ...saved, variables: [two, two] }).success).toBe(false);
        expect(launchOptionsSchema.safeParse({ ...saved, variables: [two] }).success).toBe(true);
    });
});
