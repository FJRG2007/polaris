/**
 * What becomes of a polaris:// link once it reaches this app. Free of Electron,
 * for the tests: `index.ts` hands it the steps that touch windows and settings.
 *
 * A link that arrives before the app has opened waits for that moment; after it,
 * a link opens straight away, whatever windows happen to be open: macOS keeps the
 * app running with none. Going to another Polaris takes a yes from whoever is at
 * the computer, since any website can start a link and switching closes every
 * window of the one in use.
 */

import type { DeepLink } from "@/shared/deep-link";

/** A link to open: a page of a named Polaris, or (server null) of the one in use,
 *  which is what a mailto link asks for. */
export type AppLink = DeepLink | { readonly server: null; readonly path: string };

export type DeepLinkRoute = "here" | "switch" | "browser";

/** Where a link goes: the Polaris open here, another one kept here, or the browser
 *  for one this app does not know. */
export function deepLinkRoute(link: AppLink, current: string | null, saved: readonly string[]): DeepLinkRoute {
    if (link.server === null || link.server === current) return "here";
    return saved.includes(link.server) ? "switch" : "browser";
}

export interface DeepLinkSteps {
    readonly current: () => string | null;
    readonly saved: () => readonly string[];
    /** Bring the app to the front, at a page of the Polaris in use when one is given. */
    readonly show: (path?: string) => void;
    readonly confirmSwitch: (server: string) => Promise<boolean>;
    /** Go to a kept server; false when that failed, which the step has already said. */
    readonly switchTo: (server: string) => Promise<boolean>;
    readonly openInBrowser: (url: string) => void;
}

/** How long one link is opened only once (see `DeepLinks.arrive`). */
export const DEEP_LINK_REPEAT_MS = 2000;

/** One key per link, so the same link arriving twice is seen as one. */
function linkKey(link: AppLink): string {
    return `${link.server ?? ""} ${link.path}`;
}

export class DeepLinks {
    #waiting: AppLink | null;
    #opened = false;
    #asking = false;
    #last: { key: string; at: number; } | null = null;

    constructor(
        private readonly steps: DeepLinkSteps,
        startedFor: AppLink | null,
        private readonly now: () => number = Date.now
    ) {
        this.#waiting = startedFor;
    }

    /**
     * A link has reached the app. The newest one wins while the app is
     * opening. The same link again within `DEEP_LINK_REPEAT_MS` of the one
     * opened is one click delivered twice - a start's own arguments and then
     * `second-instance`, or `open-url` and the arguments on macOS - and is
     * not opened a second time.
     */
    arrive(link: AppLink): void {
        if (this.#opened) this.#openOnce(link);
        else this.#waiting = link;
    }

    /** The app is past its start: the link that waited opens, and later ones will. */
    opened(): void {
        this.#opened = true;
        const link = this.#waiting;
        this.#waiting = null;
        if (link) this.#openOnce(link);
    }

    #openOnce(link: AppLink): void {
        const key = linkKey(link);
        const at = this.now();
        if (this.#last && this.#last.key === key && at - this.#last.at >= 0 && at - this.#last.at < DEEP_LINK_REPEAT_MS) return;
        this.#last = { key, at };
        void this.#open(link);
    }

    /** Everything up to the question happens at once, so a caller sees its window. */
    async #open(link: AppLink): Promise<void> {
        const route = deepLinkRoute(link, this.steps.current(), this.steps.saved());
        if (route === "browser" && link.server !== null) {
            this.steps.openInBrowser(`${link.server}${link.path}`);
            return;
        }
        if (route === "here" || link.server === null) {
            this.steps.show(link.path);
            return;
        }
        this.steps.show();
        if (this.#asking) return;
        this.#asking = true;
        try {
            if (!(await this.steps.confirmSwitch(link.server))) return;
        } finally {
            this.#asking = false;
        }
        if (await this.steps.switchTo(link.server)) this.steps.show(link.path);
    }
}
