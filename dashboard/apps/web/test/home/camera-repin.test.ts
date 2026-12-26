/**
 * A Tapo camera that presents a new certificate: taken on its own only when the
 * hardware address is the recorded one and the camera then proves it holds the
 * password. Refused otherwise, for somebody to trust by hand.
 */

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as crypto from "@polaris-app/places/src/lib/integrations/tapo-camera-crypto";
import {
    TapoError,
    type TapoTransport
} from "@polaris-app/places/src/lib/integrations/tapo-camera";

const INSTALL = "install";
const CAM = "0192f2a4-6c1e-7c3a-9a40-aaaaaaaaaaaa";
const MAC = "AA:BB:CC:00:11:22";
const PASSWORD = "fixture-password";

let stored: { address: string; hardwareAddress: string | null; reachVia: string };
let seenMac: string | null;
const pinned = vi.fn();
const events = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: {
        camera: {
            findFirst: async () => stored,
            update: async () => ({}),
            updateMany: async (args: unknown) => {
                pinned(args);
                return { count: 1 };
            }
        },
        cameraEvent: {
            create: async (args: unknown) => {
                events(args);
                return {};
            }
        }
    }
}));

vi.mock("@polaris-app/places/src/lib/cameras", () => ({
    controlCredentials: async () => [{ username: "admin", password: PASSWORD }]
}));

vi.mock("@polaris-app/places/src/lib/integrations/mac-locate", () => ({
    macsAt: async (addresses: string[]) =>
        new Map(seenMac ? addresses.map((address) => [address, seenMac!]) : [])
}));

const { askTapo } = await import("@polaris-app/places/src/lib/tapo-controls");

const upper = (text: string) => createHash("sha256").update(text).digest("hex").toUpperCase();

/** A camera whose certificate is now "NEW". `secure` false is the oldest
 *  firmware, whose sign-in proves nothing about the camera. */
function camera(options: { secure?: boolean; password?: string } = {}) {
    const bodies: string[] = [];
    let cnonce = "";
    const nonce = "0011223344556677";
    const hashed = crypto.hashedPassword(options.password ?? PASSWORD, "sha256");
    const send: TapoTransport = async ({ body, pin }) => {
        if (pin !== null && pin !== "NEW") throw new TapoError("certificate");
        bodies.push(String(body));
        const json = JSON.parse(String(body)) as { params: Record<string, string> };
        const answer = (value: unknown) => ({ status: 200, fingerprint: "NEW", json: value });
        if (options.secure === false) return answer({ error_code: 0, result: { stok: "S" } });
        if (json.params.encrypt_type === "3" && !json.params.digest_passwd) {
            cnonce = json.params.cnonce!;
            const device_confirm = upper(cnonce + hashed + nonce) + nonce + cnonce;
            return answer({
                error_code: -40413,
                result: { data: { encrypt_type: ["3"], nonce, device_confirm } }
            });
        }
        return answer({ error_code: 0, result: { stok: "S", start_seq: 1, user_group: "root" } });
    };
    return { send, bodies };
}

const row = { id: CAM, address: "192.0.2.20", controlPin: "OLD" };
const ask = (send: TapoTransport) => askTapo(INSTALL, row, async () => "done", send);

beforeEach(() => {
    stored = { address: "192.0.2.20", hardwareAddress: MAC, reachVia: "direct" };
    seenMac = MAC;
    pinned.mockClear();
    events.mockClear();
});

describe("a camera with a new certificate", () => {
    it("is re-pinned when the hardware address matches and it proves the password", async () => {
        expect(await ask(camera().send)).toEqual({ value: "done" });
        expect(pinned).toHaveBeenCalledWith({
            where: { id: CAM, controlPin: "OLD" },
            data: { controlPin: "NEW" }
        });
        expect(events).toHaveBeenCalledWith({ data: { cameraId: CAM, kind: "certificate" } });
    });

    it.each([
        ["another hardware address answers", () => (seenMac = "AA:BB:CC:99:99:99")],
        ["the neighbor table says nothing", () => (seenMac = null)],
        ["none was recorded", () => (stored.hardwareAddress = null)],
        ["it is behind another server", () => (stored.reachVia = "server:one")]
    ])("is refused without a sign-in when %s", async (_why, arrange) => {
        arrange();
        const fake = camera();
        expect(await ask(fake.send)).toEqual({ failure: "certificate" });
        expect(fake.bodies).toHaveLength(0);
        expect(pinned).not.toHaveBeenCalled();
    });

    it("is refused when it cannot prove the password", async () => {
        const fake = camera({ password: "something-else" });
        expect(await ask(fake.send)).toEqual({ failure: "certificate" });
        expect(fake.bodies.join()).not.toContain("digest_passwd");
        expect(pinned).not.toHaveBeenCalled();
    });

    it("never hands the password hash to the oldest sign-in", async () => {
        const fake = camera({ secure: false });
        expect(await ask(fake.send)).toEqual({ failure: "certificate" });
        expect(fake.bodies.join()).not.toContain('"hashed":true');
        expect(pinned).not.toHaveBeenCalled();
    });
});
