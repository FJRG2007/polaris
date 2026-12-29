/**
 * The one connection a deck has to Polaris, shared by every key on it.
 *
 * Holds the stored credentials, the catalog, the last state Polaris sent for
 * each key and the single state stream that carries it; redraws keys when any
 * of those change; and runs the connect flow the settings screen starts.
 *
 * The stream is held while any key with live state is on screen, restarted
 * (debounced) when what it watches changes, and reconnected with backoff when
 * it drops. A 401 anywhere stops all of it and draws "Sign in" until the deck
 * is connected again; a 429 waits as long as Polaris asked, still online.
 */

import { wordsFor } from "./words";
import { openInDesktopApp } from "./desktop-app";
import { keyImage } from "./render";
import { backoffMs } from "./backoff";
import { joinPath, normalizeAddress } from "./address";
import { InFlight, shows } from "./optimistic";
import {
    alternates,
    faceFor,
    runOptions,
    watchOptions,
    type Binding,
    type KeySettings
} from "./face";
import streamDeck, { type DialAction, type KeyAction } from "@elgato/streamdeck";
import {
    PolarisClient,
    readCredentials,
    Throttled,
    TimedOut,
    Unauthorized,
    type Credentials,
    type DeckAction,
    type DeckAlso,
    type DeckLocked,
    type DeckReleases,
    type DeckState,
    type Link,
    type RunResult
} from "./polaris";

type Instance = {
    readonly action: KeyAction<KeySettings> | DialAction<KeySettings>;
    settings: KeySettings;
    /** "key" draws an image; "dial" draws its touch strip; a "timer" draws
     *  itself, ticking between readings. */
    readonly surface: "key" | "dial" | "timer";
};

/** Where the settings screen's connect flow stands. */
export type Connecting =
    | { readonly phase: "idle" }
    | { readonly phase: "waiting"; readonly userCode: string; readonly url: string }
    | { readonly phase: "failed"; readonly message: string };

/** How long the catalog is trusted before it is asked for again. */
const CATALOGUE_TTL_MS = 10 * 60_000;
/** A burst of keys appearing is one stream restart. */
const RESTART_DEBOUNCE_MS = 400;

class Hub {
    // Set in start(): what the Stream Deck app said about itself is read once
    // the plugin is running, not when this module loads.
    /** Draws a dial's touch strip again when what it knows changes, by action id. */
    readonly dialDraws = new Map<string, () => void>();
    client = new PolarisClient("0.0.0");
    words = wordsFor("en");
    credentials: Credentials | null = null;
    link: Link = "unset";
    connecting: Connecting = { phase: "idle" };
    catalogue: DeckAction[] = [];
    /** The newest releases this Polaris knows of, from the last catalog. */
    latest: DeckReleases | null = null;
    /** What connecting the deck again would allow, from the last catalog. */
    locked: readonly DeckLocked[] = [];
    /** Keys with a press on its way. */
    readonly inFlight = new InFlight();
    #catalogueAt = 0;
    readonly #instances = new Map<string, Instance>();
    readonly #states = new Map<string, DeckState>();
    /** Keys waiting for the second press that confirms them. */
    readonly armed = new Set<string>();
    #stream: AbortController | null = null;
    #restart: ReturnType<typeof setTimeout> | null = null;
    /** What the stream last opened watched, to tell a change from a redraw. */
    #streamed: string | null = null;
    #failures = 0;
    #connectAbort: AbortController | null = null;
    /** Called when the settings screen should be told something changed. */
    onChange: () => void = () => undefined;

