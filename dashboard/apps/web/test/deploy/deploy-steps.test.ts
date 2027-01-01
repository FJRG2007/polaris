/**
 * The deploy stepper reads where a deploy is from what it already wrote.
 *
 * The logs here are shaped the way the compose runtime writes them, so a
 * change to those lines that would blank the stepper fails here first.
 */

import { describe, expect, it } from "vitest";
import {
    deploySeconds,
    deployStepLogs,
    deploySteps,
    type DeployStepState
} from "@/lib/deploy/deploy-steps";

const states = (status: string, log: string): Record<string, DeployStepState> =>
    Object.fromEntries(deploySteps(status, log).map((step) => [step.id, step.state]));

const BUILD_LOG = [
    "==> Fetching the source...",
    "Cloning as someone.",
    "==> Fetching the source: 2.1s",
    "==> Building the image...",
    "#1 [internal] load build definition",
    "==> Building the image: 48.0s",
    "Kept this release as polaris-release/shop-web-1a2b:0123456789ab, so it can be rolled back to.",
    "==> Starting the containers...",
    "==> Starting the containers: 3.2s",
    "==> Waiting for it to come up...",
    "==> Waiting for it to come up: 6.4s",
    "Visitors now reach this release.",
    ""
].join("\n");

describe("a build from a repository", () => {
    it("is all done once it is running, with how long each step took", () => {
        const steps = deploySteps("running", BUILD_LOG);
        expect(steps.map((step) => step.state)).toEqual(Array(7).fill("done"));
        expect(steps.find((step) => step.id === "build")?.seconds).toBe(48);
        expect(steps.find((step) => step.id === "source")?.label).toBe("Clone");
    });

    it("marks the step it is on while it is on it", () => {
        const midway = BUILD_LOG.split("==> Building the image: 48.0s")[0]!;
        expect(states("deploying", midway)).toMatchObject({
            queued: "done",
            source: "done",
            build: "current",
            keep: "pending",
            live: "pending"
        });
    });

    it("puts a failure on the step that was running", () => {
        const failedBuild = "==> Fetching the source...\n==> Fetching the source: 1.0s\n==> Building the image...\n==> Failed: the image would not build\n";
        expect(states("failed", failedBuild)).toMatchObject({ source: "done", build: "failed", start: "pending" });
    });
});

describe("an image, and a rollback", () => {
    it("skips the build for a pulled image", () => {
        const log = "==> Pulling ghcr.io/acme/web:1.2...\n==> Pulling ghcr.io/acme/web:1.2: 4.5s\n==> Starting the containers...\n==> Starting the containers: 1.0s\n";
        expect(states("running", log)).toMatchObject({ source: "done", build: "skipped", start: "done", live: "done" });
        expect(deploySteps("running", log).find((step) => step.id === "source")?.label).toBe("Pull");
    });

    it("draws a rollback as a kept image with nothing built", () => {
        const log = "Rolling back to the kept image polaris-release/web:0123456789ab - nothing is fetched or built.\n==> Starting the containers...\n";
        expect(states("deploying", log)).toMatchObject({ source: "done", build: "skipped", keep: "done", start: "current" });
    });

    it("warns when the release could not be kept", () => {
        const log = "==> Pulling nginx:alpine...\n==> Pulling nginx:alpine: 1.0s\n[warn] This release could not be kept for an instant rollback (no builder). It is deployed all the same.\n==> Starting the containers...\n==> Starting the containers: 1.0s\n";
        expect(states("running", log).keep).toBe("warning");
    });
});

describe("a deploy with no step lines", () => {
    it("is drawn from its status alone", () => {
        expect(states("queued", "")).toMatchObject({ queued: "current", live: "pending" });
        expect(Object.values(states("running", ""))).toEqual(Array(7).fill("done"));
        expect(states("failed", "")).toMatchObject({ queued: "done", source: "failed" });
    });
});

describe("a release that never answered", () => {
    const LOG =
        "==> Starting the containers...\n==> Starting the containers: 1.0s\n==> Waiting for it to come up...\n" +
        "==> Waiting for it to come up: it did not, 60.0s\nError: listen EADDRINUSE\n==> Failed: it exited\n";

    it("fails at the check, with how long it was waited for", () => {
        expect(states("failed", LOG)).toMatchObject({ start: "done", check: "failed", live: "pending" });
        expect(deploySteps("failed", LOG).find((step) => step.id === "check")?.seconds).toBe(60);
    });

    it("keeps what the container printed with the check", () => {
        expect(deployStepLogs(LOG).get("check")).toContain("EADDRINUSE");
        expect(deployStepLogs(LOG).has("live")).toBe(false);
    });
});

describe("one step's own log", () => {
    it("runs from its heading to the next one, and loses no line", () => {
        const parts = deployStepLogs(BUILD_LOG);
        expect(parts.get("source")).toContain("Cloning as someone.");
        expect(parts.get("build")).toContain("load build definition");
        expect(parts.get("build")).not.toContain("Cloning");
        expect(parts.get("keep")).toContain("Kept this release as");
        expect(parts.get("live")).toContain("Visitors now reach this release.");
        const lines = [...parts.values()].join("\n").split("\n");
        expect(lines.filter(Boolean)).toEqual(BUILD_LOG.split("\n").filter(Boolean));
    });

    it("says what came before the first step as the queue's", () => {
        expect(deployStepLogs("Waiting for a build slot\n==> Pulling acme/web:1.2...\n").get("queued")).toBe(
            "Waiting for a build slot"
        );
    });

    it("has nothing for an empty log", () => {
        expect(deployStepLogs("").size).toBe(0);
    });
});

describe("how long a deploy took", () => {
    it("adds up the steps that were timed", () => {
        expect(deploySeconds(deploySteps("running", BUILD_LOG))).toBeCloseTo(59.7);
        expect(deploySeconds(deploySteps("running", ""))).toBeNull();
    });
});
