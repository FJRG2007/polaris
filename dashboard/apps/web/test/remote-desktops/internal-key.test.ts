/**
 * The gate on the routes only the desktop gateway calls (remote-desktops-internal.ts):
 * the sidecar sends the auth secret, the standalone gateway the key on the
 * shared volume, and both pass; anything else, or nothing, does not.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp } from "node:fs/promises";
import { beforeEach, describe, expect, it } from "vitest";

const dir = await mkdtemp(join(tmpdir(), "polaris-internal-key-"));

const { safeInternalKey } = await import("@/lib/remote-desktops-internal");
const { ensureDesktopGatewayKey, forgetDesktopGatewayKey } = await import("@/lib/remote-desktops-gateway-key");

const call = (key?: string) =>
    new Request("http://web:3000/api/deploy/remote-desktop", { method: "POST", headers: key === undefined ? {} : { "x-internal-key": key } });

beforeEach(async () => {
    forgetDesktopGatewayKey();
    process.env.POLARIS_AUTH_SECRET = "the-instance-auth-secret";
    process.env.POLARIS_DESKTOP_GATEWAY_DIR = await mkdtemp(join(dir, "run-"));
});

describe("safeInternalKey", () => {
    it("lets the sidecar in with the auth secret", async () => {
        expect(await safeInternalKey(call("the-instance-auth-secret"))).toBe(true);
    });

    it("lets the standalone gateway in with the key on the volume", async () => {
        const key = await ensureDesktopGatewayKey();
        expect(key).toBeTruthy();
        expect(await safeInternalKey(call(key!))).toBe(true);
    });

    it("refuses a wrong key, an empty one, and none at all", async () => {
        await ensureDesktopGatewayKey();
        expect(await safeInternalKey(call("guess"))).toBe(false);
        expect(await safeInternalKey(call(""))).toBe(false);
        expect(await safeInternalKey(call())).toBe(false);
    });

    it("never matches an empty header when there is no auth secret and no volume", async () => {
        process.env.POLARIS_AUTH_SECRET = "";
        process.env.POLARIS_DESKTOP_GATEWAY_DIR = join(dir, "no-such-directory");
        expect(await safeInternalKey(call(""))).toBe(false);
        expect(await safeInternalKey(call("anything"))).toBe(false);
    });
});
