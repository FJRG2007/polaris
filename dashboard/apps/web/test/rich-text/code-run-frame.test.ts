/**
 * The runner's and the preview's frame route (app/api/code-run/frame): what it
 * serves carries a policy of its own, sandboxed so it never runs as Polaris
 * even when opened on its own or framed by another site, and it answers only a
 * well-formed request.
 */

import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/code-run/frame/route";

const PARENT = "https://polaris.example";
const get = (query: string) => GET(new Request(`https://polaris.example/api/code-run/frame?${query}`));

describe("the code frame route", () => {
    it("serves each frame under its own sandboxed policy", async () => {
        for (const kind of ["javascript", "python", "preview"]) {
            const response = get(`kind=${kind}&parent=${encodeURIComponent(PARENT)}`);
            expect(response.status).toBe(200);
            const policy = response.headers.get("content-security-policy") ?? "";
            expect(policy).toMatch(/(^|; )sandbox allow-scripts/);
            expect(policy).not.toContain("allow-same-origin");
            expect(policy).toContain("connect-src");
            expect(response.headers.get("content-type")).toContain("text/html");
            expect(await response.text()).toContain(JSON.stringify(PARENT));
        }
        expect(get(`kind=javascript&parent=${encodeURIComponent(PARENT)}`).headers.get("content-security-policy")).toContain("connect-src 'none'");
    });

    it("refuses anything else", () => {
        for (const query of [
            "kind=html&parent=https%3A%2F%2Fpolaris.example",
            "kind=javascript",
            "kind=javascript&parent=javascript%3Aalert(1)",
            "kind=javascript&parent=https%3A%2F%2Fpolaris.example%2Fpath",
            `kind=javascript&parent=${encodeURIComponent('https://a.example"</script>')}`
        ]) {
            expect(get(query).status).toBe(400);
        }
    });
});