    async start(): Promise<void> {
        this.client = new PolarisClient(streamDeck.info.plugin.version);
        this.client.onAddress = () => this.onChange();
        this.words = wordsFor(streamDeck.info.application.language);
        this.credentials = readCredentials(await streamDeck.settings.getGlobalSettings());
        this.link = this.credentials ? "connecting" : "unset";
        if (this.credentials) await this.refreshCatalogue(true);
        // Back from sleep, a held stream is very likely dead without knowing it.
        streamDeck.system.onSystemDidWakeUp(() => this.#scheduleRestart(0));
        this.#redrawAll();
    }

    entry(settings: KeySettings): DeckAction | undefined {
        return settings.action
            ? this.catalogue.find((entry) => entry.id === settings.action)
            : undefined;
    }

    // --- keys -----------------------------------------------------------------

    attach(instance: Instance): void {
        this.#instances.set(instance.action.id, instance);
        void this.#maybeRefresh();
        this.redraw(instance.action.id);
        this.#watchChanged();
    }

    detach(id: string): void {
        this.#instances.delete(id);
        this.#states.delete(id);
        this.inFlight.forget(id);
        this.#watchChanged();
    }

    update(id: string, settings: KeySettings): void {
        const instance = this.#instances.get(id);
        if (!instance) return;
        instance.settings = settings;
        this.#states.delete(id);
        this.redraw(id);
        this.#watchChanged();
    }

    setState(id: string, state: DeckState): void {
        this.#states.set(id, state);
        this.stateAt.set(id, Date.now());
        this.redraw(id);
    }

    /** When each key's state arrived, on the deck's clock: a Polaris timer
     *  counts from it. */
    readonly stateAt = new Map<string, number>();

    state(id: string): DeckState | undefined {
        return this.#states.get(id);
    }

    /** The keys drawing what `also` names: its action, with its settings when
     *  it gives them. A key that alternates draws its side, not a state. */
    keysShowing(also: DeckAlso): string[] {
        const keys: string[] = [];
        for (const [id, instance] of this.#instances) {
            const entry = this.entry(instance.settings);
            if (instance.surface !== "key" || !entry || alternates(instance.settings, entry))
                continue;
            if (shows(also, entry.id, watchOptions(instance.settings, "key"))) keys.push(id);
        }
        return keys;
    }

    redraw(id: string): void {
        const instance = this.#instances.get(id);
        if (instance?.surface === "dial") this.dialDraws.get(id)?.();
        if (!instance || instance.surface !== "key") return;
        const face = faceFor(
            this.link,
            instance.settings,
            this.entry(instance.settings),
            this.#states.get(id),
            this.words,
            this.locked.some((row) => row.id === instance.settings.action)
        );
        const shown = this.armed.has(id)
            ? { ...face, tone: "warn" as const, label: this.words.again }
            : face;
        if (instance.action.isKey()) void instance.action.setImage(keyImage(shown));
    }

    #redrawAll(): void {
        for (const id of this.#instances.keys()) this.redraw(id);
        this.onChange();
    }

    // --- Polaris ----------------------------------------------------------------

    async #maybeRefresh(): Promise<void> {
        if (this.credentials && Date.now() - this.#catalogueAt > CATALOGUE_TTL_MS) {
            await this.refreshCatalogue(false);
        }
    }

