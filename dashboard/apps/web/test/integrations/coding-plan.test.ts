import { expect, it } from "vitest";
import { soldForCoding } from "@/lib/integrations/coding-plan";

it("knows a plan sold for coding tools, in every region, and nothing else", () => {
    for (const slug of ["zai-coding-plan", "alibaba-coding-plan-cn", "zhipuai-coding-plan"])
        expect(soldForCoding(slug)).toBe(true);
    for (const slug of ["zai", "alibaba", "minimax-token-plan", "coding-planner", null, undefined])
        expect(soldForCoding(slug)).toBe(false);
});
