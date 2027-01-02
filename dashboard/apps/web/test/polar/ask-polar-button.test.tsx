// @vitest-environment jsdom

/** Handing Polar what is on screen: the end of a log, an error, and nothing secret. */

import { MessagesWrapper } from "../setup/i18n";
import { LogViewer } from "@/components/log-viewer";
import { errorExcerpt, logTail, trafficExcerpt } from "@/lib/polar/excerpt";
import { PolarContext } from "@/components/polar/polar-state";
import { repositoryAddress } from "@/lib/telemetry/forge-issues";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DeployFailureNote } from "@/app/(app)/apps/deploy/deploy-failure";

afterEach(cleanup);

const ask = vi.fn();
const show = (node: React.ReactNode, allowed = true) =>
    render(
        <MessagesWrapper>
            <PolarContext.Provider value={{ allowed, ask } as never}>{node}</PolarContext.Provider>
        </MessagesWrapper>
    );

describe("asking Polar", () => {
    it("hands over the log lines on screen, narrowed as the reader narrowed them", () => {
        show(<LogViewer log={"[INFO]: started\n[ERROR]: disk full"} />);
        fireEvent.click(screen.getByRole("button", { name: /^Info/ }));
        fireEvent.click(screen.getByRole("button", { name: "Ask Polar about this log" }));
        expect(ask).toHaveBeenLastCalledWith(
            "[ERROR]: disk full",
            expect.stringContaining("log"),
            false
        );
    });

    it("hands over why a deployment failed with the end of its log", () => {
        const log = `${"old line\n".repeat(2000)}npm ERR! missing script: build`;
        show(<DeployFailureNote status="failed" error="the build exited with code 1" log={log} />);
        fireEvent.click(screen.getByRole("button", { name: "Ask Polar" }));
        const [quote] = ask.mock.lastCall as [string];
        expect(quote.startsWith("the build exited with code 1")).toBe(true);
        expect(quote.endsWith("npm ERR! missing script: build")).toBe(true);
        expect(quote.length).toBeLessThan(4000);
    });

    it("is not offered for a deployment somebody stopped, nor to an account without Polar", () => {
        show(<DeployFailureNote status="canceled" error={null} />);
        expect(screen.queryByRole("button")).toBeNull();
        cleanup();
        show(<DeployFailureNote status="failed" error="x" />, false);
        expect(screen.queryByRole("button")).toBeNull();
    });
});

describe("what is handed over", () => {
    it("keeps whole lines from the end of a log", () => {
        expect(logTail("one\ntwo\nthree\n", 9)).toBe("three");
        expect(logTail("short\n")).toBe("short");
    });

    it("tells an error with its newest calls first", () => {
        const frame = (name: string) => ({ file: "a.ts", line: 3, function: name, context: "  run();" });
        expect(
            errorExcerpt({ title: "TypeError: x", culprit: "", release: "1.0", frames: [frame("main"), frame("pay")] })
        ).toBe("TypeError: x\n1.0\n  at pay (a.ts:3)\n     run();\n  at main (a.ts:3)\n     run();");
    });

    it("sums up a site's traffic without anybody's address", () => {
        const rows = (key: string, count = 1) =>
            Array.from({ length: count }, (_, at) => ({ key: `${key}${at}`, visitors: 9 - at, views: 20 }));
        const facts = {
            site: "shop",
            range: "7d",
            filters: [
                { dimension: "ip" as const, value: "192.0.2.7", negate: false },
                { dimension: "distinctId" as const, value: "ana", negate: false },
                { dimension: "path" as const, value: "/pay", negate: true, contains: true }
            ],
            overview: {
                visitors: 12,
                sessions: 14,
                views: 40,
                events: 0,
                bounceRate: 0.5,
                avgVisitSec: null,
                viewsPerSession: 3
            },
            previous: { visitors: 20, views: 60, bounceRate: null, avgVisitSec: 30 },
            breakdowns: { path: rows("/p", 7), ip: rows("192.0.2.") }
        };
        const text = trafficExcerpt(facts);
        expect(text).toBe(
            [
                "shop, 7d",
                "ip = (left out), distinctId = (left out), path not containing /pay",
                "Now: visitors 12, views 40, bounce 50%, visit ? s",
                "Before: visitors 20, views 60, bounce ?, visit 30 s",
                "path: /p0 (9); /p1 (8); /p2 (7); /p3 (6); /p4 (5)"
            ].join("\n")
        );
        expect(text).not.toContain("192.0.2");
        const long = rows("x".repeat(200), 5);
        const cut = trafficExcerpt({
            ...facts,
            breakdowns: { path: long, entry: long, channel: long, referrer: long, campaign: long, country: long, device: long }
        });
        expect(cut.length).toBeLessThanOrEqual(4000);
        expect(cut.endsWith("(5)")).toBe(true);
    });

    it("names a repository without what signs in to it", () => {
        const of = (repoUrl: string) => repositoryAddress(JSON.stringify({ repoUrl }));
        expect(of("https://user:token@git.example.com/shop/web.git")).toBe("https://git.example.com/shop/web");
        expect(of("https://github.com/shop/web/")).toBe("https://github.com/shop/web");
        expect(of("git@github.com:shop/web.git")).toBeNull();
        expect(repositoryAddress("nope")).toBeNull();
    });
});
