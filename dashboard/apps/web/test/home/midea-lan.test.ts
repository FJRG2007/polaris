/**
 * The Midea / Comfee driver against a simulated account and a simulated unit:
 * the cloud answers through a replaced fetch, and the unit is a v3 session
 * built from midea-local's own vectors (`fixtures/midea-vectors.json`),
 * speaking back through a replaced socket. No real unit has been on the other
 * end of this.
 */

import vectors from "./fixtures/midea-vectors.json";
import * as driver from "@polaris-app/places/src/lib/drivers/midea-lan";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DriverError } from "@polaris-app/places/src/lib/drivers/contract";
import * as cloud from "@polaris-app/places/src/lib/integrations/midea-cloud";
import * as protocol from "@polaris-app/places/src/lib/integrations/midea-protocol";

/** The networks the host holds a leg on; the server's own LAN is not known here. */
let legNetworks: Array<{ network: string; address: string; vlan: number; name: string | null }> =
    [];
vi.mock("@polaris/app-host", () => ({
    host: {
        hostAddress: { getHostLanIp: async () => null },
        networkLegs: { legNetworks: async () => legNetworks }
    }
}));

const hex = (value: string) => Buffer.from(value, "hex");
const ID = "1122334455";
const ADDRESS = "192.168.1.40";
const CREDENTIALS = { email: "Someone@Example.com ", password: "secret", hosts: "" };

/** What the account answers, endpoint by endpoint; tests change parts of it. */
let answers: Record<string, unknown>;
let online = "1";
let fetched: string[] = [];

function cloudAnswers(): Record<string, unknown> {
    return {
        "/v1/unitcenter/router/user/name": { code: 0, data: {} },
        "/v1/user/login/id/get": { code: 0, data: { loginId: "login-1" } },
        "/mj/user/login": {
            code: 0,
            data: {
                uid: "uid-1",
                accessToken: vectors.cloud.keys.accessToken,
                randomData: vectors.cloud.keys.randomData,
                mdata: { accessToken: "token-1" }
            }
        },
        "/v1/appliance/user/list/get": {
            code: 0,
            data: {
                list: [
                    {
                        id: ID,
                        name: "Bedroom",
                        type: "0xA1",
                        sn: vectors.cloud.keys.snCipher,
                        onlineStatus: online
                    },
                    { id: "99", name: "Air conditioner", type: "0xAC", sn: "", onlineStatus: "1" }
                ]
            }
        },
        "/v1/iot/secure/getToken": {
            code: 0,
            data: {
                tokenlist: [
                    {
                        udpId: cloud.udpId(BigInt(ID), 1),
                        token: vectors.handshake.token,
                        key: vectors.handshake.key
                    }
                ]
            }
        }
    };
}

/** A unit: shakes hands with the vector's key, answers every frame with the
 *  vector's status, and records what it was sent. */
let reachable = true;
let unitKey = vectors.handshake.key;
let received: Buffer[] = [];
let scans: string[][] = [];

function fakeLink(): driver.MideaLink {
    const unit = new protocol.Session8370();
    const queue: Buffer[] = [];
    return {
        write(data) {
            const { messages } = unit.decode(data);
            for (const message of messages) {
                if (message.length === 64 && data[5] === protocol.HANDSHAKE_REQUEST) {
                    if (unitKey !== vectors.handshake.key) {
                        queue.push(Buffer.from("ERROR"));
                        continue;
                    }
                    queue.push(
                        unit.encode(hex(vectors.handshake.response), protocol.HANDSHAKE_RESPONSE)
                    );
                    unit.accept(hex(vectors.handshake.response), hex(vectors.handshake.key));
                    continue;
                }
                const frame = protocol.unpacket(message)!;
                received.push(frame);
                const reply = protocol.packet(
                    BigInt(ID),
                    hex(vectors.response.frame),
                    protocol.packetTime(new Date())
                );
                queue.push(unit.encode(reply, protocol.ENCRYPTED_RESPONSE));
            }
        },
        read: async () => {
            const next = queue.shift();
            if (!next) throw new Error("closed");
            return next;
        },
        close: () => undefined
    };
}

function discoveryAnswer(id: string): Buffer {
    const out = Buffer.alloc(104);
    out[0] = 0x5a;
    out[1] = 0x5a;
    const raw = Buffer.alloc(8);
    raw.writeBigUInt64LE(BigInt(id));
    raw.copy(out, 20, 0, 6);
    return out;
}

