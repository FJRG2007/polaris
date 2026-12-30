/** A monitor's required response header. */

import { describe, expect, it } from "vitest";
import { headerMatches } from "@/lib/monitors/checks";

describe("required header", () => {
    const headers = { "content-type": "application/json; charset=utf-8", "set-cookie": ["a", "b"] };

    it("asks for the header, and for its text when one is given", () => {
        expect(headerMatches(headers, "Content-Type")).toBe(true);
        expect(headerMatches(headers, "Content-Type: json")).toBe(true);
        expect(headerMatches(headers, "content-type: html")).toBe(false);
        expect(headerMatches(headers, "set-cookie: a, b")).toBe(true);
        expect(headerMatches(headers, "x-missing")).toBe(false);
    });
});
