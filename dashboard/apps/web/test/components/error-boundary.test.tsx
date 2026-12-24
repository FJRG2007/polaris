/**
 * What the dashboard's error boundary tells whoever is looking at it.
 *
 * The screen it replaces is already a mystery: something threw somewhere behind a
 * panel, and the only two people who can act on it are the operator reading the
 * card and whoever they forward it to. A boundary that logs to a console nobody has
 * open and shows a digest with no message leaves both with nothing, which is how a
 * crash gets reported as "the page broke" and stays unfixed.
 *
 * Rendered to static markup: effects do not run, so this is the frame the operator
 * actually meets.
 */

import { withMessages } from "../setup/i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// The boundary asks the router for a fresh answer when it retries, and there is no
// app router mounted around a static render.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

// A server digest first reads as Polaris restarting; each test sets what the wait
// for the server concluded.
const restart = vi.hoisted(() => ({ state: "none" as "none" | "waiting" | "reloading" }));
vi.mock("@/lib/use-restart-recovery", () => ({
    useRestartRecovery: () => ({ state: restart.state, updating: false })
}));

const { default: AppError } = await import("../../src/app/(app)/error");

function thrown(message: string, digest?: string): Error & { digest?: string } {
    return Object.assign(new Error(message), digest ? { digest } : {});
}

describe("the dashboard error boundary", () => {
    // Reset before each test, so one that fails mid-way never leaks its state into the next.
    beforeEach(() => {
        restart.state = "none";
    });

    it("shows what was thrown rather than only logging it", () => {
        const markup = renderToStaticMarkup(
            withMessages(<AppError error={thrown("Cannot read properties of undefined (reading 'id')")} reset={vi.fn()} />)
        );

        expect(markup).toContain("Cannot read properties of undefined");
    });

    it("keeps the digest, which is what ties the screen to the server log", () => {
        // The server answered (the default state), so this is a real failure and not a restart.
        const markup = renderToStaticMarkup(withMessages(<AppError error={thrown("boom", "1a2b3c")} reset={vi.fn()} />));

        expect(markup).toContain("1a2b3c");
        expect(markup).toContain("boom");
    });

    it("waits out a server restart instead of showing the failure card", () => {
        restart.state = "waiting";
        const markup = renderToStaticMarkup(withMessages(<AppError error={thrown("boom", "1a2b3c")} reset={vi.fn()} />));

        expect(markup).toContain("Reconnecting to Polaris");
        expect(markup).not.toContain("1a2b3c");
    });

    it("offers both a retry and a reload, since only one of them picks up a new build", () => {
        const markup = renderToStaticMarkup(withMessages(<AppError error={thrown("boom")} reset={vi.fn()} />));

        expect(markup).toContain("Try again");
        expect(markup).toContain("Reload");
    });

    it("says nothing where there is nothing to say", () => {
        const markup = renderToStaticMarkup(withMessages(<AppError error={thrown("")} reset={vi.fn()} />));

        // An error with no message and no digest must not leave an empty box behind
        // pretending to hold detail.
        expect(markup).not.toContain("font-mono");
    });
});
