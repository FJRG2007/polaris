/**
 * Network equipment, phase 4: the UniFi controller Polaris runs. The containers
 * it asks the host daemon for, DHCP option 43 on the router so access points on
 * other networks find it, and how the first-run setup is followed until the
 * controller is on the list. Replies are shaped as the community API docs show
 * them; no container is started and no hardware is involved.
 */

import * as fx from "./fixtures/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
const store = { slow: false };

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => {
        if (store.slow) await new Promise((resolve) => setTimeout(resolve, 5));
        return settings.get(key) ?? null;
    },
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
vi.mock("@/lib/host-address", () => ({ getHostLanIp: async () => "192.168.88.10" }));
vi.mock("@/lib/deploy/dial", () => ({ localDialHost: async () => "host.docker.internal" }));
const capabilities = { docker: true };
vi.mock("@polaris/config", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getCapabilities: () => capabilities
}));
const composed: string[] = [];
const daemon: {
    failure: Error | null;
    /** What a command run in the database container answers; refuses by default. */
    run: (container: string, argv: readonly string[]) => { code: number; output: string };
} = { failure: null, run: () => ({ code: 1, output: "" }) };
const ran: { container: string; argv: readonly string[] }[] = [];
vi.mock("@/lib/deploy/ports-hostd", () => ({
    HostdPorts: class {
        async composeUp(spec: { project: string }) {
            if (daemon.failure) throw daemon.failure;
            composed.push(`up:${spec.project}`);
        }
        async composeDown(project: string) {
            composed.push(`down:${project}`);
        }
        async runIn(container: string, argv: readonly string[]) {
            ran.push({ container, argv });
            return daemon.run(container, argv);
        }
        async dispose() {}
    }
}));

const controller = await import("@/lib/router/equipment/controller");
const { UnreachableError } = await import("@/lib/router/equipment/transport");
const { sha512Crypt } = await import("@/lib/router/equipment/sha-crypt");
const controllerService = await import("@/lib/router/equipment/controller-service");
const service = await import("@/lib/router/equipment/service");
const { desiredState, networkPlanSchema, option43 } =
    await import("@/lib/router/equipment/networks");
const { diff } = await import("@/lib/router/equipment/reconcile");

const SECRETS = { dbUser: "unifi", dbPassword: "a1b2c3", rootPassword: "d4e5f6" };
const CONTROL = /\p{Cc}/u;

beforeEach(() => {
    settings.clear();
    composed.length = 0;
    ran.length = 0;
    daemon.failure = null;
    daemon.run = () => ({ code: 1, output: "" });
    store.slow = false;
});

describe("the controller's containers", () => {
    const spec = controller.controllerSpec(SECRETS);

    it("pins the application and MongoDB 7.0 by digest", () => {
        const images = spec.services.map((one) => one.image);
        expect(images).toEqual([
            expect.stringMatching(/^mongo:7\.0\.\d+@sha256:[0-9a-f]{64}$/),
            expect.stringMatching(
                /^lscr\.io\/[a-z-]+\/unifi-network-application:[\d.]+@sha256:[0-9a-f]{64}$/
            )
        ]);
    });

    it("hands the database script over base64, with no control character anywhere the daemon checks", () => {
        for (const service of spec.services) {
            for (const [name, value] of Object.entries(service.env))
                expect(CONTROL.test(value), name).toBe(false);
            for (const part of [...(service.command ?? []), ...(service.entrypoint ?? [])])
                expect(CONTROL.test(part)).toBe(false);
        }
        const db = spec.services.find((one) => one.name === controller.DATABASE_SERVICE)!;
        const script = Buffer.from(db.env.POLARIS_INIT_SCRIPT!, "base64").toString("utf8");
        expect(script).toContain("createUser");
        expect(script).toContain(JSON.stringify("a1b2c3"));
        expect(script).toContain('"db":"unifi_stat"');
        expect(db.command?.[0]).toContain("/docker-entrypoint-initdb.d/");
    });

    it("gives the application the database it starts beside, and publishes what access points need", () => {
        const app = spec.services.find((one) => one.name === controller.CONTROLLER_SERVICE)!;
        expect(app.env).toMatchObject({
            MONGO_HOST: controller.DATABASE_SERVICE,
            MONGO_USER: "unifi",
            MONGO_PASS: "a1b2c3"
        });
        expect(app.ports).toEqual(
            expect.arrayContaining([
                { host: 8443, container: 8443 },
                { host: 8080, container: 8080 },
                { host: 3478, container: 3478, protocol: "udp" },
                { host: 10001, container: 10001, protocol: "udp" }
            ])
        );
        expect(spec.project).toBe("polaris-unifi");
    });
});

