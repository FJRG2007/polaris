/**
 * Managing access points with no controller, end to end through the inform
 * endpoint's logic: a device waiting on the factory key, adoption from the
 * list and by address, the key hand-over, commands, forgetting, and what is
 * refused. Devices are simulated from the documented protocol; no hardware.
 */

import { deflateSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
vi.mock("@/lib/setting-store", () => ({
    forgetSettingReads: () => undefined,
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    }
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (value: string) => `sealed:${Buffer.from(value).toString("base64")}`,
    openText: (stored: string | null) =>
        stored?.startsWith("sealed:") ? Buffer.from(stored.slice(7), "base64").toString() : null
}));
vi.mock("@/lib/host-address", () => ({
    getHostLanIp: async () => "192.168.88.10",
    getHostLanIps: async () => ["192.168.88.10"]
}));

const { DEFAULT_KEY_HEX, openJson, readHeader, sealPacket } =
    await import("@/lib/router/equipment/inform/packet");
const native = await import("@/lib/router/equipment/inform/service");

const MAC = "f0:9f:c2:00:00:01";
const SOURCE = "192.168.88.20";

function inform(json: object, key: string, gcm: boolean, mac = MAC): Buffer {
    return sealPacket(deflateSync(JSON.stringify(json)), { mac, keyHex: key, gcm, deflated: true });
}

function reply(
    answer: Awaited<ReturnType<typeof native.handleInform>>,
    key: string
): Record<string, unknown> {
    expect(answer.status).toBe(200);
    if (answer.status !== 200) throw new Error("no body");
    return openJson(answer.body, readHeader(answer.body), key) as Record<string, unknown>;
}

function mgmt(body: Record<string, unknown>): Record<string, string> {
    expect(body._type).toBe("setparam");
    return Object.fromEntries(
        String(body.mgmt_cfg)
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split("=", 2) as [string, string])
    );
}

const pending = {
    mac: MAC,
    model: "U7PG2",
    model_display: "UniFi AP-AC-Pro",
    version: "6.8.2",
    ip: SOURCE,
    default: true,
    cfgversion: "0"
};

beforeEach(() => {
    settings.clear();
    native.resetMemory();
});

describe("a device on the factory key", () => {
    it("is answered 404 and listed as waiting until adopted", async () => {
        const answer = await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE);
        expect(answer.status).toBe(404);
        const view = await native.nativeView();
        expect(view.devices).toEqual([]);
        expect(view.waiting.map((one) => one.reading.mac)).toEqual([MAC]);
        expect(view.waiting[0]!.reading.model).toBe("UniFi AP-AC-Pro");
    });

    it("is adopted from the list: its key goes out under the factory key, then it confirms", async () => {
        await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE);
        await native.adoptWaiting({ mac: MAC, ip: SOURCE });
        expect(settings.get(native.NATIVE_KEY)).not.toMatch(/[0-9a-f]{32}"/); // sealed, never plain

        const config = mgmt(
            reply(
                await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE),
                DEFAULT_KEY_HEX
            )
        );
        expect(config.use_aes_gcm).toBe("true");
        expect(config.inform_url).toBe("http://192.168.88.10:80/inform");
        expect(config.authkey).toMatch(/^[0-9a-f]{32}$/);
        expect(config.authkey).not.toBe(DEFAULT_KEY_HEX);
        expect((await native.nativeView()).devices[0]).toMatchObject({ stage: "adopting" });

        // Now on its own key, GCM, echoing the configuration version.
        const adopted = {
            ...pending,
            default: false,
            cfgversion: config.cfgversion,
            vap_table: [{ essid: "Home", sta_table: [{}, {}] }]
        };
        const answer = reply(
            await native.handleInform(inform(adopted, config.authkey!, true), SOURCE),
            config.authkey!
        );
        expect(answer._type).toBe("noop");
        expect(answer.interval).toBe(10);
        const view = await native.nativeView();
        expect(view.devices[0]).toMatchObject({ mac: MAC, stage: "adopted", online: true });
        expect(view.devices[0]!.reading).toMatchObject({ clients: 2, ssids: ["Home"] });
        expect(view.waiting).toEqual([]);
    });

    it("hands its key under the factory key only to the address it was adopted from", async () => {
        await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE);
        await native.adoptWaiting({ mac: MAC, ip: SOURCE });
        expect(
            (await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), "192.168.88.99"))
                .status
        ).toBe(404);
        expect(
            (await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE)).status
        ).toBe(200);
    });

    it("refuses to adopt a device that is not waiting", async () => {
        await expect(native.adoptWaiting({ mac: MAC, ip: SOURCE })).rejects.toMatchObject({
            code: "missing"
        });
    });
});

