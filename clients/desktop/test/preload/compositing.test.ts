import { afterEach, describe, expect, it, vi } from "vitest";
import { followSoftwareCompositing, markSoftwareCompositing } from "@/preload/compositing";
import { SOFTWARE_COMPOSITING_ARGUMENT, SOFTWARE_COMPOSITING_ATTRIBUTE } from "@/shared/compositing";

function stubRoot(): Set<string> {
    const attributes = new Set<string>();
    const documentElement = {
        toggleAttribute: (name: string, on: boolean) => {
            if (on) attributes.add(name);
            else attributes.delete(name);
            return on;
        }
    };
    vi.stubGlobal("document", { documentElement });
    return attributes;
}

afterEach(() => vi.unstubAllGlobals());

describe("the page's software compositing mark", () => {
    it("is set from the window's argument", () => {
        const attributes = stubRoot();
        markSoftwareCompositing(["electron", SOFTWARE_COMPOSITING_ARGUMENT]);
        expect(attributes.has(SOFTWARE_COMPOSITING_ATTRIBUTE)).toBe(true);
    });

    it("follows the main process when the state changes after the window was made", () => {
        const attributes = stubRoot();
        let heard: (value: unknown) => void = () => undefined;
        followSoftwareCompositing((listener) => void (heard = listener));
        markSoftwareCompositing(["electron"]);
        expect(attributes.has(SOFTWARE_COMPOSITING_ATTRIBUTE)).toBe(false);
        heard(true);
        expect(attributes.has(SOFTWARE_COMPOSITING_ATTRIBUTE)).toBe(true);
        heard("yes");
        expect(attributes.has(SOFTWARE_COMPOSITING_ATTRIBUTE)).toBe(true);
        heard(false);
        expect(attributes.has(SOFTWARE_COMPOSITING_ATTRIBUTE)).toBe(false);
    });
});
