import { join } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const closes: (() => Promise<void>)[] = [];
vi.mock("next/server", () => ({ after: (work: () => Promise<void>) => void closes.push(work) }));

const { afterResponse } = await import("@/lib/after-response");

beforeEach(() => {
    vi.useFakeTimers();
    closes.length = 0;
});
afterEach(() => vi.useRealTimers());

describe("work after a response", () => {
    it("runs when the response closes, once", async () => {
        const work = vi.fn();
        afterResponse(work);
        expect(work).not.toHaveBeenCalled();
        await closes[0]!();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(work).toHaveBeenCalledTimes(1);
    });

    it("runs for a page that was closed before it was asked for", async () => {
        const work = vi.fn();
        afterResponse(work);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(work).toHaveBeenCalledTimes(1);
        await closes[0]!();
        expect(work).toHaveBeenCalledTimes(1);
    });

    it("is the only way the dashboard schedules it", () => {
        const root = join(process.cwd(), "src");
        const users = readdirSync(root, { recursive: true, encoding: "utf8" })
            .filter((file) => /\.tsx?$/.test(file))
            .filter((file) =>
                /import \{[^}]*\bafter\b[^}]*\} from "next\/server"/.test(readFileSync(join(root, file), "utf8"))
            )
            .map((file) => file.replaceAll("\\", "/"));
        expect(users).toEqual(["lib/after-response.ts"]);
    });
});
