import { describe, expect, it } from "vitest";
import {
    BETTER_AFTER,
    CI_MODES,
    ciModeFor,
    ciPreference,
    HEALTHY,
    observeActions,
    readStatusFeed,
    strandedRun,
    unservedByGithub,
    UNSERVED_AFTER_MS,
    type ActionsHealth,
    type ActionsLevel,
    type QueuedJob
} from "../src/index.js";

const feed = (status: string) => ({
    components: [{ name: "Actions", status, updated_at: "2027-01-01T00:00:00Z" }]
});

const seen = (health: ActionsHealth, level: ActionsLevel | null, times: number, unserved = false) => {
    let held = health;
    for (let at = 0; at < times; at++) held = observeActions(held, { feed: level, unserved }, at);
    return held;
};

const job = (over: Partial<QueuedJob> = {}): QueuedJob => ({
    name: "build",
    status: "queued",
    conclusion: null,
    labels: ["ubuntu-latest"],
    createdAt: 0,
    ...over
});

describe("the status page", () => {
    it("reads Actions only, and says nothing it does not know", () => {
        expect(readStatusFeed(feed("operational"))?.level).toBe("ok");
        expect(readStatusFeed(feed("partial_outage"))?.level).toBe("degraded");
        expect(readStatusFeed(feed("major_outage"))?.level).toBe("down");
        expect(readStatusFeed(feed("on_fire"))).toBeNull();
        expect(readStatusFeed({ components: [] })).toBeNull();
        expect(readStatusFeed("<html>")).toBeNull();
    });
});

describe("hysteresis", () => {
    it("rises on a second bad reading and falls only after several good ones", () => {
        expect(seen(HEALTHY, "down", 1).level).toBe("ok");
        const down = seen(HEALTHY, "down", 2);
        expect(down.level).toBe("down");
        expect(seen(down, "ok", BETTER_AFTER - 1).level).toBe("down");
        expect(seen(down, "ok", BETTER_AFTER).level).toBe("ok");
    });

    it("starts over when a reading flaps back", () => {
        const down = seen(HEALTHY, "down", 2);
        const flapped = seen(seen(down, "ok", BETTER_AFTER - 1), "down", 1);
        expect(seen(flapped, "ok", BETTER_AFTER - 1).level).toBe("down");
    });

    it("does not take silence for recovery, and trusts the queue over the page", () => {
        const down = seen(HEALTHY, "down", 2);
        expect(seen(down, null, 50).level).toBe("down");
        expect(seen(HEALTHY, "ok", 2, true).level).toBe("degraded");
        expect(seen(HEALTHY, null, 2, true).level).toBe("degraded");
    });
});

describe("jobs nobody takes", () => {
    const late = UNSERVED_AFTER_MS;

    it("counts only GitHub's machines against GitHub", () => {
        expect(unservedByGithub([job()], late)).toBe(true);
        expect(unservedByGithub([job()], late - 1)).toBe(false);
        expect(unservedByGithub([job({ labels: ["polaris-ci"] })], late)).toBe(false);
        expect(unservedByGithub([job({ status: "in_progress" })], late)).toBe(false);
    });

    it("moves a stuck run only when no step of it has run", () => {
        const stuck = job({ labels: ["polaris-ci"] });
        const picked = job({ name: "polaris-pick", status: "completed", conclusion: "success" });
        const built = job({ name: "lint", status: "completed", conclusion: "success" });
        expect(strandedRun([picked, stuck], ["polaris-ci"], late)).toBe("move");
        expect(strandedRun([picked, built, stuck], ["polaris-ci"], late)).toBe("tell");
        expect(strandedRun([picked, job({ status: "in_progress" }), stuck], ["polaris-ci"], late)).toBe("tell");
        expect(strandedRun([picked, stuck], ["polaris-ci"], late - 1)).toBeNull();
        expect(strandedRun([job()], ["polaris-ci"], late)).toBeNull();
    });
});

describe("the two questions on screen", () => {
    it("come back as the mode they were read from", () => {
        for (const mode of CI_MODES) {
            const { prefer, fallback } = ciPreference(mode);
            expect(ciModeFor(prefer, fallback)).toBe(mode);
        }
    });
});
