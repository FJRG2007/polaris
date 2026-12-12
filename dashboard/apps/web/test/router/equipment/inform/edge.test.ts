/** The inform route Polaris writes into the edge's dynamic directory. */

import { describe, expect, it } from "vitest";
import { INFORM_API_PATH, renderInformRoute } from "@/lib/router/equipment/inform/edge";

describe("inform route", () => {
    const yaml = renderInformRoute("http://web:3000");

    it("takes POST /inform on plain HTTP with an explicit priority over the hostname routers", () => {
        expect(yaml).toContain("rule: \"Path(`/inform`) && Method(`POST`)\"");
        expect(yaml).toContain("entryPoints: [web]");
        expect(yaml).toContain("priority: 100");
        expect(yaml).not.toContain("websecure");
    });

    it("rewrites onto the dashboard's API path and only from private addresses", () => {
        expect(yaml).toContain(`path: "${INFORM_API_PATH}"`);
        expect(INFORM_API_PATH.startsWith("/api/")).toBe(true);
        expect(yaml).toContain("\"192.168.0.0/16\"");
        expect(yaml).not.toContain("0.0.0.0/0");
        expect(yaml).toContain("url: \"http://web:3000\"");
        expect(yaml.endsWith("\n")).toBe(true);
    });

    it("refuses an origin that could break out of its line", () => {
        expect(() => renderInformRoute("http://web:3000\"\n  x: y")).toThrow();
    });
});