describe("DHCP option 43", () => {
    it("is 0x0104 followed by the controller's IPv4 address", () => {
        expect(option43("192.168.88.10")).toBe("0x0104c0a8580a");
        expect(option43("10.0.0.1")).toBe("0x01040a000001");
        expect(option43("fd00::1")).toBeNull();
    });

    const plan = networkPlanSchema.parse({
        bridge: "bridge",
        trunkPorts: [],
        networks: [
            {
                id: "trust1",
                name: "Home",
                vlan: 10,
                cidr: "10.10.0.0/24",
                gateway: "10.10.0.1",
                dhcp: true,
                role: "trusted",
                internet: true,
                accessPorts: [],
                wifi: null
            },
            {
                id: "iot1",
                name: "Things",
                vlan: 30,
                cidr: "10.30.0.0/24",
                gateway: "10.30.0.1",
                dhcp: true,
                role: "iot",
                internet: false,
                accessPorts: [],
                wifi: null
            },
            {
                id: "guest1",
                name: "Guests",
                vlan: 40,
                cidr: "10.40.0.0/24",
                gateway: "10.40.0.1",
                dhcp: true,
                role: "guest",
                internet: true,
                accessPorts: [],
                wifi: null
            }
        ]
    });

    it("goes to every network but the guest one, and to none without a controller", () => {
        const withController = desiredState(plan, {
            polarisAddress: "192.168.88.10",
            hasLanList: true,
            controllerAddress: "192.168.88.10"
        });
        const option = withController.owned.filter((one) => one.menu === "/ip/dhcp-server/option");
        expect(option).toEqual([
            {
                menu: "/ip/dhcp-server/option",
                key: "unifi:option",
                fields: { name: "polaris-unifi", code: "43", value: "0x0104c0a8580a" }
            }
        ]);
        const networks = withController.owned.filter(
            (one) => one.menu === "/ip/dhcp-server/network"
        );
        expect(networks.map((one) => one.fields["dhcp-option"])).toEqual([
            "polaris-unifi",
            "polaris-unifi",
            ""
        ]);
        expect(withController.menus.indexOf("/ip/dhcp-server/option")).toBeLessThan(
            withController.menus.indexOf("/ip/dhcp-server/network")
        );

        const without = desiredState(plan, { polarisAddress: "192.168.88.10", hasLanList: true });
        expect(without.owned.some((one) => one.menu === "/ip/dhcp-server/option")).toBe(false);
        expect(
            without.owned
                .filter((one) => one.menu === "/ip/dhcp-server/network")
                .every((one) => one.fields["dhcp-option"] === "")
        ).toBe(true);
    });

    it("lets an access point on the IoT network inform a controller elsewhere on the LAN", () => {
        const elsewhere = desiredState(plan, {
            polarisAddress: "192.168.88.10",
            hasLanList: true,
            controllerAddress: "192.168.88.20"
        });
        const inform = elsewhere.owned.filter(
            (one) => one.key === "fw:iot1:inform" || one.key === "fw:iot1:stun"
        );
        expect(
            inform.map((one) => [
                one.fields["dst-address"],
                one.fields.protocol,
                one.fields["dst-port"]
            ])
        ).toEqual([
            ["192.168.88.20", "tcp", "8080"],
            ["192.168.88.20", "udp", "3478"]
        ]);
        const here = desiredState(plan, {
            polarisAddress: "192.168.88.10",
            hasLanList: true,
            controllerAddress: "192.168.88.10"
        });
        expect(here.owned.some((one) => one.key === "fw:iot1:inform")).toBe(false);
    });

    it("leaves a network the router reports without options alone when none is wanted", () => {
        const desired = desiredState(plan, { polarisAddress: "192.168.88.10", hasLanList: true });
        const current = new Map(
            desired.menus.map((menu) => [
                menu,
                desired.owned
                    .filter((one) => one.menu === menu)
                    .map((one, index) => {
                        const fields = Object.fromEntries(
                            Object.entries(one.fields).filter(([, value]) => value !== "")
                        );
                        return { ".id": `*${index + 1}`, ...fields, comment: `polaris:${one.key}` };
                    })
            ])
        );
        const sets = diff({ ...desired, foreign: [] }, current).filter(
            (op) => op.menu === "/ip/dhcp-server/network"
        );
        expect(sets).toEqual([]);
    });
});

