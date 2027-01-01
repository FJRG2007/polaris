import { describe, expect, it } from "vitest";
import type { HttpLogEntry } from "../src/http-logs.js";
import { summarizeRoutes } from "../src/http-routes.js";

const AT = Date.parse("2026-09-10T12:00:00Z");
function entry(path: string, part: Partial<HttpLogEntry> = {}): HttpLogEntry {
    return {
        time: new Date(AT).toISOString(),
        ip: "203.0.113.1",
        method: "GET",
        path,
        status: 200,
        host: null,
        router: null,
        bytes: null,
        referer: null,
        userAgent: null,
        durationMs: 10,
        ...part
    };
}
const read = (entries: HttpLogEntry[]) => summarizeRoutes(entries, AT - 1000, AT + 1000);
const routes = (paths: string[]) => read(paths.map((path) => entry(path))).map((one) => one.route);

describe("summarizeRoutes", () => {
    it("folds what looks like an identifier, and leaves what somebody named", () => {
        expect(
            routes([
                "/orders/1841?full=1",
                "/orders/1842/",
                "/orders/0190b0c2-7b7e-7c3a-9a52-2f4b8a1f0c11",
                "/orders/01J8ZQ5V7N3M4K6P8R9S0T1V2W"
            ])
        ).toEqual(["/orders/:id"]);
        expect(routes(["/orders/new", "/orders/archive", "/"]).sort()).toEqual([
            "/",
            "/orders/archive",
            "/orders/new"
        ]);
        // Long, and made of words.
        expect(routes(["/how-to-choose-a-good-bicycle"])).toEqual(["/how-to-choose-a-good-bicycle"]);
        expect(routes(["/api/v1/users", "/api/v2/users"])).toHaveLength(2);
    });

    it("folds a place that holds too many different values, and what comes under it", () => {
        const people = Array.from({ length: 40 }, (_, index) => `/u/name${"x".repeat(index)}/posts`);
        const [first, ...rest] = read(people.map((path) => entry(path)));
        expect(first).toMatchObject({ route: "/u/:id/posts", requests: 40 });
        expect(rest).toEqual([]);
    });

    it("counts who asked, what went wrong and how long it took", () => {
        const entries = Array.from({ length: 100 }, (_, index) =>
            entry("/pay", {
                method: "POST",
                ip: `203.0.113.${index % 4}`,
                durationMs: index + 1,
                status: index < 3 ? 502 : index < 10 ? 404 : 200
            })
        );
        expect(read([...entries, entry("/pay")])).toEqual([
            {
                method: "POST",
                route: "/pay",
                requests: 100,
                callers: 4,
                failed: 3,
                refused: 7,
                p50: 50,
                p95: 95,
                p99: 99
            },
            expect.objectContaining({ method: "GET", requests: 1, p50: 10, p99: 10 })
        ]);
    });

    it("leaves out what is outside the window, and says nothing of times it does not have", () => {
        const late = entry("/a", { time: new Date(AT + 5000).toISOString() });
        const undated = entry("/a", { time: null });
        expect(read([late, undated])).toEqual([]);
        expect(read([entry("/a", { durationMs: null })])[0]).toMatchObject({ p95: null });
    });
});
