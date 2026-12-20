/**
 * The watcher that keeps a service's NAS volumes attached, and says when it cannot.
 *
 * The case it exists for: a NAS came back on a new address, the share was mounted
 * again, and a service started days earlier kept the dead mount - running, serving,
 * and answering "Host is down" for every file on both its volumes, with nobody told.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const LOCAL = { id: "t-local", kind: "local", hostId: null, runtime: "compose", proxyNetwork: "p" };

const row = {
    id: "app-1",
    slug: "orphion",
    target: LOCAL,
    environment: { project: { ownerId: "owner-1", slug: "orphion" } },
    volumes: [
        {
            name: "secrets",
            mountPath: "/app/secrets",
            connectionId: "share-1",
            connection: { name: "Office NAS" }
        },
        {
            name: "uploads",
            mountPath: "/app/uploads",
            connectionId: "share-1",
            connection: { name: "Office NAS" }
        }
    ]
};

const DEAD = {
    code: 1,
    output: "ls: /app/secrets: Host is down\nls: /app/uploads: Host is down\n"
};
const FINE = { code: 0, output: "/app/secrets\n/app/uploads\n" };
const ON_SHARE = [
    "40 22 0:52 /p/secrets /app/secrets rw - cifs //nas/share rw",
    "41 22 0:52 /p/uploads /app/uploads rw - cifs //nas/share rw"
].join("\n");
const ON_DISK = [
    "40 22 8:1 /var/lib/x /app/secrets rw - ext4 /dev/sda1 rw",
    "41 22 8:1 /var/lib/y /app/uploads rw - ext4 /dev/sda1 rw"
].join("\n");

/** What `cat /proc/self/mountinfo` inside the service answers. */
let table = ON_SHARE;
/** What `ls` inside the service answers, one entry per call, the last repeating. */
let looks: Array<{ code: number; output: string } | Error> = [];
let mount: () => Promise<boolean> = async () => false;
let restartedByShare: string[] = [];
/** What the engine says the service's container is doing. */
let status = "running";

const ports = {
    ensureMount: vi.fn(() => mount()),
    runIn: vi.fn(async (_container: string, argv: readonly string[]) => {
        if (status !== "running") throw new Error("container is not running");
        if (argv[0] === "cat") return { code: 0, output: table };
        const next = looks.length > 1 ? looks.shift()! : looks[0]!;
        if (next instanceof Error) throw next;
        return next;
    }),
    inspect: vi.fn(async () => ({ State: { Status: status } })),
    container: vi.fn(async (_container: string, action: string) => {
        if (action === "stop") status = "exited";
        else status = "running";
    }),
    dispose: vi.fn(async () => undefined)
};
const notifyVolumeHealth = vi.fn(async () => undefined);
const openVolumeOutage = vi.fn(async (): Promise<"unreachable" | "detached" | null> => null);
const restartAppsOnShare = vi.fn(async () => restartedByShare);

vi.mock("@polaris/db", () => ({ prisma: { application: { findMany: vi.fn(async () => [row]) } } }));
let nativeMounts = true;
vi.mock("@polaris/config", () => ({ getCapabilities: () => ({ nativeMounts }) }));
vi.mock("@/lib/deploy/runtime", () => ({ getPorts: vi.fn(async () => ports) }));
vi.mock("@/lib/storage-service", () => ({
    resolveMountTarget: (id: string) => resolveMountTarget(id)
}));
vi.mock("@/lib/deploy-service", () => ({ restartAppsOnShare }));
vi.mock("@/lib/notifications/volume-events", () => ({ notifyVolumeHealth, openVolumeOutage }));
const resolveMountTarget = vi.fn(async (id: string): Promise<unknown> => ({
    id,
    kind: "smb",
    source: "//nas/share"
}));
const diagnoseShare = vi.fn(async (_host: string, _port: number): Promise<string | null> => null);
vi.mock("@/lib/storage/share-reach", async (original) => ({
    ...(await original<typeof import("@/lib/storage/share-reach")>()),
    diagnoseShare
}));

/** A fresh watcher, as a fresh process would have: nothing said yet. */
async function watcher() {
    vi.resetModules();
    return import("@/lib/deploy/volume-watch");
}

beforeEach(() => {
    vi.clearAllMocks();
    openVolumeOutage.mockResolvedValue(null);
    resolveMountTarget.mockImplementation(async (id: string) => ({
        id,
        kind: "smb",
        source: "//nas/share"
    }));
    looks = [FINE];
    table = ON_SHARE;
    mount = async () => false;
    restartedByShare = [];
    nativeMounts = true;
    status = "running";
});