describe("the inform host", () => {
    const SECTIONS = [
        {
            _id: "5f0000000000000000000001",
            key: "super_identity",
            hostname: "unifi",
            name: "UniFi"
        },
        {
            _id: "5f0000000000000000000002",
            key: "super_mgmt",
            override_inform_host: false,
            autobackup_enabled: true
        },
        { _id: "5f0000000000000000000003", key: "mgmt", led_enabled: true }
    ];

    it("sets this machine's address and turns the override on, keeping every other field", () => {
        expect(controller.informHostChanges(SECTIONS, "192.168.88.10")).toEqual([
            {
                key: "super_identity",
                id: "5f0000000000000000000001",
                body: { ...SECTIONS[0], hostname: "192.168.88.10" }
            },
            {
                key: "super_mgmt",
                id: "5f0000000000000000000002",
                body: { ...SECTIONS[1], override_inform_host: true }
            }
        ]);
    });

    it("changes nothing once both hold", () => {
        const done = [
            { ...SECTIONS[0], hostname: "192.168.88.10" },
            { ...SECTIONS[1], override_inform_host: true }
        ];
        expect(controller.informHostChanges(done, "192.168.88.10")).toEqual([]);
    });
});

describe("running the controller", () => {
    const status = (up: boolean) =>
        fx.on("GET", "/status", {
            body: { meta: { rc: "ok", up, server_version: "10.0.0" }, data: [] }
        });
    const setupRoutes = [
        fx.on("POST", "/api/set/setting/super_identity", { body: fx.enveloped([]) }),
        fx.on("POST", "/api/set/setting/locale", { body: fx.enveloped([]) }),
        fx.on("POST", "/api/cmd/system", { body: fx.enveloped([]) })
    ];
    const settingsReply = fx.on("GET", "/get/setting", {
        body: fx.enveloped([
            { _id: "5f0000000000000000000001", key: "super_identity", hostname: "unifi" },
            { _id: "5f0000000000000000000002", key: "super_mgmt", override_inform_host: false }
        ])
    });

    it("starts the containers, waits through setup, and lists the controller once its account signs in", async () => {
        await controllerService.startController();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(composed).toEqual(["up:polaris-unifi"]);
        expect(await controllerService.unifiControllerWanted()).toBe(true);
        expect(await controllerService.controllerAddress()).toBe("192.168.88.10");

        const booting = fx.replay(status(false));
        expect((await controllerService.controllerView(booting)).phase).toBe("starting");

        const wizard = fx.replay(
            status(true),
            fx.on("POST", "/api/login", {
                status: 400,
                body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] }
            })
        );
        const setup = await controllerService.controllerView(wizard);
        expect(setup.phase).toBe("setup");
        expect(setup.username).toBe("polaris");
        expect(setup.password).toMatch(/^[0-9a-f]{36}$/);
        expect(setup.lanAddress).toBe("192.168.88.10");

        const signedIn = fx.replay(
            status(true),
            fx.on("POST", "/api/login", {
                body: fx.enveloped([]),
                cookies: ["unifises=abc; Path=/", "csrf_token=tok; Path=/"]
            }),
            fx.on("GET", "/api/self/sites", { body: fx.enveloped([{ name: "default" }]) }),
            settingsReply,
            ...setupRoutes,
            fx.on("POST", "/set/setting/super_identity/5f0000000000000000000001", {
                body: fx.enveloped([])
            }),
            fx.on("POST", "/set/setting/super_mgmt/5f0000000000000000000002", {
                body: fx.enveloped([])
            })
        );
        const ready = await controllerService.controllerView(signedIn);
        expect(ready.phase).toBe("ready");
        expect(ready.password).toBeNull();
        const posted = signedIn.sent.filter((one) =>
            one.url.includes("/api/s/default/set/setting/")
        );
        expect(posted.map((one) => JSON.parse(one.body!))).toEqual([
            expect.objectContaining({ hostname: "192.168.88.10" }),
            expect.objectContaining({ override_inform_host: true })
        ]);
        const listed = await service.listEquipment();
        expect(listed).toEqual([
            expect.objectContaining({
                kind: "unifi",
                managed: true,
                host: "192.168.88.10",
                port: 8443
            })
        ]);
        expect(JSON.stringify(listed)).not.toContain(setup.password!);

        await controllerService.removeAnyEquipment(listed[0]!.id);
        expect(composed).toEqual(["up:polaris-unifi", "down:polaris-unifi"]);
        expect(await service.listEquipment()).toEqual([]);
        expect(await controllerService.unifiControllerWanted()).toBe(false);
        expect((await controllerService.controllerView()).phase).toBe("off");
    });

    /**
     * A controller still on its setup page: a sign-in works once `add-default-admin`
     * was sent, unless the account belongs to someone else (`foreign`, past its
     * wizard so it asks for a sign-in) or the controller turned it down (`turnedDown`).
     */
    const freshController = (
        opts: { exists?: boolean; foreign?: boolean; turnedDown?: boolean } = {}
    ) => {
        const world = { open: false, failAt: null as string | null };
        const refusal = {
            status: 400,
            body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] }
        };
        const loginRequired = {
            status: 401,
            body: { meta: { rc: "error", msg: "api.err.LoginRequired" }, data: [] }
        };
        const transport = fx.replay(
            status(true),
            (request) => {
                if (!request.url.endsWith("/api/cmd/sitemgr")) return undefined;
                world.open = opts.foreign !== true && opts.turnedDown !== true;
                if (opts.foreign) return loginRequired;
                return opts.exists || opts.turnedDown ? refusal : { body: fx.enveloped([]) };
            },
            (request) =>
                request.url.endsWith("/api/login")
                    ? world.open
                        ? {
                              body: fx.enveloped([]),
                              cookies: ["unifises=abc; Path=/", "csrf_token=tok; Path=/"]
                          }
                        : refusal
                    : undefined,
            (request) => (world.failAt && request.url.endsWith(world.failAt) ? refusal : undefined),
            fx.on("GET", "/api/self/sites", { body: fx.enveloped([{ name: "default" }]) }),
            settingsReply,
            ...setupRoutes,
            fx.on("POST", "/set/setting/super_identity/5f0000000000000000000001", {
                body: fx.enveloped([])
            }),
            fx.on("POST", "/set/setting/super_mgmt/5f0000000000000000000002", {
                body: fx.enveloped([])
            })
        );
        return Object.assign(transport, { world });
    };
    const bodiesTo = (transport: ReturnType<typeof fx.replay>, suffix: string) =>
        transport.sent
            .filter((one) => one.url.endsWith(suffix))
            .map((one) => JSON.parse(one.body!) as Record<string, unknown>);
    const started = async () => {
        await controllerService.startController();
        await new Promise((resolve) => setTimeout(resolve, 0));
        return (await controllerService.controllerPassword())!.password;
    };

    it("finishes the first-run setup itself and goes straight to ready", async () => {
        const password = await started();
        const transport = freshController();
        const view = await controllerService.controllerView(transport);
        expect(view.phase).toBe("ready");
        expect(view.password).toBeNull();
        expect(bodiesTo(transport, "/api/cmd/sitemgr")).toEqual([
            {
                cmd: "add-default-admin",
                name: "polaris",
                email: "polaris@localhost",
                x_password: password
            }
        ]);
        expect(bodiesTo(transport, "/api/set/setting/super_identity")).toEqual([
            { name: "Polaris" }
        ]);
        expect(bodiesTo(transport, "/api/cmd/system")).toEqual([{ cmd: "set-installed" }]);
        expect(transport.sent.some((one) => one.url.includes("cloudaccess"))).toBe(false);
        const paths = transport.sent.map((one) => new URL(one.url).pathname);
        expect(paths.indexOf("/api/cmd/system")).toBeGreaterThan(
            paths.indexOf("/api/set/setting/super_identity")
        );
        expect(await service.listEquipment()).toHaveLength(1);
    });

    it("resumes after a step fails, without making a second administrator", async () => {
        await started();
        const transport = freshController();
        transport.world.failAt = "/api/set/setting/super_identity";
        const first = await controllerService.controllerView(transport);
        expect(first.phase).toBe("setup");
        expect(first.setupFailure).toBe("refused");
        expect(first.password).not.toBeNull();
        expect(bodiesTo(transport, "/api/cmd/system")).toEqual([]);

        transport.world.failAt = null;
        const resumed = await controllerService.controllerView(transport);
        expect(resumed.phase).toBe("ready");
        expect(bodiesTo(transport, "/api/cmd/sitemgr")).toHaveLength(1);
        expect(bodiesTo(transport, "/api/cmd/system")).toEqual([{ cmd: "set-installed" }]);
    });

    it("signs in with the stored account when the controller says an administrator exists", async () => {
        await started();
        const transport = freshController({ exists: true });
        expect((await controllerService.controllerView(transport)).phase).toBe("ready");
        expect(bodiesTo(transport, "/api/cmd/sitemgr")).toHaveLength(1);
        expect(bodiesTo(transport, "/api/cmd/system")).toEqual([{ cmd: "set-installed" }]);
    });

    it("falls back to the manual steps, with a reason, when the administrator is someone else's", async () => {
        await started();
        const transport = freshController({ foreign: true });
        const view = await controllerService.controllerView(transport);
        expect(view.phase).toBe("setup");
        expect(view.setupFailure).toBe("signIn");
        expect(view.password).not.toBeNull();
        expect(bodiesTo(transport, "/api/cmd/system")).toEqual([]);
    });

    it("says the controller turned the administrator down, not that another one exists", async () => {
        await started();
        const view = await controllerService.controllerView(freshController({ turnedDown: true }));
        expect(view.phase).toBe("setup");
        expect(view.setupFailure).toBe("refused");
    });

    it("waits before trying a setup that could not sign in again", async () => {
        await started();
        const transport = freshController({ foreign: true });
        expect((await controllerService.controllerView(transport)).setupFailure).toBe("signIn");
        const again = await controllerService.controllerView(transport);
        expect(again.phase).toBe("setup");
        expect(again.setupFailure).toBe("signIn");
        expect(bodiesTo(transport, "/api/cmd/sitemgr")).toHaveLength(1);
    });

    it("finishes the setup for a controller started before Polaris did it", async () => {
        await started();
        const key = controllerService.CONTROLLER_KEY;
        const { setupFinished: _dropped, ...older } = JSON.parse(settings.get(key)!) as Record<
            string,
            unknown
        >;
        settings.set(key, JSON.stringify(older));
        const transport = freshController();
        expect((await controllerService.controllerView(transport)).phase).toBe("ready");
        expect(bodiesTo(transport, "/api/cmd/sitemgr")).toHaveLength(1);
        expect(bodiesTo(transport, "/api/cmd/system")).toEqual([{ cmd: "set-installed" }]);
    });

    it("leaves an older controller whose account already signs in as it is", async () => {
        await started();
        const key = controllerService.CONTROLLER_KEY;
        const { setupFinished: _dropped, ...older } = JSON.parse(settings.get(key)!) as Record<
            string,
            unknown
        >;
        settings.set(key, JSON.stringify(older));
        const transport = freshController();
        transport.world.open = true;
        expect((await controllerService.controllerView(transport)).phase).toBe("ready");
        expect(bodiesTo(transport, "/api/cmd/sitemgr")).toEqual([]);
        expect(bodiesTo(transport, "/api/cmd/system")).toEqual([]);
    });

    /** The database container, answering as a MongoDB that takes the script. */
    const takesTheAccount = (transport: ReturnType<typeof freshController>) => {
        daemon.run = () => {
            transport.world.open = true;
            return { code: 0, output: "POLARIS_ADMIN_DONE\n" };
        };
    };
    const scriptRun = () => ran[0]!.argv[4]!;

    it("writes its own administrator into the database when someone else finished the setup, then hands over", async () => {
        const password = await started();
        const transport = freshController({ foreign: true });
        takesTheAccount(transport);
        const view = await controllerService.controllerView(transport);
        expect(view.phase).toBe("ready");
        expect(view.password).toBeNull();
        expect(ran).toHaveLength(1);
        expect(ran[0]!.container).toBe("polaris-unifi-db");
        const { argv } = ran[0]!;
        // The password never travels in the command; the script is one argument,
        // read by `sh` as "$1", and holds the hash and the shape the controller reads.
        expect(argv.slice(0, 2)).toEqual(["sh", "-c"]);
        expect(argv.join("\n")).not.toContain(password);
        expect(argv[2]).toContain('"$MONGO_INITDB_ROOT_PASSWORD"');
        const hash = /"(\$6\$[^"]+)"/.exec(scriptRun())![1]!;
        expect(hash).toBe(sha512Crypt(password, hash.split("$")[2]!));
        expect(scriptRun()).toContain("db.privilege.updateOne");
        expect(scriptRun()).toContain('role: "admin"');
        // The wizard the other administrator finished is not run again.
        expect(bodiesTo(transport, "/api/cmd/system")).toEqual([]);
        expect(JSON.parse(settings.get(controllerService.CONTROLLER_KEY)!)).toMatchObject({
            setupFinished: true,
            equipmentId: expect.any(String)
        });
        expect(await service.listEquipment()).toEqual([
            expect.objectContaining({ kind: "unifi", managed: true, username: "polaris" })
        ]);
    });

    it("repairs its account when the stored password no longer signs in", async () => {
        await started();
        const key = controllerService.CONTROLLER_KEY;
        settings.set(
            key,
            JSON.stringify({ ...JSON.parse(settings.get(key)!), setupFinished: true })
        );
        const transport = freshController({ foreign: true });
        takesTheAccount(transport);
        expect((await controllerService.controllerView(transport)).phase).toBe("ready");
        expect(ran).toHaveLength(1);
        expect(bodiesTo(transport, "/api/cmd/sitemgr")).toEqual([]);
    });

    it("only ever writes the account named polaris", async () => {
        await started();
        const transport = freshController({ foreign: true });
        takesTheAccount(transport);
        await controllerService.controllerView(transport);
        expect(scriptRun()).toContain('const name = "polaris";');
        expect(scriptRun()).toContain("db.admin.findOneAndUpdate(");
        expect(scriptRun()).toContain("{ name: name }");
        expect(scriptRun()).toContain("upsert: true");
        expect(scriptRun()).not.toContain("insertOne");
        expect(scriptRun()).not.toMatch(/deleteMany|deleteOne|drop\(|remove\(/);
    });

    it("names the address when the controller stops answering during setup", async () => {
        await started();
        const inner = freshController();
        let logins = 0;
        const transport: typeof inner = Object.assign(
            async (request: Parameters<typeof inner>[0]) => {
                if (request.url.endsWith("/api/login") && ++logins > 1)
                    throw new UnreachableError(new Error("connect ECONNREFUSED"));
                return inner(request);
            },
            { sent: inner.sent, world: inner.world }
        ) as typeof inner;
        const view = await controllerService.controllerView(transport);
        expect(view.phase).toBe("setup");
        expect(view.setupFailure).toBe("unreachable");
        expect(view.dialed).toBe("192.168.88.10:8443");
    });

    it("says so when a controller started long ago still does not answer, and not while it boots", async () => {
        await started();
        const key = controllerService.CONTROLLER_KEY;
        const silent = async () => {
            throw new UnreachableError(new Error("connect ETIMEDOUT"));
        };
        const booting = await controllerService.controllerView(silent as never);
        expect(booting.phase).toBe("starting");
        expect(booting.setupFailure).toBeNull();
        const long = new Date(Date.now() - 11 * 60_000).toISOString();
        settings.set(key, JSON.stringify({ ...JSON.parse(settings.get(key)!), startedAt: long }));
        const stuck = await controllerService.controllerView(silent as never);
        expect(stuck.phase).toBe("starting");
        expect(stuck.setupFailure).toBe("unreachable");
        expect(stuck.dialed).toBe("192.168.88.10:8443");
    });

    it("times a stall from the last answer, not from the first start", async () => {
        await started();
        const key = controllerService.CONTROLLER_KEY;
        const long = new Date(Date.now() - 11 * 60_000).toISOString();
        settings.set(key, JSON.stringify({ ...JSON.parse(settings.get(key)!), startedAt: long }));
        const inner = freshController();
        let silent = false;
        const transport = Object.assign(
            async (request: Parameters<typeof inner>[0]) => {
                if (silent) throw new UnreachableError(new Error("connect ECONNREFUSED"));
                if (request.url.endsWith("/api/login"))
                    return { status: 500, cookies: [], header: () => null, text: "{}" };
                return inner(request);
            },
            { sent: inner.sent, world: inner.world }
        ) as typeof inner;
        const erroring = await controllerService.controllerView(transport);
        expect(erroring.phase).toBe("starting");
        expect(erroring.setupFailure).toBeNull();
        silent = true;
        const restarting = await controllerService.controllerView(transport);
        expect(restarting.phase).toBe("starting");
        expect(restarting.setupFailure).toBeNull();
    });

    it("writes the account once when several views ask at the same time", async () => {
        await started();
        const transport = freshController({ foreign: true });
        takesTheAccount(transport);
        store.slow = true;
        const views = await Promise.all([
            controllerService.controllerView(transport),
            controllerService.controllerView(transport),
            controllerService.controllerView(transport)
        ]);
        expect(views.map((one) => one.phase)).toEqual(["ready", "ready", "ready"]);
        expect(ran).toHaveLength(1);
    });

    it("does not try the database again for a minute after it failed", async () => {
        await started();
        const transport = freshController({ foreign: true });
        expect((await controllerService.controllerView(transport)).setupFailure).toBe("signIn");
        expect((await controllerService.controllerView(transport)).setupFailure).toBe("signIn");
        expect(ran).toHaveLength(1);
    });

    it("leaves a controller set up by hand alone when its account cannot be written", async () => {
        await started();
        const key = controllerService.CONTROLLER_KEY;
        settings.set(
            key,
            JSON.stringify({ ...JSON.parse(settings.get(key)!), setupFinished: true })
        );
        const transport = freshController({ foreign: true });
        const view = await controllerService.controllerView(transport);
        expect(view.phase).toBe("setup");
        expect(view.setupFailure).toBe("signIn");
        expect(bodiesTo(transport, "/api/cmd/sitemgr")).toEqual([]);
        expect(bodiesTo(transport, "/api/cmd/system")).toEqual([]);
    });

    it("keeps its secrets for the data that stays, so running it again needs no new setup", async () => {
        await controllerService.startController();
        const first = await controllerService.controllerPassword();
        await controllerService.stopController();
        await controllerService.startController();
        expect(await controllerService.controllerPassword()).toEqual(first);
    });

    it("refuses to start where no container can run, and says so before anyone clicks", async () => {
        capabilities.docker = false;
        try {
            expect((await controllerService.controllerView()).canRun).toBe(false);
            await expect(controllerService.startController()).rejects.toMatchObject({
                code: "noDaemon"
            });
            expect(composed).toEqual([]);
        } finally {
            capabilities.docker = true;
        }
    });

    const signsIn = () =>
        fx.replay(
            status(true),
            fx.on("POST", "/api/login", {
                body: fx.enveloped([]),
                cookies: ["unifises=abc; Path=/", "csrf_token=tok; Path=/"]
            }),
            fx.on("GET", "/api/self/sites", { body: fx.enveloped([{ name: "default" }]) }),
            settingsReply,
            ...setupRoutes,
            fx.on("POST", "/set/setting/super_identity/5f0000000000000000000001", {
                body: fx.enveloped([])
            }),
            fx.on("POST", "/set/setting/super_mgmt/5f0000000000000000000002", {
                body: fx.enveloped([])
            })
        );

    it("lists the controller once when two views reach its first sign-in together", async () => {
        await controllerService.startController();
        await new Promise((resolve) => setTimeout(resolve, 0));
        store.slow = true;
        const views = await Promise.all([
            controllerService.controllerView(signsIn()),
            controllerService.controllerView(signsIn())
        ]);
        expect(views.map((one) => one.phase)).toEqual(["ready", "ready"]);
        const listed = await service.listEquipment();
        expect(listed).toHaveLength(1);
        expect(views.map((one) => one.equipmentId)).toEqual([listed[0]!.id, listed[0]!.id]);
    });

    it("keeps an entry this version cannot read when the controller joins the list", async () => {
        const unknown = { id: "future-1", kind: "someday", sealedPassword: "sealed:eA==" };
        settings.set(service.EQUIPMENT_KEY, JSON.stringify([unknown]));
        await controllerService.startController();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect((await controllerService.controllerView(signsIn())).phase).toBe("ready");
        const kept = JSON.parse(settings.get(service.EQUIPMENT_KEY)!) as { id: string }[];
        expect(kept[0]).toEqual(unknown);
        expect(kept).toHaveLength(2);
    });

    it("says to try again when the host service is away, not that this edition cannot run it", async () => {
        daemon.failure = new Error("connect ECONNREFUSED /run/polaris/hostd.sock");
        await controllerService.startController();
        await new Promise((resolve) => setTimeout(resolve, 0));
        const view = await controllerService.controllerView();
        expect(view.phase).toBe("failed");
        expect(view.failure).toBe("daemonAway");
    });

    it("says this edition cannot run it when the host service has no deploy runtime", async () => {
        daemon.failure = new Error("the daemon returned HTTP 501");
        await controllerService.startController();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect((await controllerService.controllerView()).failure).toBe("noDaemon");
    });

    it("refuses a second controller while one runs", async () => {
        await controllerService.startController();
        await expect(controllerService.startController()).rejects.toMatchObject({
            code: "controllerRunning"
        });
    });
});
