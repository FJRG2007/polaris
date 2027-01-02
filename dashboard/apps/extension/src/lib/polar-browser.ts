/**
 * Polar using this browser: the worker's half.
 *
 * Nothing to switch on. While the extension is connected to a Polaris, the
 * worker keeps one long poll open to it (`/api/extension/browser/next`, with
 * the connection's own token), runs each command it hands over, and posts the
 * answer back. Control is asked for in the moment, the way Claude in Chrome
 * and the agent browsers do it: the first time Polar wants a site, this worker
 * asks in a window of its own. The server never receives a cookie or a stored
 * value: only what a page shows.
 *
 * What holds every command, whatever it says:
 * - A site is used once the person allowed it in Polar (the command then
 *   carries the answer, once or always) or, for a command that carries none,
 *   in this worker's own window (`entrypoints/polar-grant`). Polar's approval
 *   is the one that counts, so the person is never asked twice for a site.
 * - Polar touches only tabs it opened, or the tab in front once the person
 *   allowed its site. Opened ones sit in a "Polar" tab group where the browser
 *   has one, and every tab Polar acts in carries a bar with a Stop button.
 * - Every action names the site it was approved for; if the tab is not on
 *   that site when it runs, it is refused.
 * - Every click, type, key or pick is judged from the real element
 *   (`riskOf`), and one that sends, buys, deletes or touches a secret is
 *   asked about here, once, before it runs, whatever the chat approved.
 * - Stop ends it: what is waiting is refused, the once-grants are forgotten,
 *   and commands are refused for a minute so the turn that was running ends.
 *
 * Signing in with the person's vault is one more command (`lib/polar-sign-in`):
 * the vault fills, and what it filled is taken out of every page read after.
 *
 * Long poll rather than a push: an extension cannot be reached from a server.
 * Each poll is held 20 seconds by the server and the loop calls a browser API
 * between polls, which is what keeps a manifest v3 worker from being recycled
 * while it is waiting (Chrome 110+); the `polar-browser` alarm restarts the
 * loop if it was recycled anyway.
 */

import {
    browserEnvelope,
    browserSiteOf,
    SIGN_IN_FEATURE,
    BROWSER_TEXT_MOST,
    SIGN_IN_SITES_HEADER,
    BROWSER_FEATURES_HEADER,
    type BrowserCommand,
    type BrowserResult
} from "@polaris/core/browser-agent";
import { Hidden } from "@/lib/polar-hidden";
import type { AgentOp, AgentReply, WriteOp } from "@/lib/polar-browser-ops";
import {
    signIn,
    LoginIds,
    readGrants,
    SIGN_IN_SITES_KEY,
    type SignInGrant,
    type SignInVault
} from "@/lib/polar-sign-in";

export const POLAR_BROWSER_ALARM = "polar-browser";
/** The switch this used to have. Read once, to carry an install over. */
export const ON_KEY = "polar.browser";
/** Set once the switch was carried over. */
export const MIGRATED_KEY = "polar.browserAsks";
export const SITES_KEY = "polar.browserSites";
/** Sites the person told Polar never to use in this browser. */
export const BLOCKED_KEY = "polar.browserBlocked";
/** The poll header that reports them; an older server ignores it. */
export const NEVER_HEADER = "x-polar-never";
/** What the model is told about a tab the person has taken over. */
const TAKEN =
    "the person took that tab over, so nothing on it is read or done. Wait until they give it back.";
export const GRANT_PAGE = "polar-grant.html";
const AGENT_FILE = "/polar-agent.js";
/** Longer than the server's 20-second hold, shorter than a worker's 30 idle seconds. */
const POLL_TIMEOUT_MS = 28_000;
/** How long the person has to answer the site question. */
const GRANT_WAIT_MS = 90_000;
const LOAD_WAIT_MS = 30_000;
/** How long a submit is given to start before the page is looked at. */
const SUBMIT_SETTLE_MS = 1_500;
/** How long Stop refuses commands for. */
export const STOP_MS = 60_000;
/** How long the bar stays on a tab after Polar's last command there. A turn
 *  sends its commands seconds apart; once it has gone quiet, the tab is the
 *  person's again and says nothing about Polar. */
export const BAR_IDLE_MS = 8_000;

