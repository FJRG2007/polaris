/**
 * Every driver says how a change nobody asked for reaches Places: it listens,
 * or it says why it can only poll.
 */

import { describe, expect, it } from "vitest";
import { driverFor } from "@polaris-app/places/src/lib/device-accounts";
import { DEVICE_CONNECTIONS } from "@polaris-app/places/src/lib/device-connections";

describe("how each driver learns of a change", () => {
    it("is declared by every one", () => {
        const silent = DEVICE_CONNECTIONS.flatMap(({ id }) => {
            let driver;
            try {
                driver = driverFor(id);
            } catch {
                return [];
            }
            return driver.listen || driver.polledBecause ? [] : [id];
        });
        expect(silent).toEqual([]);
    });
});