describe("a service holding a dead mount", () => {
    it("is restarted onto the live share, and its owner is told", async () => {
        looks = [DEAD, FINE];
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(ports.container).toHaveBeenCalledWith(expect.stringContaining("orphion"), "restart");
        expect(notifyVolumeHealth).toHaveBeenCalledOnce();
        expect(notifyVolumeHealth).toHaveBeenCalledWith(
            { applicationId: "app-1", storage: "Office NAS", volumes: ["secrets", "uploads"] },
            "reconnected"
        );
    });

    it("is said to be down once when a restart does not bring the volumes back, and back when they are", async () => {
        looks = [DEAD];
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        await checkNasVolumes();
        expect(ports.container).toHaveBeenCalledOnce();
        expect(notifyVolumeHealth).toHaveBeenCalledOnce();
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "detached");

        looks = [FINE];
        await checkNasVolumes();
        expect(notifyVolumeHealth).toHaveBeenCalledTimes(2);
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "back");
    });
});

describe("a service writing to the machine's own disk instead of the share", () => {
    it("is restarted, and its owner told once when it stays off the share", async () => {
        table = ON_DISK;
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        await checkNasVolumes();
        expect(ports.container).toHaveBeenCalledOnce();
        expect(ports.container).toHaveBeenCalledWith(expect.stringContaining("orphion"), "restart");
        expect(notifyVolumeHealth).toHaveBeenCalledOnce();
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "detached");
    });

    it("is said reconnected when the restart puts it on the share", async () => {
        table = ON_DISK;
        ports.container.mockImplementationOnce(async () => {
            table = ON_SHARE;
        });
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(notifyVolumeHealth).toHaveBeenCalledOnce();
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "reconnected");
    });
});

describe("a share that does not answer", () => {
    it("is said once, without restarting the service onto nothing, and its return is said", async () => {
        mount = async () => {
            throw new Error("mounting //nas/share failed: Host is down");
        };
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        await checkNasVolumes();
        expect(ports.container).not.toHaveBeenCalled();
        expect(notifyVolumeHealth).toHaveBeenCalledOnce();
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "unreachable");

        mount = async () => false;
        await checkNasVolumes();
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "back");
    });

    it("says the NAS answers with its file sharing off, asking the SMB port of its host", async () => {
        mount = async () => {
            throw new Error("mounting //nas/share failed: Connection refused");
        };
        diagnoseShare.mockResolvedValueOnce("sharing-off");
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(diagnoseShare).toHaveBeenCalledWith("nas", 445);
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(
            expect.objectContaining({ cause: "sharing-off" }),
            "unreachable"
        );
    });

    it("mounted again restarts everybody bound to it, who is not told twice", async () => {
        mount = async () => true;
        restartedByShare = ["app-1"];
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(restartAppsOnShare).toHaveBeenCalledWith("share-1", null);
        // The share step said it already; the service answering after it is not news.
        expect(notifyVolumeHealth).not.toHaveBeenCalled();
    });

    it("mounted again by a deploy, after being said down, is not said back a second time", async () => {
        mount = async () => {
            throw new Error("mounting //nas/share failed: Host is down");
        };
        const { checkNasVolumes, forgetVolumeNotice } = await watcher();
        await checkNasVolumes();
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "unreachable");

        forgetVolumeNotice("app-1");
        mount = async () => false;
        await checkNasVolumes();
        expect(notifyVolumeHealth).toHaveBeenCalledOnce();
    });
});

describe("what does not count against a service", () => {
    it("is an image with no ls in it", async () => {
        looks = [{ code: 126, output: 'exec: "ls": executable file not found in $PATH' }];
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(ports.container).not.toHaveBeenCalled();
        expect(notifyVolumeHealth).not.toHaveBeenCalled();
    });

    it("is a container that is not running to be asked", async () => {
        looks = [new Error("container is not running")];
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(ports.container).not.toHaveBeenCalled();
        expect(notifyVolumeHealth).not.toHaveBeenCalled();
    });

    it("is an edition with no host daemon, which mounts nothing to watch", async () => {
        nativeMounts = false;
        mount = async () => {
            throw new Error("mount is only supported on Linux hosts");
        };
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(ports.ensureMount).not.toHaveBeenCalled();
        expect(notifyVolumeHealth).not.toHaveBeenCalled();
    });

    it("is a healthy service, which nothing is said about", async () => {
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        await checkNasVolumes();
        expect(notifyVolumeHealth).not.toHaveBeenCalled();
    });
});

