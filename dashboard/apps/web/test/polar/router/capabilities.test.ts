/** Which models may be sent a picture, and which one is chosen for it. */

import { describe, expect, it } from "vitest";
import * as capabilities from "@/lib/polar/router/capabilities";

const model = (name: string, more: object = {}) => ({
    model: name,
    name,
    contextTokens: 0,
    attachment: false,
    inputs: [] as string[],
    ...more
});
const needs = { tools: false, vision: true };

describe("a call that sends a picture", () => {
    const blind = model("blind", { inputs: ["text"] });
    const sees = model("sees", { inputs: ["text", "image"] });
    const deployment = model("my-deployment", { unlisted: true as const });

    it("may go to a model nobody describes, never to one known not to see", () => {
        expect(capabilities.fitsNeeds(deployment, needs)).toBe(true);
        expect(capabilities.fitsNeeds(blind, needs)).toBe(false);
        expect(capabilities.needsRefusal(needs, [blind])).toBe("no_vision_model");
    });

    it("is given to one known to see when the choice is Polar's", () => {
        expect(capabilities.surestFor([deployment, sees], needs)).toEqual([sees]);
        expect(capabilities.surestFor([deployment], needs)).toEqual([deployment]);
        expect(
            capabilities.surestFor([deployment, sees], { tools: false, vision: false })
        ).toHaveLength(2);
    });
});