async function adoptedDevice(): Promise<string> {
    await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE);
    await native.adoptWaiting({ mac: MAC, ip: SOURCE });
    const config = mgmt(
        reply(
            await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE),
            DEFAULT_KEY_HEX
        )
    );
    const key = config.authkey!;
    await native.handleInform(
        inform({ ...pending, default: false, cfgversion: config.cfgversion }, key, true),
        SOURCE
    );
    return `${key}|${config.cfgversion}`;
}

describe("an adopted device", () => {
    it("is handed queued commands once, then forgotten with a factory reset", async () => {
        const [key, cfg] = (await adoptedDevice()).split("|") as [string, string];
        const next = () =>
            native.handleInform(
                inform({ ...pending, default: false, cfgversion: cfg }, key, true),
                SOURCE
            );

        await native.queueCommand({ mac: MAC, command: "locate" });
        expect(reply(await next(), key)).toMatchObject({ _type: "cmd", cmd: "set-locate" });
        expect(reply(await next(), key)._type).toBe("noop");

        await native.queueCommand({ mac: MAC, command: "forget" });
        expect(reply(await next(), key)._type).toBe("setdefault");
        expect((await native.nativeView()).devices).toEqual([]);
        expect((await next()).status).toBe(404);
    });

    it("comes back as waiting, never re-adopted by itself, after a reset", async () => {
        await adoptedDevice();
        expect(
            (await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE)).status
        ).toBe(404);
        expect((await native.nativeView()).waiting[0]).toMatchObject({ reset: true });
    });

    it("is not answered for a payload naming another MAC than its header", async () => {
        const [key, cfg] = (await adoptedDevice()).split("|") as [string, string];
        const forged = inform({ ...pending, mac: "f0:9f:c2:00:00:02", cfgversion: cfg }, key, true);
        expect((await native.handleInform(forged, SOURCE)).status).toBe(404);
    });
});

