/**
 * The "Polaris TV" button opens Polaris's own app on the TV.
 *
 * A TV does not list that app among the ones it reports, so the check against
 * the reported list refused it with "That TV does not have that app" before the
 * TV was ever asked. Whether it is installed is the TV's answer to opening it.
 */

import { describe, expect, it } from "vitest";
import * as tv from "../../../places/src/lib/tv-kinds";

const profile = tv.tvProfile({
    on: true,
    volume: null,
    muted: null,
    apps: ["YouTube", "Netflix"],
    app: null,
    playing: null
});

describe("opening Polaris on a TV", () => {
    it("is not refused for missing from the apps the TV listed", () => {
        expect(tv.tvCommandIssue(profile, { action: "launch", app: "Polaris TV" })).toBeNull();
        expect(tv.tvCommandIssue(null, { action: "launch", app: "Polaris TV" })).toBeNull();
    });

    it("still refuses another app the TV did not list", () => {
        expect(tv.tvCommandIssue(profile, { action: "launch", app: "Disney+" })).toBe(
            "That TV does not have that app"
        );
    });
});