/** The slice of the browser this uses, so the tests can hand in a fake. */
export interface BrowserApi {
    readonly runtime: {
        getURL(path: string): string;
        getPlatformInfo?(): Promise<unknown>;
    };
    readonly storage: {
        readonly local: {
            get(key: string): Promise<Record<string, unknown>>;
            set(items: Record<string, unknown>): Promise<void>;
        };
    };
    readonly tabs: {
        create(options: { url: string; active?: boolean }): Promise<{ id?: number; url?: string }>;
        query?(options: {
            active: boolean;
            lastFocusedWindow: boolean;
        }): Promise<{ id?: number; url?: string }[]>;
        goBack?(id: number): Promise<void>;
        goForward?(id: number): Promise<void>;
        reload?(id: number): Promise<void>;
        get(id: number): Promise<{
            id?: number;
            url?: string;
            title?: string;
            status?: string;
            incognito?: boolean;
        }>;
        remove(id: number): Promise<void>;
        sendMessage(id: number, message: unknown): Promise<unknown>;
        executeScript?(id: number, details: { file: string }): Promise<unknown>;
        group?(options: { tabIds: number[]; groupId?: number }): Promise<number>;
    };
    readonly scripting?: {
        executeScript(details: { target: { tabId: number }; files: string[] }): Promise<unknown>;
    };
    readonly tabGroups?: {
        update(id: number, details: { title?: string; color?: string }): Promise<unknown>;
    };
    readonly windows?: {
        create(options: {
            url: string;
            type: "popup";
            width: number;
            height: number;
        }): Promise<{ id?: number }>;
    };
}

export interface PolarBrowserDeps {
    readonly api: BrowserApi;
    /** The connected Polaris and its token, or nulls while there is none. */
    readonly link: () => Promise<{ origin: string | null; token: string | null }>;
    /** Words in the account's language. */
    readonly say: (key: "bar" | "stop" | "take" | "taken" | "give") => Promise<string>;
    readonly fetch?: typeof fetch;
    /** The person's vault, for signing in. Without it, sign-in is not offered. */
    readonly vault?: SignInVault;
}

type Grant = "once" | "always" | "never" | "deny";

/** The answer Polar already gave for a command's site: its card's, or once
 *  when its gate let the command through without one. */
function hintOf(command: {
    grant?: "once" | "always";
    approved?: true;
}): "once" | "always" | undefined {
    return command.grant ?? (command.approved ? "once" : undefined);
}

function writes(op: AgentOp | null): op is WriteOp {
    return op !== null && ["click", "type", "key", "select"].includes(op.op);
}

/** Actions on a page, and the op the script in the tab runs for each. */
function opOf(command: BrowserCommand): AgentOp | null {
    switch (command.kind) {
        case "read":
            return { op: "read", ...(command.selector ? { selector: command.selector } : {}) };
        case "find":
            return { op: "snapshot", ...(command.query ? { query: command.query } : {}) };
        case "click":
            return { op: "click", ref: command.ref };
        case "type":
            return {
                op: "type",
                ref: command.ref,
                text: command.text,
                ...(command.submit ? { submit: true } : {})
            };
        case "key":
            return { op: "key", keys: command.keys };
        case "scroll":
            return {
                op: "scroll",
                ...(command.ref ? { ref: command.ref } : {}),
                direction: command.direction ?? "down",
                amount: command.amount ?? 1
            };
        case "hover":
            return { op: "hover", ref: command.ref };
        case "select":
            return { op: "select", ref: command.ref, value: command.value };
        default:
            return null;
    }
}

/** One worker's state. A recycle loses it, which only ends what was in flight. */
export class PolarBrowser {
    private polling = false;
    /** Tabs Polar opened or was let into, to the sites allowed once in each. */
    private readonly tabs = new Map<number, Set<string>>();
    private group: number | null = null;
    private readonly asking = new Map<string, (grant: Grant) => void>();
    /** Until when Stop refuses commands. */
    private stoppedUntil = 0;
    /** Per tab, the timer that takes its bar down once Polar has gone quiet. */
    private readonly barTimers = new Map<number, ReturnType<typeof setTimeout>>();
    /** Values the vault typed into pages, kept out of everything read back. */
    private readonly hidden = new Hidden();
    private readonly loginIds = new LoginIds();
    /** Tabs a sign-in is typing into. */
    private readonly signingIn = new Set<number>();
    /** Tabs the person took over: nothing is read or done there until they
     *  give them back. */
    private readonly taken = new Set<number>();

