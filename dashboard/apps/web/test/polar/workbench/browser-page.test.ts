import { describe, expect, it } from "vitest";
import { addressToOpen, engineOf } from "@/lib/polar/browser-address";
import * as protocol from "@/lib/agents/session-browser-protocol";

describe("the address bar", () => {
    it("opens an address and searches for words", () => {
        for (const url of ["example.com", "localhost:3000/x", "http://a b.test".replace(" ", ""), "10.0.0.1:8080"])
            expect(addressToOpen(url, "duckduckgo")).toBe(url);
        expect(addressToOpen("how to center a div", "duckduckgo")).toBe(
            "https://duckduckgo.com/?q=how%20to%20center%20a%20div"
        );
        expect(addressToOpen("polaris", "off")).toBe("polaris");
        expect(engineOf("nope")).toBe("duckduckgo");
    });
});

describe("the page's controls", () => {
    it("reads a state from a browser booted before them as the first revision", () => {
        const old = protocol.browserStateSchema.parse({ status: "ready" });
        expect(old.revision).toBeUndefined();
        expect(old.tabs).toBeUndefined();
    });

    it("needs a tab to select or close", () => {
        expect(protocol.inputToCdp({ kind: "tab", action: "close" })).toBeNull();
        expect(protocol.inputToCdp({ kind: "tab", action: "new" })).toHaveLength(1);
    });
});
