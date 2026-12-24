/**
 * Tuya's cloud refusing an account whose devices are still on this network:
 * the developer project's trial ran out. The list read before is handed back
 * with the refusal, so the devices keep their rows and whatever answers here
 * keeps working, while the account still says the plan ran out.
 *
 * No network. `fetch` is replaced with Tuya's own answers, and the local
 * network is never listened on.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DriverError } from "@polaris-app/places/src/lib/drivers/contract";
import { forgetTuyaLocal } from "@polaris-app/places/src/lib/drivers/tuya-local";
import { tuyaCloudDriver } from "@polaris-app/places/src/lib/drivers/tuya-cloud";

vi.mock("@polaris-app/places/src/lib/integrations/tuya-lan", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("@polaris-app/places/src/lib/integrations/tuya-lan")>();
    return { ...actual, listenForTuya: async () => [], probeTuyaPorts: async () => [] };
});

const PLAN_EXPIRED = {
    success: false,
    code: 28841002,
    msg: "No permissions. Your subscription to cloud development plan has expired.",
    t: 1764720000000
};

const PLUG = {
    id: "vdev-refused-1",
    name: "Kettle",
    category: "cz",
    online: true,
    local_key: "0123456789abcdef",
    status: [{ code: "switch_1", value: true }]
};

let lapsed = false;
let account = 0;

function json(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200 });
}

beforeEach(() => {
    lapsed = false;
    account += 1;
    forgetTuyaLocal();
    vi.stubGlobal("fetch", async (url: string) => {
        if (String(url).includes("/v1.0/token"))
            return json({ success: true, result: { access_token: "token", expire_time: 7200 } });
        if (lapsed) return json(PLAN_EXPIRED);
        return json({ success: true, result: { devices: [PLUG], has_more: false } });
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("a developer project Tuya stopped answering for", () => {
    it("hands back the devices it listed before with the refusal, offline unless found here", async () => {
        const keys = {
            accessId: `refused-id-${account}`,
            accessSecret: "secret-secret",
            region: "eu"
        };
        const before = await tuyaCloudDriver.list(keys);
        expect(before.map((device) => device.externalId)).toEqual([`${PLUG.id}#switch_1`]);

        lapsed = true;
        const caught = await tuyaCloudDriver.list(keys).catch((error: unknown) => error);

        expect(caught).toBeInstanceOf(DriverError);
        const refusal = caught as DriverError;
        expect(refusal.kind).toBe("lapsed");
        expect(refusal.reached?.map((device) => [device.externalId, device.online])).toEqual([
            [`${PLUG.id}#switch_1`, false]
        ]);
    });

    it("refuses as before when it never listed anything to fall back on", async () => {
        lapsed = true;
        const keys = {
            accessId: `refused-id-${account}`,
            accessSecret: "secret-secret",
            region: "eu"
        };
        const caught = await tuyaCloudDriver.list(keys).catch((error: unknown) => error);
        expect(caught).toMatchObject({ kind: "lapsed", reached: null });
    });
});