    constructor(private readonly deps: PolarBrowserDeps) {}

    /**
     * Carries an install that had the old switch over, once: whoever had it on
     * keeps the sites they allowed; an install where it was off keeps none, so
     * nobody gets a site through this they had not allowed with it on.
     */
    async migrate(): Promise<void> {
        const { local } = this.deps.api.storage;
        const stored = await local.get(MIGRATED_KEY);
        if (stored[MIGRATED_KEY] === true) return;
        const was = await local.get(ON_KEY);
        if (was[ON_KEY] !== true) await local.set({ [SITES_KEY]: [] });
        await local.set({ [MIGRATED_KEY]: true, [ON_KEY]: null });
    }

    private isStopped(): boolean {
        return Date.now() < this.stoppedUntil;
    }

    async sites(): Promise<string[]> {
        const stored = await this.deps.api.storage.local.get(SITES_KEY);
        const list = stored[SITES_KEY];
        return Array.isArray(list)
            ? list.filter((entry): entry is string => typeof entry === "string")
            : [];
    }

    async signInGrants(): Promise<SignInGrant[]> {
        const stored = await this.deps.api.storage.local.get(SIGN_IN_SITES_KEY);
        return readGrants(stored[SIGN_IN_SITES_KEY]);
    }

    /** Withdraws "always sign in": what `match` names, or all of them. */
    async forgetSignIns(match?: (grant: SignInGrant) => boolean): Promise<void> {
        const left = match ? (await this.signInGrants()).filter((grant) => !match(grant)) : [];
        await this.deps.api.storage.local.set({ [SIGN_IN_SITES_KEY]: left });
    }

    async blocked(): Promise<string[]> {
        const stored = await this.deps.api.storage.local.get(BLOCKED_KEY);
        const list = stored[BLOCKED_KEY];
        return Array.isArray(list)
            ? list.filter((entry): entry is string => typeof entry === "string")
            : [];
    }

    async status(): Promise<{ sites: string[]; signIns: SignInGrant[]; blocked: string[] }> {
        return {
            sites: await this.sites(),
            signIns: await this.signInGrants(),
            blocked: await this.blocked()
        };
    }

    /** Withdraws "always" from one site, or from all of them. */
    async forgetSites(site?: string): Promise<void> {
        await this.forgetSignIns(
            site ? (grant) => new URL(grant.origin).host === site : undefined
        );
        const left = site ? (await this.sites()).filter((entry) => entry !== site) : [];
        const never = site ? (await this.blocked()).filter((entry) => entry !== site) : [];
        await this.deps.api.storage.local.set({ [SITES_KEY]: left, [BLOCKED_KEY]: never });
        for (const allowed of this.tabs.values()) {
            if (site) allowed.delete(site);
            else allowed.clear();
        }
    }

    /** Takes the bar off a tab once no command has reached it for a while. */
    private unbarLater(tab: number): void {
        const held = this.barTimers.get(tab);
        if (held) clearTimeout(held);
        // A tab the person holds keeps its bar: Give back is on it.
        if (this.taken.has(tab)) return;
        this.barTimers.set(
            tab,
            setTimeout(() => {
                this.barTimers.delete(tab);
                void this.deps.api.tabs
                    .sendMessage(tab, { polarAgent: { op: "unbanner" } })
                    .catch(() => undefined);
            }, BAR_IDLE_MS)
        );
    }

    /** The person pressed Stop. */
    async stop(): Promise<void> {
        this.stoppedUntil = Date.now() + STOP_MS;
        for (const resolve of this.asking.values()) resolve("deny");
        this.asking.clear();
        this.taken.clear();
        for (const [id, allowed] of this.tabs) {
            allowed.clear();
            await this.deps.api.tabs
                .sendMessage(id, { polarAgent: { op: "unbanner" } })
                .catch(() => undefined);
        }
    }

    /** The person took a tab over from its bar. */
    takeOver(tab: number): void {
        this.taken.add(tab);
        const held = this.barTimers.get(tab);
        if (held) clearTimeout(held);
        this.barTimers.delete(tab);
    }

    giveBack(tab: number): void {
        if (this.taken.delete(tab)) this.unbarLater(tab);
    }

    /** What the person typed while they had a tab: kept out of every read
     *  after, and never sent anywhere. */
    typed(tab: number, values: readonly string[]): void {
        if (this.taken.has(tab)) this.hidden.add(values.slice(0, 50));
    }