beforeEach(() => {
    online = "1";
    answers = cloudAnswers();
    fetched = [];
    reachable = true;
    unitKey = vectors.handshake.key;
    received = [];
    scans = [];
    legNetworks = [];
    driver.forgetMideaUnits();
    cloud.setMideaPause(async () => undefined);
    cloud.setMideaFetcher(async (input, init) => {
        const alias = decodeURI(new URL(String(input)).searchParams.get("alias") ?? "");
        fetched.push(alias);
        if (alias === "/mj/user/login") {
            const sent = JSON.parse(String(init?.body));
            expect(sent.iotData.loginAccount).toBe("someone@example.com");
        }
        return new Response(JSON.stringify(answers[alias] ?? { code: 1, msg: "unknown" }));
    });
    driver.setMideaTransport({
        connect: async () => {
            if (!reachable) throw new Error("ECONNREFUSED");
            return fakeLink();
        },
        scan: async (targets) => {
            scans.push([...targets]);
            return [{ address: ADDRESS, data: discoveryAnswer(ID) }];
        }
    });
});

afterEach(() => {
    cloud.setMideaFetcher();
    cloud.setMideaPause();
    driver.setMideaTransport();
});

describe("the Midea / Comfee driver", () => {
    it("verifies the account and checks the addresses typed", async () => {
        await expect(driver.mideaLanDriver.verify(CREDENTIALS)).resolves.toBeUndefined();
        await expect(
            driver.mideaLanDriver.verify({ ...CREDENTIALS, hosts: "192.168.1.40, 127.0.0.1" })
        ).rejects.toBeInstanceOf(DriverError);
    });

    it("lists the dehumidifiers only, read on the unit itself", async () => {
        const [unit, ...rest] = await driver.mideaLanDriver.list(CREDENTIALS);
        expect(rest).toEqual([]);
        expect(unit).toMatchObject({
            externalId: ID,
            kind: "dehumidifier",
            name: "Bedroom",
            model: vectors.cloud.keys.sn.slice(9, 17),
            state: "on",
            online: true
        });
        expect(unit!.air).toMatchObject({
            mode: "continuous",
            speed: "high",
            humidity: { target: 50, min: 35, max: 85 },
            readings: { humidity: 63, temperature: 20 },
            tankFull: true
        });
        // How full the tank is, as the unit reported it: a level a gauge and a
        // "goes above" trigger can use, not only the full flag.
        const status = protocol.parseA1(hex(vectors.response.frame))!;
        expect(unit!.air!.readings.tank).toBe(status.tank);
        expect(status.tank).toBeGreaterThanOrEqual(status.waterLevelSet);
        expect(received.map((frame) => frame.toString("hex"))).toEqual([
            protocol.a1Query(1).toString("hex")
        ]);
        expect(scans[0]).toContain("255.255.255.255");
    });

    it("sets on top of the state it just read", async () => {
        await driver.mideaLanDriver.act(
            CREDENTIALS,
            { externalId: ID, kind: "dehumidifier" },
            "set-humidity",
            {
                action: "set-humidity",
                target: 45
            }
        );
        expect(received).toHaveLength(2);
        const status = protocol.parseA1(hex(vectors.response.frame))!;
        const expected = protocol.a1Set(
            { ...protocol.commandFromStatus(status), promptTone: true, targetHumidity: 45 },
            received[1]![received[1]!.length - 3]!
        );
        expect(received[1]!.toString("hex")).toBe(expected.toString("hex"));
    });

    it("turns off and changes mode", async () => {
        await driver.mideaLanDriver.act(
            CREDENTIALS,
            { externalId: ID, kind: "dehumidifier" },
            "turn-off"
        );
        expect(received[1]![11]! & 0x01).toBe(0);
        received = [];
        await driver.mideaLanDriver.act(
            CREDENTIALS,
            { externalId: ID, kind: "dehumidifier" },
            "set-mode",
            {
                action: "set-mode",
                mode: "clothes_dry"
            }
        );
        expect(received[1]![12]).toBe(4);
    });

    it("signs in once and reads the units on the network after that", async () => {
        await driver.mideaLanDriver.list(CREDENTIALS);
        await driver.mideaLanDriver.list(CREDENTIALS);
        await driver.mideaLanDriver.act(
            CREDENTIALS,
            { externalId: ID, kind: "dehumidifier" },
            "turn-off"
        );
        await driver.mideaLanDriver.list(CREDENTIALS);
        expect(fetched.filter((alias) => alias === "/mj/user/login")).toHaveLength(1);
        expect(fetched.filter((alias) => alias === "/v1/appliance/user/list/get")).toHaveLength(1);
        expect(fetched.filter((alias) => alias === "/v1/iot/secure/getToken")).toHaveLength(2);
        expect(scans).toHaveLength(1);
    });

    it.each([
        [3106, "expired"],
        // The newer API's wording, seen on a real account.
        [40002, "移动平台Token校验不通过 [user token not exist]"]
    ])("signs in again once when MSmartHome ends the session (%i)", async (code, msg) => {
        await driver.mideaLanDriver.list(CREDENTIALS);
        vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
        try {
            let ended = true;
            const listed = answers["/v1/appliance/user/list/get"];
            answers["/v1/appliance/user/list/get"] = { code, msg };
            cloud.setMideaFetcher(async (input) => {
                const alias = decodeURI(new URL(String(input)).searchParams.get("alias") ?? "");
                fetched.push(alias);
                if (alias === "/mj/user/login") {
                    ended = false;
                    answers["/v1/appliance/user/list/get"] = listed;
                }
                return new Response(JSON.stringify(answers[alias] ?? { code: 1 }));
            });
            const [unit] = await driver.mideaLanDriver.list(CREDENTIALS);
            expect(ended).toBe(false);
            expect(unit).toMatchObject({ online: true });
            expect(fetched.filter((alias) => alias === "/mj/user/login")).toHaveLength(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it("refuses a mode the unit does not have", async () => {
        await expect(
            driver.mideaLanDriver.act(
                CREDENTIALS,
                { externalId: ID, kind: "dehumidifier" },
                "set-mode",
                {
                    action: "set-mode",
                    mode: "turbo"
                }
            )
        ).rejects.toMatchObject({ kind: "refused" });
    });
});

describe("what the driver says when it cannot", () => {
    it("says the password was refused", async () => {
        answers["/mj/user/login"] = { code: 3101, msg: "bad" };
        await expect(driver.mideaLanDriver.verify(CREDENTIALS)).rejects.toMatchObject({
            kind: "unauthorized",
            message: "MSmartHome refused that email or password."
        });
    });

    it("says MSmartHome could not be reached", async () => {
        cloud.setMideaFetcher(async () => {
            throw new Error("offline");
        });
        await expect(driver.mideaLanDriver.list(CREDENTIALS)).rejects.toMatchObject({
            kind: "unreachable"
        });
    });

    it("says a unit is offline in the app", async () => {
        online = "0";
        answers = cloudAnswers();
        const [unit] = await driver.mideaLanDriver.list(CREDENTIALS);
        expect(unit).toMatchObject({ online: false, state: "unknown" });
        await expect(
            driver.mideaLanDriver.act(
                CREDENTIALS,
                { externalId: ID, kind: "dehumidifier" },
                "turn-on"
            )
        ).rejects.toMatchObject({
            kind: "unreachable",
            message:
                "Bedroom shows as offline in the MSmartHome app. Check it is plugged in and on Wi-Fi."
        });
    });

    it("says where a unit did not answer", async () => {
        reachable = false;
        await expect(driver.mideaLanDriver.list(CREDENTIALS)).rejects.toMatchObject({
            kind: "unreachable",
            message: `The dehumidifier did not answer at ${ADDRESS}. Check it is switched on and on the same network as Polaris.`
        });
        await expect(
            driver.mideaLanDriver.act(
                CREDENTIALS,
                { externalId: ID, kind: "dehumidifier" },
                "turn-on"
            )
        ).rejects.toMatchObject({
            kind: "unreachable",
            message: `The dehumidifier did not answer at ${ADDRESS}. Check it is switched on and on the same network as Polaris.`
        });
    });

    it("says on a sync that a unit the scan missed should have its address typed, and waits before scanning again", async () => {
        driver.setMideaTransport({
            connect: async () => fakeLink(),
            scan: async (targets) => {
                scans.push([...targets]);
                return [];
            }
        });
        for (let sync = 0; sync < 3; sync++) {
            await expect(driver.mideaLanDriver.list(CREDENTIALS)).rejects.toMatchObject({
                kind: "unreachable",
                message: expect.stringContaining("Bedroom did not answer the scan")
            });
        }
        expect(scans).toHaveLength(1);
        await driver.mideaLanDriver.list({ ...CREDENTIALS, hosts: ADDRESS }).catch(() => undefined);
        expect(scans).toHaveLength(2);
    });

    it("sends the scan to every address of the networks the host holds a leg on", async () => {
        legNetworks = [{ network: "10.20.0.0/24", address: "10.20.0.2", vlan: 20, name: null }];
        await driver.mideaLanDriver.list(CREDENTIALS);
        const targets = scans[0]!;
        expect(targets).toContain("10.20.0.40");
        expect(targets).not.toContain("10.20.0.2");
        expect(targets).toContain("255.255.255.255");
    });

    it("says a unit the scan missed should have its address typed", async () => {
        driver.setMideaTransport({ connect: async () => fakeLink(), scan: async () => [] });
        await expect(
            driver.mideaLanDriver.act(
                CREDENTIALS,
                { externalId: ID, kind: "dehumidifier" },
                "turn-on"
            )
        ).rejects.toMatchObject({
            kind: "unreachable",
            message: expect.stringContaining("Type its IP address")
        });
    });

    it("says a unit refused the key", async () => {
        unitKey = "00".repeat(32);
        await expect(
            driver.mideaLanDriver.act(
                CREDENTIALS,
                { externalId: ID, kind: "dehumidifier" },
                "turn-on"
            )
        ).rejects.toMatchObject({
            kind: "refused",
            message: expect.stringContaining(`at ${ADDRESS} refused`)
        });
    });
});

describe("after MSmartHome locks the account", () => {
    const signIns = () => fetched.filter((alias) => alias === "/mj/user/login").length;
    const failure = () =>
        driver.mideaLanDriver.list(CREDENTIALS).then(
            () => null,
            (caught: unknown) => caught as DriverError
        );

    beforeEach(() => {
        vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] });
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("asks nothing until the lockout has passed, then reconnects", async () => {
        const signedIn = answers["/mj/user/login"];
        answers["/mj/user/login"] = { code: 7610 };
        const first = await failure();
        expect(first?.retryAt).toBe(1_000_000 + driver.SIGN_IN_HOLD_MS);
        expect(driver.SIGN_IN_HOLD_MS).toBeGreaterThan(5 * 60_000);

        const asked = fetched.length;
        vi.setSystemTime(1_000_000 + driver.SIGN_IN_HOLD_MS - 1);
        const held = await failure();
        expect(held).toMatchObject({ message: first?.message, retryAt: first?.retryAt });
        // Connecting it again does not try sooner either.
        await expect(driver.mideaLanDriver.verify(CREDENTIALS)).rejects.toThrow(first?.message);
        expect(fetched).toHaveLength(asked);

        answers["/mj/user/login"] = signedIn;
        vi.setSystemTime(1_000_000 + driver.SIGN_IN_HOLD_MS);
        const [unit] = await driver.mideaLanDriver.list(CREDENTIALS);
        expect(unit).toMatchObject({ online: true });
    });

    it("does not sign in on every read after a refused password", async () => {
        answers["/mj/user/login"] = { code: 3101 };
        await failure();
        await failure();
        expect(signIns()).toBe(1);
        // Somebody connecting it is asked about at once.
        await expect(driver.mideaLanDriver.verify(CREDENTIALS)).rejects.toThrow();
        expect(signIns()).toBe(2);
    });

    it("leaves a refused password alone for hours, not minutes, so it cannot lock the account", async () => {
        answers["/mj/user/login"] = { code: 3101 };
        const first = await failure();
        expect(first).toMatchObject({ kind: "unauthorized", retryAt: 1_000_000 + driver.PASSWORD_HOLD_MS });
        vi.setSystemTime(1_000_000 + driver.SIGN_IN_HOLD_MS * 3);
        await failure();
        expect(signIns()).toBe(1);
        vi.setSystemTime(1_000_000 + driver.PASSWORD_HOLD_MS);
        await failure();
        expect(signIns()).toBe(2);
    });

    it("tries a newly typed password at once", async () => {
        answers["/mj/user/login"] = { code: 3101 };
        await failure();
        await driver.mideaLanDriver.list({ ...CREDENTIALS, password: "another" }).catch(() => null);
        expect(signIns()).toBe(2);
    });
});
