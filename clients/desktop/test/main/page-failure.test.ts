/**
 * When the app puts its own recovery screen over a Polaris page: a crash that
 * repeats, a hang, a failed or stuck load, an error screen or an empty page;
 * and when it takes it off again.
 */

import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { recoveryWords } from "@/main/page-recovery";
import { createPageWatch, LOAD_TIMEOUT_MS, PAGE_PROBE_SCRIPT, readVerdict, type FailureKind } from "@/main/page-failure";

function watched() {
    const seen: (FailureKind | "clear" | "reload")[] = [];
    let now = 1_000_000;
    let timer: { readonly work: () => void; readonly at: number; } | null = null;
    const watch = createPageWatch({
        show: (failure) => seen.push(failure.kind),
        clear: () => seen.push("clear"),
        reload: () => seen.push("reload"),
        now: () => now,
        later: (work, ms) => {
            const mine = { work, at: now + ms };
            timer = mine;
            return () => {
                if (timer === mine) timer = null;
            };
        }
    });
    const pass = (ms: number) => {
        now += ms;
        if (timer && timer.at <= now) {
            const due = timer;
            timer = null;
            due.work();
        }
    };
    return { watch, seen, pass };
}

describe("a page that fails", () => {
    it("reloads after one crash and shows the screen on a second", () => {
        const { watch, seen } = watched();
        watch.crashed("crashed");
        watch.crashed("oom");
        expect(seen).toEqual(["reload", "crashed"]);
    });

    it("ignores a clean exit", () => {
        const { watch, seen } = watched();
        watch.crashed("clean-exit");
        expect(seen).toEqual([]);
    });

    it("shows a load that never produces a document, and not one that does", () => {
        const stuck = watched();
        stuck.watch.navigationStarted();
        stuck.pass(LOAD_TIMEOUT_MS);
        expect(stuck.seen).toEqual(["load-timeout"]);

        const fine = watched();
        fine.watch.navigationStarted();
        fine.watch.domReady();
        fine.pass(LOAD_TIMEOUT_MS * 2);
        expect(fine.seen).toEqual([]);
    });

    it("keeps the screen for a failed load until a later one proves itself", () => {
        const { watch, seen } = watched();
        watch.failedLoad("no answer");
        // Chromium's own error page finishes loading and answers the probe.
        watch.probed("ok");
        watch.navigationStarted();
        expect(seen).toEqual(["load-failed"]);
        watch.domReady();
        watch.probed("ok");
        expect(seen).toEqual(["load-failed", "clear"]);
    });

    it("takes a hang's screen off when the page answers again, and no other", () => {
        const { watch, seen } = watched();
        watch.hung();
        watch.responsive();
        watch.probed("app-error");
        watch.responsive();
        expect(seen).toEqual(["hung", "clear", "app-error"]);
    });

    it("has words for every kind in both languages", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const words = recoveryWords(locale);
            expect(Object.keys(words.titles)).toHaveLength(6);
            expect(Object.keys(words.details).sort()).toEqual(Object.keys(words.titles).sort());
        }
    });
});

/** The probe against a stand-in document: `heading` is the h2's text. */
function probe(options: { crashMark?: boolean; children?: string[]; heading?: string; shell?: boolean; }) {
    const body = {
        children: (options.children ?? []).map((tagName) => ({ tagName })),
        textContent: "",
        querySelector: (selector: string) => {
            if (selector === "h2") return options.heading ? { textContent: options.heading } : null;
            return options.shell ? {} : null;
        }
    };
    const document = { documentElement: { hasAttribute: () => options.crashMark === true }, body };
    return readVerdict(runInNewContext(PAGE_PROBE_SCRIPT, { document }));
}

describe("asking the page how it is", () => {
    const BARE = "Application error: a client-side exception has occurred while loading polaris.example.com.";

    it("knows Next's bare error screen and the dashboard's last-resort one", () => {
        expect(probe({ children: ["DIV"], heading: BARE })).toBe("app-error");
        expect(probe({ children: ["DIV"], crashMark: true })).toBe("app-error");
    });

    it("does not take a page quoting the words inside the shell for a failure", () => {
        expect(probe({ children: ["DIV"], heading: BARE, shell: true })).toBe("ok");
    });

    it("knows a page that drew nothing", () => {
        expect(probe({ children: ["SCRIPT", "NEXT-ROUTE-ANNOUNCER"] })).toBe("blank");
        expect(probe({ children: ["DIV"] })).toBe("ok");
    });

    it("holds nothing against an unexpected answer", () => {
        expect(readVerdict(undefined)).toBe("ok");
        expect(readVerdict({ verdict: "blank" })).toBe("ok");
    });
});
