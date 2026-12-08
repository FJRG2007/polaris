import { describe, expect, it } from "vitest";
import { gradeSpeed } from "@/lib/marketplace/speed";

describe("gradeSpeed", () => {
    it("grades at the documented boundaries", () => {
        expect(gradeSpeed(80)).toBe("fast");
        expect(gradeSpeed(79)).toBe("ok");
        expect(gradeSpeed(35)).toBe("ok");
        expect(gradeSpeed(34)).toBe("slow");
    });

    it("never grades a missing or invalid figure", () => {
        expect(gradeSpeed(0)).toBe("unmeasured");
        expect(gradeSpeed(-5)).toBe("unmeasured");
        expect(gradeSpeed(null)).toBe("unmeasured");
        expect(gradeSpeed(undefined)).toBe("unmeasured");
        expect(gradeSpeed(Number.NaN)).toBe("unmeasured");
    });
});
