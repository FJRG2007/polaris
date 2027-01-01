/**
 * The stepper names every step and what happened to it, so a screen reader and
 * a glance agree on where a deploy is.
 */

import { withMessages } from "../setup/i18n";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { deploySteps } from "@/lib/deploy/deploy-steps";
import { DeployOutcome } from "@/app/(app)/apps/deploy/deploy-outcome";
import {
    DeployStepSegments,
    DeployStepper,
    stepDuration
} from "@/app/(app)/apps/deploy/deploy-stepper";

const MIDWAY = "==> Fetching the source...\n==> Fetching the source: 2.0s\n==> Building the image...\n";

describe("the deploy stepper", () => {
    it("labels each step with its state and shows the time a finished one took", () => {
        const html = renderToStaticMarkup(withMessages(<DeployStepper steps={deploySteps("deploying", MIDWAY)} />));
        expect(html).toContain('aria-label="Clone: done"');
        expect(html).toContain('aria-label="Build: in progress"');
        expect(html).toContain('aria-label="Live: not started"');
        expect(html).toContain("2.0s");
    });

    it("says in the compact row which step it is on", () => {
        const html = renderToStaticMarkup(withMessages(<DeployStepSegments steps={deploySteps("deploying", MIDWAY)} />));
        expect(html).toContain("Build");
    });

    it("names the step that failed", () => {
        const html = renderToStaticMarkup(
            withMessages(<DeployStepSegments steps={deploySteps("failed", `${MIDWAY}==> Failed: it broke\n`)} />)
        );
        expect(html).toContain("text-danger-ink");
        expect(html).toContain("Build");
    });
});

describe("reading one step's log", () => {
    it("makes a button only of a step that wrote something", () => {
        const html = renderToStaticMarkup(
            withMessages(
                <DeployStepper
                    steps={deploySteps("deploying", MIDWAY)}
                    readable={new Set(["source", "build"] as const)}
                    selected="build"
                    onSelect={() => undefined}
                />
            )
        );
        expect(html.match(/<button/g)).toHaveLength(2);
        expect(html).toContain('aria-pressed="true" aria-label="Show the Build log"');
    });
});

describe("a duration", () => {
    it("reads as a stopwatch would", () => {
        expect([4.24, 48.4, 59.7, 185, 3600].map(stepDuration)).toEqual(["4.2s", "48s", "1m 00s", "3m 05s", "60m 00s"]);
    });
});

describe("a deploy that finished", () => {
    const domain = { id: "d", hostname: "shop.example.com", kind: "custom", enabled: true };
    const draw = (app: Parameters<typeof DeployOutcome>[0]["app"], seconds: number | null) =>
        renderToStaticMarkup(withMessages(<DeployOutcome app={app} seconds={seconds} />));

    it("ends in the address to open", () => {
        const html = draw({ domains: [domain], ipUrl: null } as never, 52);
        expect(html).toContain("Live in 52s");
        expect(html).toContain('href="https://shop.example.com"');
    });

    it("offers nothing to open when the service has no address", () => {
        const html = draw({ domains: [], ipUrl: null } as never, null);
        expect(html).toContain("It is live");
        expect(html).not.toContain("<a ");
    });
});