    /** A taken tab that loaded another page gets its bar, and the watch over
     *  what is typed, again. */
    async loaded(tab: number): Promise<void> {
        if (!this.taken.has(tab) || !(await this.inject(tab))) return;
        await this.bar(tab);
    }

    private async bar(tab: number): Promise<AgentReply | null> {
        const [text, stop, take, taken, give] = await Promise.all([
            this.deps.say("bar"),
            this.deps.say("stop"),
            this.deps.say("take"),
            this.deps.say("taken"),
            this.deps.say("give")
        ]);
        const held = this.taken.has(tab);
        return this.ask(tab, { op: "banner", text, stop, take, taken, give, held });
    }

    /** Whether a site is Polaris itself, which the browser tool never touches:
     *  from there Polar could answer its own approval cards. */
    private async ownSite(site: string): Promise<boolean> {
        const { origin } = await this.deps.link();
        return !!origin && browserSiteOf(origin) === site;
    }

    /** The grant window's answer. */
    answer(id: string, grant: Grant): boolean {
        const resolve = this.asking.get(id);
        if (!resolve) return false;
        this.asking.delete(id);
        resolve(grant);
        return true;
    }

    /** Whether Polar may use this site in this tab, asking the person when it is new. */
    private async allowed(
        site: string,
        tab: number | null,
        hint?: "once" | "always"
    ): Promise<boolean> {
        // "Never" outranks every answer, the chat's included.
        if ((await this.blocked()).includes(site)) return false;
        if ((await this.sites()).includes(site)) return true;
        if (tab !== null && this.tabs.get(tab)?.has(site)) return true;
        // Polar's own approval is the one that counts: a command the chat sent
        // with an answer runs without a second window here. What sends, buys,
        // deletes or touches a secret is still judged and asked about below.
        const grant = hint ?? (await this.question({ site }));
        if (grant === "never") {
            await this.deps.api.storage.local.set({
                [BLOCKED_KEY]: [...(await this.blocked()), site].slice(-200)
            });
        }
        if (grant === "deny" || grant === "never") return false;
        if (grant === "always") {
            const list = await this.sites();
            if (!list.includes(site)) {
                await this.deps.api.storage.local.set({ [SITES_KEY]: [...list, site] });
            }
        }
        return true;
    }

    /** Asks the person in the grant window, and waits for the answer. */
    private async question(
        params: Record<string, string>,
        waitMs = GRANT_WAIT_MS,
        unanswered?: () => void
    ): Promise<Grant> {
        const windows = this.deps.api.windows;
        if (!windows) return "deny";
        const id = crypto.randomUUID();
        return new Promise<Grant>((resolve) => {
            const timer = setTimeout(() => {
                this.asking.delete(id);
                unanswered?.();
                resolve("deny");
            }, waitMs);
            this.asking.set(id, (answer) => {
                clearTimeout(timer);
                resolve(answer);
            });
            const query = new URLSearchParams({ id, ...params }).toString();
            const url = this.deps.api.runtime.getURL(`/${GRANT_PAGE}?${query}`);
            windows.create({ url, type: "popup", width: 440, height: 340 }).catch(() => {
                this.answer(id, "deny");
            });
        });
    }

    /**
     * Whether a change to the page may go ahead without the chat having asked
     * for it: only once the real element shows it sends, buys, deletes or
     * touches nothing secret, or the person allowed it here. Whatever the
     * model called the element, the page decides.
     */
    private async confirmed(tab: number, site: string, op: WriteOp): Promise<boolean> {
        const risk = await this.ask(tab, { op: "risk", of: op });
        if (risk?.ok && risk.risky === false) return true;
        const element = (risk?.ok ? risk.name : undefined) || op.op;
        const answer = await this.question({ site, action: element.slice(0, 80) });
        return answer === "once" || answer === "always";
    }

    private async inject(tab: number): Promise<boolean> {
        const { api } = this.deps;
        try {
            if (api.scripting)
                await api.scripting.executeScript({ target: { tabId: tab }, files: [AGENT_FILE] });
            else if (api.tabs.executeScript)
                await api.tabs.executeScript(tab, { file: AGENT_FILE });
            else return false;
            return true;
        } catch {
            return false;
        }
    }