    /** Store the credentials as Stream Deck's global settings, which hold plain JSON only. */
    #keep(credentials: Credentials): Promise<void> {
        const { instance, ...rest } = credentials;
        if (!instance) return streamDeck.settings.setGlobalSettings(rest);
        const { localCaSha256, ...known } = instance;
        return streamDeck.settings.setGlobalSettings({
            ...rest,
            instance: {
                ...known,
                addresses: [...instance.addresses],
                ...(localCaSha256 ? { localCaSha256: [...localCaSha256] } : {})
            }
        });
    }

    /**
     * Keep what Polaris says about itself current with the key: a deck connected
     * before Polaris described itself has no local addresses, and a local address
     * can move. Asked over the usual address that just answered.
     */
    async #learnInstance(credentials: Credentials): Promise<void> {
        const instance = await this.client.relearn(credentials);
        if (!instance || this.credentials !== credentials) return;
        this.credentials = { ...credentials, instance };
        await this.#keep(this.credentials);
    }

    async refreshCatalogue(force: boolean): Promise<void> {
        const credentials = this.credentials;
        if (!credentials) return;
        if (!force && Date.now() - this.#catalogueAt < 5_000) return;
        this.#catalogueAt = Date.now();
        try {
            const listing = await this.client.listing(credentials);
            this.catalogue = listing.actions;
            this.latest = listing.latest;
            this.locked = listing.locked;
            this.link = "online";
            void this.#learnInstance(credentials);
        } catch (caught) {
            this.#failed(caught);
        }
        this.#redrawAll();
        this.#watchChanged();
    }

    #failed(caught: unknown): void {
        if (caught instanceof Unauthorized) {
            this.link = "unauthorized";
            this.#stopStream();
        } else if (caught instanceof Throttled) {
            this.link = "online";
            streamDeck.logger.info(`Polaris asked to wait ${caught.retryMs}ms: ${caught.message}`);
        } else {
            this.link = "offline";
            streamDeck.logger.warn(`Polaris could not be reached: ${String(caught)}`);
        }
    }

    /** Run a key's action, or the other one a gesture is set to. The caller
     *  shows OK or the alert. A dial's push says so, for an entry that does
     *  something else pushed than turned; a toggle says where its key showed
     *  the press going (`on`). */
    async run(
        id: string,
        step?: number,
        binding?: Binding | null,
        push?: boolean,
        on?: boolean
    ): Promise<RunResult | null> {
        const instance = this.#instances.get(id);
        const credentials = this.credentials;
        const action = binding ? binding.action : instance?.settings.action;
        if (!instance || !action || !credentials) return null;
        // Another entry's state is not this key's: only the key's own is kept.
        const own = !binding || binding.action === instance.settings.action;
        try {
            const result = await this.client.run(
                credentials,
                action,
                binding ? runOptions(binding) : runOptions(instance.settings),
                step,
                push,
                on
            );
            if (this.link !== "online") {
                this.link = "online";
                this.#redrawAll();
            }
            // A key with a press on its way is drawn when that press settles:
            // drawn here, an earlier press's answer would flick it back over
            // the newer press's face.
            if (result.ok && result.state && own && !this.inFlight.busy(id))
                this.setState(id, result.state);
            if (!result.ok) streamDeck.logger.info(`Polaris refused ${action}: ${result.message}`);
            return result;
        } catch (caught) {
            // No answer in time is this press failing, not Polaris being gone:
            // the key goes back, and the stream says what really happened.
            if (caught instanceof TimedOut) {
                streamDeck.logger.warn(`Polaris did not answer ${action} in time`);
                return { ok: false, message: "timeout" };
            }
            this.#failed(caught);
            this.#redrawAll();
            return caught instanceof Throttled ? { ok: false, message: caught.message } : null;
        }
    }

    /** Open a page of this Polaris: in the desktop app when there is one, else the browser. */
    async open(path: string): Promise<boolean> {
        const url = this.credentials ? joinPath(this.credentials.address, path) : null;
        if (!url) return false;
        if (!(await openInDesktopApp(url))) await streamDeck.system.openUrl(url);
        return true;
    }

    // --- the state stream -------------------------------------------------------

    #watched(): { key: string; action: string; options: Record<string, unknown> }[] {
        const watched = [];
        for (const [id, instance] of this.#instances) {
            const entry = this.entry(instance.settings);
            if (entry?.live)
                watched.push({
                    key: id,
                    action: entry.id,
                    options: watchOptions(instance.settings, instance.surface)
                });
        }
        return watched.slice(0, 64);
    }

    /** Restart the stream only when what it would watch is not what it does. */
    #watchChanged(): void {
        if (JSON.stringify(this.#watched()) !== this.#streamed) this.#scheduleRestart();
    }

    #scheduleRestart(delay = RESTART_DEBOUNCE_MS): void {
        if (this.#restart) clearTimeout(this.#restart);
        this.#restart = setTimeout(() => {
            this.#restart = null;
            void this.#runStream();
        }, delay);
    }

    #stopStream(): void {
        this.#stream?.abort();
        this.#stream = null;
    }

    async #runStream(): Promise<void> {
        this.#stopStream();
        const credentials = this.credentials;
        const watched = this.#watched();
        this.#streamed = JSON.stringify(watched);
        if (!credentials || watched.length === 0 || this.link === "unauthorized") return;
        const controller = new AbortController();
        this.#stream = controller;
        try {
            await this.client.stream(
                credentials,
                watched,
                (readings) => {
                    this.#failures = 0;
                    if (this.link !== "online") {
                        this.link = "online";
                        this.#redrawAll();
                    }
                    for (const reading of readings)
                        if (!this.inFlight.hold(reading.key, reading.state))
                            this.setState(reading.key, reading.state);
                },
                controller.signal
            );
            // Polaris ends a stream every few minutes on purpose; carry on.
            if (!controller.signal.aborted) this.#scheduleRestart(1_000);
        } catch (caught) {
            if (controller.signal.aborted) return;
            this.#failed(caught);
            this.#redrawAll();
            // Read again: #failed may just have changed it.
            if (caught instanceof Throttled) this.#scheduleRestart(caught.retryMs);
            else if ((this.link as Link) !== "unauthorized") {
                this.#failures += 1;
                this.#scheduleRestart(backoffMs(this.#failures));
            }
        }
    }

    // --- connecting -------------------------------------------------------------

    /** Start connecting to the Polaris at `typed`, from the settings screen. */
    async connect(typed: string): Promise<void> {
        const address = normalizeAddress(typed);
        if (!address) {
            this.connecting = { phase: "failed", message: "address" };
            this.onChange();
            return;
        }
        this.#connectAbort?.abort();
        const abort = new AbortController();
        this.#connectAbort = abort;
        try {
            const opened = await this.client.open(address);
            const url = joinPath(address, opened.approvePath) ?? address;
            this.connecting = { phase: "waiting", userCode: opened.userCode, url };
            this.onChange();
            if (!(await openInDesktopApp(url))) await streamDeck.system.openUrl(url);
            const until = Date.parse(opened.expiresAt);
            while (!abort.signal.aborted && Date.now() < until) {
                await new Promise((resolve) => setTimeout(resolve, Math.max(1000, opened.pollMs)));
                if (abort.signal.aborted) return;
                const claimed = await this.client.claim(address, opened.deviceCode);
                if (claimed.status === "pending") continue;
                if (claimed.status === "approved") {
                    // Connecting again replaces the key this deck held; the old one
                    // is revoked once the new one is safely kept, never before.
                    const replaced = this.credentials;
                    this.credentials = {
                        address,
                        token: claimed.token,
                        keyId: claimed.keyId,
                        account: claimed.account.name || claimed.account.email,
                        ...(await this.client
                            .learn(address)
                            .then((instance) => (instance ? { instance } : {})))
                    };
                    await this.#keep(this.credentials);
                    if (replaced && replaced.keyId !== claimed.keyId) {
                        await this.client.end(replaced).catch((caught: unknown) => {
                            streamDeck.logger.warn(`Polaris did not revoke the replaced key: ${String(caught)}`);
                        });
                    }
                    this.connecting = { phase: "idle" };
                    this.#failures = 0;
                    await this.refreshCatalogue(true);
                    this.#scheduleRestart(0);
                    return;
                }
                this.connecting = { phase: "failed", message: claimed.status };
                this.onChange();
                return;
            }
            if (!abort.signal.aborted) {
                this.connecting = { phase: "failed", message: "expired" };
                this.onChange();
            }
        } catch (caught) {
            if (abort.signal.aborted) return;
            streamDeck.logger.warn(`Connecting failed: ${String(caught)}`);
            this.connecting = { phase: "failed", message: "unreachable" };
            this.onChange();
        }
    }

    cancelConnect(): void {
        this.#connectAbort?.abort();
        this.#connectAbort = null;
        this.connecting = { phase: "idle" };
        this.onChange();
    }

    /** Forget the key here, and ask Polaris to revoke it. */
    async disconnect(): Promise<void> {
        const credentials = this.credentials;
        this.#stopStream();
        this.credentials = null;
        this.link = "unset";
        this.catalogue = [];
        this.latest = null;
        this.locked = [];
        this.#states.clear();
        await streamDeck.settings.setGlobalSettings({});
        this.#redrawAll();
        if (credentials) {
            await this.client.end(credentials).catch((caught: unknown) => {
                streamDeck.logger.warn(`Polaris did not revoke the key: ${String(caught)}`);
            });
        }
    }
}

export const hub = new Hub();
