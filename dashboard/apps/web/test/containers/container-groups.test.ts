/** A container and what runs inside its network are one service, not two. */

import { describe, expect, it } from "vitest";
import {
    DEFAULT_LIST_QUERY,
    opensByItself,
    queryContainers
} from "../../src/app/(app)/apps/containers/container-list";
import {
    downPart,
    groupContainers,
    helperKind,
    isNetworkHolder,
    sumReadings,
    reopenFailed,
    sumRunning
} from "../../src/app/(app)/apps/containers/container-groups";

function row(name: string, image: string, networkMode?: string, state = "running") {
    return {
        id: `${name}-0123456789abcdef`,
        name,
        image,
        networkMode,
        state,
        cpuPercent: 1,
        memUsage: 1
    };
}

const shape = (rows: ReturnType<typeof row>[]) =>
    groupContainers(rows).map((group) => [
        group.main.name,
        group.helpers.map((helper) => helper.name),
        group.orphan
    ]);

describe("groupContainers", () => {
    it("pairs by the namespace the engine reports, whatever the names say", () => {
        const app = row("camera", "relay:1", "polaris-proxy");
        const wg = row("wg-nat-ab12", "busybox:1.37.0", "bridge");
        const rows = [
            row("anything", "alpine/socat", `container:${app.id}`),
            app,
            wg,
            row("tunnel", "ghcr.io/x/service-tunnel", `container:${wg.name}`)
        ];
        expect(shape(rows)).toEqual([
            ["camera", ["anything"], null],
            ["wg-nat-ab12", ["tunnel"], null]
        ]);
        const [camera, holder] = groupContainers(rows);
        expect(helperKind(camera!.helpers[0]!)).toBe("forwarder");
        expect(isNetworkHolder(camera!)).toBe(false);
        expect(isNetworkHolder(holder!)).toBe(true);
    });

    it("reads the names only when there is no network mode", () => {
        expect(
            shape([
                row("plan", "app"),
                row("plan-p80", "alpine/socat"),
                row("wg-nat-ab12", "busybox"),
                row("wg-nat-ab12-wg", "tunnel")
            ])
        ).toEqual([
            ["plan", ["plan-p80"], null],
            ["wg-nat-ab12", ["wg-nat-ab12-wg"], null]
        ]);
        // A container with a network of its own is nobody's helper.
        expect(shape([row("plan", "app"), row("plan-p80", "alpine/socat", "bridge")])).toHaveLength(
            2
        );
    });

    it("keeps a helper whose container is gone, and says so", () => {
        expect(shape([row("old-p80", "alpine/socat", "container:feedfacefeed")])).toEqual([
            ["old-p80", [], "forwarder"]
        ]);
    });
});

describe("a service as one line", () => {
    it("names the part that is down, the main one first", () => {
        const down = (main: string, helper: string) =>
            downPart(
                groupContainers([
                    row("b", "app", undefined, main),
                    row("b-p80", "alpine/socat", "container:b", helper)
                ])[0]!
            )?.name ?? null;
        expect(down("running", "running")).toBeNull();
        expect(down("running", "exited")).toBe("b-p80");
        expect(down("exited", "exited")).toBe("b");
    });

    it("adds up what has been read, and says when nothing has", () => {
        expect(sumReadings([0.1, null, 0.2])).toBe(0.3);
        expect(sumReadings([null, null])).toBeNull();
    });
});

describe("opensByItself", () => {
    const service = (main = "running", helper = "running") =>
        groupContainers([
            row("plan", "app", undefined, main),
            row("plan-p80", "alpine/socat", "container:plan", helper)
        ])[0]!;
    const all = { q: "", owner: "all", state: "all" } as const;

    it("shows a helper found by its name or its image", () => {
        expect(opensByItself(service(), { ...all, q: "p80" })).toBe(true);
        expect(opensByItself(service(), { ...all, q: "socat" })).toBe(true);
        expect(opensByItself(service(), { ...all, q: "app" })).toBe(false);
    });

    it("shows the helper a state filter listed the service for", () => {
        expect(opensByItself(service("exited"), { ...all, state: "running" })).toBe(true);
        expect(opensByItself(service(), { ...all, state: "running" })).toBe(false);
    });

    it("stays closed with nothing asked, unless a helper is down", () => {
        expect(opensByItself(service(), all)).toBe(false);
        expect(opensByItself(service("running", "exited"), all)).toBe(true);
    });
});

describe("queryContainers over services", () => {
    const rows = [
        row("b", "app"),
        row("b-p80", "alpine/socat", "container:b", "exited"),
        row("a", "app")
    ];

    it("counts and cuts by service, keeping helpers with theirs", () => {
        const page = queryContainers(rows, { ...DEFAULT_LIST_QUERY, limit: 2 });
        expect(page.matched).toBe(2);
        expect(page.rows.map((one) => one.name)).toEqual(["a", "b", "b-p80"]);
    });

    it("lists a service when only its helper matches", () => {
        const page = queryContainers(rows, { ...DEFAULT_LIST_QUERY, state: "stopped" });
        expect(page.rows.map((one) => one.name)).toEqual(["b", "b-p80"]);
    });
});

describe("a service's readings and choices", () => {
    const rows = [
        { id: "aaaaaaaaaaaa1", name: "web", image: "app", state: "running" },
        {
            id: "bbbbbbbbbbbb1",
            name: "web-p80",
            image: "alpine/socat",
            networkMode: "container:aaaaaaaaaaaa1",
            state: "exited"
        }
    ];

    it("finds the parent by id before a container named like it", () => {
        const impostor = { id: "c1", name: "aaaaaaaaaaaa1", image: "app", state: "running" };
        const [first] = groupContainers([...rows, impostor]);
        expect(first?.helpers.map((row) => row.name)).toEqual(["web-p80"]);
    });

    it("has no total while a running part has no reading", () => {
        const read = (part: { cpu: number | null }) => part.cpu;
        const parts = [
            { state: "running", cpu: 4 },
            { state: "running", cpu: null }
        ];
        expect(sumRunning(parts, read)).toBeNull();
        expect(sumRunning([parts[0]!, { state: "exited", cpu: null }], read)).toBe(4);
    });

    it("reopens a closed service only when a helper newly stops", () => {
        const closed = { aaaaaaaaaaaa1: false };
        const first = reopenFailed(closed, groupContainers(rows), new Set());
        expect(first.opened).toEqual({});
        expect(reopenFailed(closed, groupContainers(rows), first.down).opened).toBe(closed);
    });
});