describe("adopting by address", () => {
    it("tells the device over SSH to inform here with its own key, and binds it on first inform", async () => {
        const shell = vi.fn(async () => ({ code: 0 }));
        await native.adoptByAddress(
            { address: " 192.168.88.20 ", username: "ubnt", password: "ubnt" },
            shell
        );
        const call = (shell.mock.calls[0] as unknown as [{ host: string; command: string }])[0];
        expect(call.host).toBe("192.168.88.20");
        const match =
            /^syswrapper\.sh set-adopt http:\/\/192\.168\.88\.10:80\/inform ([0-9a-f]{32})$/.exec(
                call.command
            );
        expect(match).not.toBeNull();
        const key = match![1]!;
        expect((await native.nativeView()).claims).toEqual(["192.168.88.20"]);

        const config = mgmt(
            reply(
                await native.handleInform(
                    inform({ ...pending, default: false }, key, true),
                    SOURCE
                ),
                key
            )
        );
        expect(config.authkey).toBe(key);
        const view = await native.nativeView();
        expect(view.claims).toEqual([]);
        expect(view.devices[0]).toMatchObject({ mac: MAC, stage: "adopting" });
    });

    it("answers the claim only from the address it was made for, and binds the device there", async () => {
        const shell = vi.fn(async () => ({ code: 0 }));
        await native.adoptByAddress({ address: SOURCE, username: "ubnt", password: "ubnt" }, shell);
        const call = (shell.mock.calls[0] as unknown as [{ command: string }])[0];
        const key = /([0-9a-f]{32})$/.exec(call.command)![1]!;
        const elsewhere = "192.168.88.30";

        const claimed = inform({ ...pending, default: false }, key, true);
        expect((await native.handleInform(claimed, elsewhere)).status).toBe(404);
        expect((await native.nativeView()).devices).toEqual([]);

        mgmt(reply(await native.handleInform(claimed, SOURCE), key));
        const factory = inform(pending, DEFAULT_KEY_HEX, false);
        expect((await native.handleInform(factory, elsewhere)).status).toBe(404);
        mgmt(reply(await native.handleInform(factory, SOURCE), DEFAULT_KEY_HEX));
    });

    it("adopts again a device already listed, at its new address and with the new key", async () => {
        const [oldKey] = (await adoptedDevice()).split("|") as [string, string];
        // The network moved: the same device now answers at another address.
        const moved = "192.168.88.40";
        const shell = vi.fn(async () => ({ code: 0 }));
        await native.adoptByAddress({ address: moved, username: "ubnt", password: "ubnt" }, shell);
        const call = (shell.mock.calls[0] as unknown as [{ command: string }])[0];
        const key = /([0-9a-f]{32})$/.exec(call.command)![1]!;
        expect(key).not.toBe(oldKey);

        const config = mgmt(
            reply(
                await native.handleInform(inform({ ...pending, default: false }, key, true), moved),
                key
            )
        );
        expect(config.authkey).toBe(key);
        const view = await native.nativeView();
        expect(view.claims).toEqual([]);
        expect(view.devices).toHaveLength(1);
        expect(view.devices[0]).toMatchObject({ mac: MAC, stage: "adopting" });

        await native.handleInform(
            inform({ ...pending, default: false, cfgversion: config.cfgversion }, key, true),
            moved
        );
        expect((await native.nativeView()).devices[0]).toMatchObject({ stage: "adopted" });
        // The key it had before no longer opens anything.
        const stale = inform({ ...pending, default: false, cfgversion: config.cfgversion }, oldKey, true);
        expect((await native.handleInform(stale, moved)).status).toBe(404);
    });

    it("loses no change when two are made at once", async () => {
        await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE);
        const other = "f0:9f:c2:00:00:02";
        await native.handleInform(
            inform({ ...pending, mac: other, ip: "192.168.88.21" }, DEFAULT_KEY_HEX, false, other),
            "192.168.88.21"
        );
        await Promise.all([
            native.adoptWaiting({ mac: MAC, ip: SOURCE }),
            native.adoptWaiting({ mac: other, ip: "192.168.88.21" })
        ]);
        expect((await native.nativeView()).devices.map((one) => one.mac).sort()).toEqual(
            [MAC, other].sort()
        );
    });

    it("refuses a public address and says why a failed command failed", async () => {
        const shell = vi.fn(async () => ({ code: 1 }));
        await expect(
            native.adoptByAddress({ address: "8.8.8.8", username: "ubnt", password: "x" }, shell)
        ).rejects.toThrow();
        expect(shell).not.toHaveBeenCalled();
        await expect(
            native.adoptByAddress(
                { address: "192.168.88.20", username: "ubnt", password: "x" },
                shell
            )
        ).rejects.toMatchObject({ code: "adoptFailed" });
    });

    it("never builds a command from anything but checked shapes", () => {
        expect(() =>
            native.setAdoptCommand("http://1.2.3.4:80/inform; reboot", "0".repeat(32))
        ).toThrow();
        expect(() => native.setAdoptCommand("http://1.2.3.4:80/inform", "x".repeat(32))).toThrow();
    });
});

describe("the endpoint's guards", () => {
    it("answers garbage 400 and a flood 429", async () => {
        expect((await native.handleInform(Buffer.from("hello"), SOURCE)).status).toBe(400);
        let last = 0;
        for (let i = 0; i < 40; i += 1)
            last = (await native.handleInform(Buffer.alloc(0), "10.0.0.9")).status;
        expect(last).toBe(429);
    });
});

describe("spoofed waiting entries", () => {
    it("adopts only the address the operator confirmed", async () => {
        await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), SOURCE);
        // The same MAC now claimed from another LAN address after the dialog was shown.
        await native.handleInform(inform(pending, DEFAULT_KEY_HEX, false), "192.168.88.66");
        await expect(native.adoptWaiting({ mac: MAC, ip: SOURCE })).rejects.toMatchObject({
            code: "changed"
        });
        expect((await native.nativeView()).devices).toEqual([]);
    });

    it("refuses to adopt by an address off this server's segment", async () => {
        const shell = vi.fn(async () => ({ code: 0 }));
        await expect(
            native.adoptByAddress(
                { address: "192.168.50.20", username: "ubnt", password: "ubnt" },
                shell
            )
        ).rejects.toMatchObject({ code: "notSameNetwork" });
        expect(shell).not.toHaveBeenCalled();
    });
});
