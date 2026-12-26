/**
 * The Gree+ cloud's request wrapping, as `hass-gree/gree-climate`
 * (`aiogree/cloud_api.py`) builds it. No network.
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
    openBody,
    sealBody,
    signedBody
} from "@polaris-app/places/src/lib/integrations/gree-cloud";

const md5 = (text: string) => createHash("md5").update(text).digest("hex");

describe("the Gree+ cloud's bodies", () => {
    it("signs the app, the time and the named fields", () => {
        const body = signedBody(
            { token: "fixture", uid: 7 },
            ["token", "uid"],
            new Date("2026-01-02T03:04:05Z")
        );
        const api = body.api as { t: string; r: number; appId: string };
        expect(api).toMatchObject({ t: "2026-01-02 03:04:05", r: 1767323045 });
        expect(body.datVc).toBe(md5("0fa513124aa97781d1f3f40d61ca1a89_fixture_7"));
        expect(body).toMatchObject({ token: "fixture", uid: 7 });
    });

    it("round-trips a sealed body", () => {
        expect(openBody(sealBody('{"r": 200}'))).toBe('{"r": 200}');
    });
});
