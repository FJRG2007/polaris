import { describe, expect, it } from "vitest";
import * as history from "@/lib/polar/browser-history";

describe("browser history", () => {
    it("keeps web addresses once, newest first", () => {
        let list = history.visited([], "https://a.test/", "A");
        list = history.visited(list, "javascript:alert(1)", "");
        list = history.visited(list, "https://b.test/", "B");
        list = history.visited(list, "https://a.test/", "A");
        expect(list.map((one) => one.url)).toEqual(["https://a.test/", "https://b.test/"]);
        expect(history.parseVisits(JSON.stringify(list))).toEqual(list);
        expect(history.parseVisits("nonsense")).toEqual([]);
    });
});
