import { describe, expect, it } from "vitest";
import {
    GRACE_MS,
    selectSupersededImages,
    shaFamily,
    supersededBytes,
    type DfImageRecord
} from "@/lib/deploy/superseded-images";

const NOW = Date.UTC(2026, 11, 20) ;
const DAY = 86_400;
const dash = (sha: string) => `ghcr.io/fjrg2007/polaris-dashboard:${sha}`;
const image = (id: string, tags: string[], daysOld: number, size = 1000): DfImageRecord => ({
    id,
    tags,
    created: NOW / 1000 - daysOld * DAY,
    size
});
const ids = (list: { id: string }[]) => list.map((entry) => entry.id).sort();

describe("shaFamily", () => {
    it("takes a sha out of the tag or the repository path", () => {
        expect(shaFamily(dash("3f9c2ab"))).toBe("ghcr.io/fjrg2007/polaris-dashboard:<sha>");
        expect(shaFamily("ghcr.io/fjrg2007/polaris-hostd-3f9c2ab:latest")).toBe(
            "ghcr.io/fjrg2007/polaris-hostd-<sha>:latest"
        );
    });

    it("sees no sha in moving tags, digits-only runs or words", () => {
        expect(shaFamily(dash("latest"))).toBeNull();
        expect(shaFamily(dash("20261220"))).toBeNull();
        expect(shaFamily("ghcr.io/fjrg2007/polaris-dashboard:v1.2.3")).toBeNull();
        expect(shaFamily("ghcr.io/fjrg2007/polaris-decade-feedbed1:x")).not.toBeNull();
    });
});

describe("selecting superseded Polaris releases", () => {
    const releases = [
        image("a", [dash("aaaa111")], 1),
        image("b", [dash("bbbb222")], 5),
        image("c", [dash("cccc333")], 9),
        image("d", [dash("dddd444")], 12)
    ];

    it("keeps the newest two of a family and removes the older ones", () => {
        expect(ids(selectSupersededImages(releases, new Set(), NOW))).toEqual(["c", "d"]);
    });

    it("never takes an image a container is on, even an old one", () => {
        expect(ids(selectSupersededImages(releases, new Set(["d"]), NOW))).toEqual(["c"]);
    });

    it("never takes the running or the previous release even when only those exist", () => {
        expect(selectSupersededImages(releases.slice(0, 2), new Set(), NOW)).toEqual([]);
    });

    it("leaves a young image alone, whatever its rank", () => {
        const young = [...releases.slice(0, 2), image("n", [dash("eeee555")], 0.01), ...releases.slice(2)];
        // c and d rank below the two newest (n, a); n itself is inside the grace period.
        const chosen = ids(selectSupersededImages(young, new Set(), NOW, GRACE_MS));
        expect(chosen).toEqual(["b", "c", "d"]);
        expect(chosen).not.toContain("n");
    });

    it("never touches an image outside Polaris's namespace or one with a moving tag", () => {
        const foreign = [
            image("x1", ["nginx:3f9c2ab"], 30),
            image("x2", ["ghcr.io/someone/polaris-dashboard:3f9c2ab"], 30),
            image("x3", ["ghcr.io/fjrg2007/polaris-dashboard:latest"], 30),
            image("x4", [dash("ffff666"), "ghcr.io/fjrg2007/polaris-dashboard:latest"], 30),
            image("x5", ["registry.example/ghcr.io/fjrg2007/polaris-dashboard:3f9c2ab"], 30),
            image("x6", [], 30),
            image("x7", ["<none>:<none>"], 30)
        ];
        expect(selectSupersededImages([...foreign, ...releases], new Set(), NOW).map((e) => e.id).sort()).toEqual([
            "c",
            "d"
        ]);
    });

    it("groups by repository, so one image's releases never push out another's", () => {
        const host = (id: string, sha: string, days: number) =>
            image(id, [`ghcr.io/fjrg2007/polaris-hostd:${sha}`], days);
        const mixed = [...releases, host("h1", "1111aaa", 1), host("h2", "2222bbb", 20)];
        expect(ids(selectSupersededImages(mixed, new Set(), NOW))).toEqual(["c", "d"]);
    });

    it("treats an unreadable creation time as too young to touch", () => {
        const odd = [...releases, image("z", [dash("9999fff")], 0)].map((entry) =>
            entry.id === "z" ? { ...entry, created: 0 } : entry
        );
        expect(ids(selectSupersededImages(odd, new Set(), NOW))).not.toContain("z");
    });

    it("sums what it would give back, largest first", () => {
        const sized = [
            image("a", [dash("aaaa111")], 1),
            image("b", [dash("bbbb222")], 5),
            image("c", [dash("cccc333")], 9, 3000),
            image("d", [dash("dddd444")], 12, 2000)
        ];
        const chosen = selectSupersededImages(sized, new Set(), NOW);
        expect(chosen.map((entry) => entry.id)).toEqual(["c", "d"]);
        expect(supersededBytes(chosen)).toBe(5000);
    });
});