    private async ask(tab: number, op: AgentOp): Promise<AgentReply | null> {
        const reply = (await this.deps.api.tabs
            .sendMessage(tab, { polarAgent: op })
            .catch(() => null)) as AgentReply | null;
        return reply && typeof reply === "object" && "ok" in reply ? reply : null;
    }

    private async waitLoaded(tab: number): Promise<void> {
        const until = Date.now() + LOAD_WAIT_MS;
        while (Date.now() < until) {
            const found = await this.deps.api.tabs.get(tab).catch(() => null);
            if (!found || found.status === "complete") return;
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
    }

    private async intoGroup(tab: number): Promise<void> {
        const { api } = this.deps;
        if (!api.tabs.group || !api.tabGroups) return;
        try {
            this.group = await api.tabs.group({
                tabIds: [tab],
                ...(this.group !== null ? { groupId: this.group } : {})
            });
            await api.tabGroups.update(this.group, { title: "Polar", color: "purple" });
        } catch {
            // A group that was closed by hand: start a new one next time.
            this.group = null;
        }
    }

    /** The tab in front, adopted as one Polar may use once its site is allowed. */
    private async front(): Promise<number | null> {
        const found = await this.deps.api.tabs
            .query?.({ active: true, lastFocusedWindow: true })
            .catch(() => []);
        const id = found?.[0]?.id;
        return typeof id === "number" ? id : null;
    }

    /** Sign in on a tab with a login from the vault. */
    private async signIn(
        command: Extract<BrowserCommand, { kind: "signin" }>
    ): Promise<BrowserResult> {
        const { vault, api } = this.deps;
        if (!vault) return { ok: false, refusal: "failed" };
        const tab = command.tab ?? (await this.front());
        if (tab === null || (command.tab !== undefined && !this.tabs.has(tab)))
            return { ok: false, refusal: "unknown-tab" };
        if (this.taken.has(tab)) return { ok: false, refusal: "failed", detail: TAKEN };
        if (this.signingIn.has(tab))
            return { ok: false, refusal: "failed", detail: "a sign-in is already running there" };
        this.signingIn.add(tab);
        try {
            // The bar with Stop, on the page being signed in to.
            if (await this.inject(tab)) await this.bar(tab);
            const report = await signIn(
                { ...command, tab },
                {
                    vault,
                    hidden: this.hidden,
                    ids: this.loginIds,
                    grants: {
                        list: () => this.signInGrants(),
                        add: async (grant) => {
                            const rest = (await this.signInGrants()).filter(
                                (held) =>
                                    held.asker !== grant.asker ||
                                    held.origin !== grant.origin ||
                                    held.item !== grant.item
                            );
                            await api.storage.local.set({
                                [SIGN_IN_SITES_KEY]: readGrants([...rest, grant])
                            });
                        }
                    },
                    unlock: async (site, waitMs) =>
                        ["once", "always"].includes(
                            await this.question({ site, unlock: "1" }, waitMs)
                        ),
                    ask: async (asked, waitMs) => {
                        let timedOut = false;
                        const grant = await this.question(
                            { ...asked, signin: "1" },
                            waitMs,
                            () => (timedOut = true)
                        );
                        if (timedOut) return "unanswered";
                        return grant === "never" ? "deny" : grant;
                    },
                    tabUrl: async (id) => (await api.tabs.get(id).catch(() => null))?.url ?? null,
                    settle: async (id) => {
                        await new Promise((resolve) => setTimeout(resolve, SUBMIT_SETTLE_MS));
                        await this.waitLoaded(id);
                        await new Promise((resolve) => setTimeout(resolve, 500));
                    },
                    stopped: () => this.isStopped(),
                    now: () => Date.now()
                }
            );
            this.unbarLater(tab);
            return { ok: true, tab, signIn: report };
        } finally {
            this.signingIn.delete(tab);
        }
    }

    /** `text` with what the vault filled taken out. */
    private scrub(text: string): string {
        return this.hidden.scrub(text);
    }

    /** Run one command. Never throws: every way it can end is an answer. */
    async run(command: BrowserCommand): Promise<BrowserResult> {
        if (command.kind === "forget") {
            await this.forgetSites(command.site);
            return { ok: true, tab: 0, url: "", title: "" };
        }
        if (this.isStopped()) return { ok: false, refusal: "stopped" };
        const { api } = this.deps;
        if (command.kind === "signin") return this.signIn(command);
        if (command.kind === "wait") {
            await new Promise((resolve) => setTimeout(resolve, command.seconds * 1000));
            return { ok: true, tab: 0, url: "", title: "" };
        }
        if (command.kind === "open") {
            const site = browserSiteOf(command.url);
            if (!site || (await this.ownSite(site))) return { ok: false, refusal: "unscriptable" };
            if (!(await this.allowed(site, null, hintOf(command))))
                return { ok: false, refusal: "site-denied" };
            if (this.isStopped()) return { ok: false, refusal: "stopped" };
            const created = await api.tabs
                .create({ url: command.url, active: false })
                .catch(() => null);
            if (created?.id === undefined) return { ok: false, refusal: "failed" };
            this.tabs.set(created.id, new Set([site]));
            await this.intoGroup(created.id);
            await this.waitLoaded(created.id);
            return this.page(created.id, null);
        }
        if (command.kind === "close") {
            if (!this.tabs.has(command.tab)) return { ok: false, refusal: "unknown-tab" };
            this.tabs.delete(command.tab);
            await api.tabs.remove(command.tab).catch(() => undefined);
            return { ok: true, tab: command.tab, url: "", title: "" };
        }
        // Left out, the tab in front - let in only once its site is allowed below.
        const tab = command.tab ?? (await this.front());
        if (tab === null) return { ok: false, refusal: "unknown-tab" };
        if (command.tab !== undefined && !this.tabs.has(tab))
            return { ok: false, refusal: "unknown-tab" };
        if (this.taken.has(tab)) return { ok: false, refusal: "failed", detail: TAKEN };
        const current = await api.tabs.get(tab).catch(() => null);
        if (!current) {
            this.tabs.delete(tab);
            return { ok: false, refusal: "unknown-tab" };
        }
        const site = browserSiteOf(current.url ?? "");
        // Private windows and Polaris itself are never read or acted on.
        if (!site || current.incognito || (await this.ownSite(site)))
            return { ok: false, refusal: "unscriptable" };
        if (command.site !== undefined && command.site !== site) {
            return { ok: false, refusal: "wrong-site" };
        }
        if (!(await this.allowed(site, tab, hintOf(command))))
            return { ok: false, refusal: "site-denied" };
        if (this.isStopped()) return { ok: false, refusal: "stopped" };
        const allowed = this.tabs.get(tab) ?? new Set<string>();
        allowed.add(site);
        this.tabs.set(tab, allowed);
        if (command.kind === "back" || command.kind === "forward" || command.kind === "reload") {
            const move =
                command.kind === "back"
                    ? api.tabs.goBack
                    : command.kind === "forward"
                      ? api.tabs.goForward
                      : api.tabs.reload;
            if (!move) return { ok: false, refusal: "failed" };
            const moved = await move.call(api.tabs, tab).then(
                () => true,
                () => false
            );
            if (!moved) return { ok: false, refusal: "failed" };
            await new Promise((resolve) => setTimeout(resolve, 300));
            await this.waitLoaded(tab);
            return this.page(tab, null);
        }
        // Every change is judged from the real element, whatever the chat
        // approved: one that sends, buys, deletes or touches a secret asks here.
        return this.page(tab, opOf(command), site);
    }

    /** The agent in a tab, with its bar, asked one thing (or only where it is). */
    private async page(
        tab: number,
        op: AgentOp | null,
        unasked: string | null = null
    ): Promise<BrowserResult> {
        if (!(await this.inject(tab))) return { ok: false, refusal: "unscriptable" };
        const banner = await this.bar(tab);
        this.unbarLater(tab);
        if (unasked !== null && writes(op)) {
            if (!(await this.confirmed(tab, unasked, op)))
                return { ok: false, refusal: "action-denied" };
            if (this.isStopped()) return { ok: false, refusal: "stopped" };
        }
        // A search of the page is narrowed here, after the filled values are
        // out: narrowing inside the page would answer guesses about them.
        const narrow = op?.op === "snapshot" && this.hidden.active ? op.query : undefined;
        const sent: AgentOp | null = narrow !== undefined ? { op: "snapshot" } : op;
        // A selector on any attribute or position could answer the same guesses,
        // where a page copied a filled value into one.
        if (sent?.op === "read" && this.hidden.active && /[[\\:]/.test(sent.selector ?? ""))
            return { ok: false, refusal: "failed", detail: "use a tag, class or id selector here" };
        // Taken over while the question or the bar was on screen.
        if (this.taken.has(tab)) return { ok: false, refusal: "failed", detail: TAKEN };
        const reply = sent ? await this.ask(tab, sent) : banner;
        if (!reply) return { ok: false, refusal: "failed" };
        if (!reply.ok)
            return {
                ok: false,
                refusal: reply.refusal,
                ...(reply.detail ? { detail: this.scrub(reply.detail) } : {})
            };
        const settled = await this.deps.api.tabs.get(tab).catch(() => null);
        const wanted = narrow?.trim().toLowerCase() ?? "";
        const elements = reply.elements
            ?.map((element) => ({
                ...element,
                name: this.scrub(element.name).slice(0, 200),
                ...(element.value !== undefined
                    ? { value: this.scrub(element.value).slice(0, 200) }
                    : {}),
                ...(element.href !== undefined
                    ? { href: this.scrub(element.href).slice(0, 2048) }
                    : {})
            }))
            .filter(
                (element) =>
                    !wanted ||
                    `${element.name} ${element.href ?? ""}`.toLowerCase().includes(wanted)
            );
        return {
            ok: true,
            tab,
            url: this.scrub(settled?.url ?? reply.url ?? "").slice(0, 4096),
            title: this.scrub(settled?.title ?? reply.title ?? "").slice(0, 500),
            ...(op && reply.text !== undefined
                ? { text: this.scrub(reply.text).slice(0, BROWSER_TEXT_MOST) }
                : {}),
            ...(op && reply.truncated ? { truncated: true } : {}),
            ...(op?.op === "snapshot" && elements ? { elements } : {})
        };
    }

    /** The poll loop. One at a time; ends when disconnected. */
    async loop(): Promise<void> {
        if (this.polling) return;
        this.polling = true;
        const send = this.deps.fetch ?? fetch;
        try {
            await this.migrate().catch(() => undefined);
            for (;;) {
                const { origin, token } = await this.deps.link();
                if (!origin || !token) return;
                // A browser API call between polls keeps a v3 worker alive.
                await this.deps.api.runtime.getPlatformInfo?.().catch(() => undefined);
                const headers = { authorization: `Bearer ${token}` };
                // The sites allowed always, so the chat does not ask again for
                // them. It decides nothing: every command is checked here.
                const sites = (await this.sites()).join(",").slice(0, 8_000);
                const signIns = this.deps.vault
                    ? [
                          ...new Set(
                              (await this.signInGrants()).map((grant) => new URL(grant.origin).host)
                          )
                      ]
                          .join(",")
                          .slice(0, 8_000)
                    : "";
                const reply = await send(`${origin}/api/extension/browser/next`, {
                    headers: {
                        ...headers,
                        "x-polar-sites": sites,
                        [NEVER_HEADER]: (await this.blocked()).join(",").slice(0, 8_000),
                        ...(this.deps.vault
                            ? {
                                  [BROWSER_FEATURES_HEADER]: SIGN_IN_FEATURE,
                                  [SIGN_IN_SITES_HEADER]: signIns
                              }
                            : {})
                    },
                    credentials: "omit",
                    signal: AbortSignal.timeout(POLL_TIMEOUT_MS)
                }).catch(() => null);
                if (!reply || reply.status >= 500 || reply.status === 429) {
                    await new Promise((resolve) => setTimeout(resolve, 5_000));
                    continue;
                }
                // Disconnected, or Polar is not for this account: nothing to wait for.
                if (reply.status === 401 || reply.status === 403) return;
                if (reply.status !== 200) continue;
                const envelope = browserEnvelope.safeParse(await reply.json().catch(() => null));
                if (!envelope.success) continue;
                // Not awaited: a site question can take a minute, and the poll
                // keeps going meanwhile so the server still sees this browser.
                void this.run(envelope.data.command)
                    .catch((): BrowserResult => ({ ok: false, refusal: "failed" }))
                    .then((result) =>
                        send(`${origin}/api/extension/browser/result`, {
                            method: "POST",
                            headers: { ...headers, "content-type": "application/json" },
                            credentials: "omit",
                            body: JSON.stringify({ id: envelope.data.id, result })
                        }).catch(() => null)
                    );
            }
        } finally {
            this.polling = false;
        }
    }
}
