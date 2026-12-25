import { describe, expect, it } from "vitest";
import { within } from "@/lib/router/equipment/deadline";

describe("within", () => {
    it("gives the fallback for work that never ends", async () => {
        await expect(within(new Promise<string>(() => undefined), 5, "late")).resolves.toBe("late");
    });

    it("passes on an answer or a failure that arrives in time", async () => {
        await expect(within(Promise.resolve("ok"), 1_000, "late")).resolves.toBe("ok");
        await expect(within(Promise.reject(new Error("no")), 1_000, "late")).rejects.toThrow("no");
    });
});