describe("a NAS that answers, but is not the device its password belongs to", () => {
    /** What the whereabouts check throws when the device at the address renamed
     *  itself or was swapped: it answers, and it is refused the password. Taken
     *  from the module the fresh watcher loaded, so `instanceof` holds. */
    async function refuse() {
        const { DeviceNotConfirmed } = await import("@/lib/storage-whereabouts/follow");
        resolveMountTarget.mockRejectedValue(
            new DeviceNotConfirmed("refused", "different", "192.0.2.21", "UNAS-63F86E5350")
        );
    }

    it("is not said to be unreachable while the mount already made still reads", async () => {
        const { checkNasVolumes } = await watcher();
        await refuse();
        await checkNasVolumes();
        expect(diagnoseShare).not.toHaveBeenCalled();
        expect(notifyVolumeHealth).not.toHaveBeenCalled();
    });

    it("says the device now calls itself something else once the volumes stop reading", async () => {
        looks = [DEAD];
        const { checkNasVolumes } = await watcher();
        await refuse();
        await checkNasVolumes();
        await checkNasVolumes();
        expect(notifyVolumeHealth).toHaveBeenCalledOnce();
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(
            expect.objectContaining({ cause: "not-confirmed", device: "UNAS-63F86E5350" }),
            "unreachable"
        );
        // Nothing is restarted onto a share Polaris would not sign in to; it is held.
        expect(ports.container).toHaveBeenCalledOnce();
        expect(ports.container).toHaveBeenCalledWith(expect.stringContaining("orphion"), "stop");
    });

    it("holds a service the restart policy started on the machine's own disk", async () => {
        table = ON_DISK;
        const { checkNasVolumes } = await watcher();
        await refuse();
        await checkNasVolumes();
        expect(ports.container).toHaveBeenCalledWith(expect.stringContaining("orphion"), "stop");
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(
            expect.objectContaining({ cause: "not-confirmed" }),
            "unreachable"
        );
    });
});

describe("a service held while its share is missing", () => {
    const away = async () => {
        throw new Error("mounting //nas/share failed: Host is down");
    };

    it("is held when it runs on the machine's own disk, and started when the share is back", async () => {
        table = ON_DISK;
        mount = away;
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(ports.container).toHaveBeenCalledWith(expect.stringContaining("orphion"), "stop");
        expect(status).toBe("exited");

        table = ON_SHARE;
        mount = async () => false;
        await checkNasVolumes();
        expect(ports.container).toHaveBeenLastCalledWith(
            expect.stringContaining("orphion"),
            "start"
        );
        expect(status).toBe("running");
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "back");
    });

    it("is started from its state even when the outage was dismissed from the bell", async () => {
        status = "exited";
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(ports.container).toHaveBeenCalledWith(expect.stringContaining("orphion"), "start");
        expect(status).toBe("running");
    });

    it("is not said back while a start fails, and is tried again next pass", async () => {
        table = ON_DISK;
        mount = away;
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "unreachable");

        table = ON_SHARE;
        mount = async () => false;
        ports.container.mockImplementationOnce(async () => {
            throw new Error("daemon refused");
        });
        await checkNasVolumes();
        expect(notifyVolumeHealth).toHaveBeenCalledOnce();

        await checkNasVolumes();
        expect(status).toBe("running");
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "back");
    });

    it("is not held when a mount call fails while its own mount still reads", async () => {
        mount = async () => {
            throw new Error("the storage did not answer in time");
        };
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(ports.container).not.toHaveBeenCalled();
        expect(status).toBe("running");
    });
});

describe("a restart of the dashboard during an outage", () => {
    it("does not announce again what the bell already holds open, and still says its end", async () => {
        openVolumeOutage.mockResolvedValue("unreachable");
        mount = async () => {
            throw new Error("mounting //nas/share failed: Host is down");
        };
        const { checkNasVolumes } = await watcher();
        await checkNasVolumes();
        expect(openVolumeOutage).toHaveBeenCalledWith("app-1");
        expect(notifyVolumeHealth).not.toHaveBeenCalled();

        mount = async () => false;
        await checkNasVolumes();
        expect(notifyVolumeHealth).toHaveBeenCalledOnce();
        expect(notifyVolumeHealth).toHaveBeenLastCalledWith(expect.anything(), "back");
        // Read back once per service, not once per pass.
        expect(openVolumeOutage).toHaveBeenCalledOnce();
    });
});
