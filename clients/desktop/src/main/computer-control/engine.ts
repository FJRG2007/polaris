/**
 * One step of Polar on this computer, and the rules it runs under. The rules are
 * enforced here, on the computer: the server only asks.
 *
 * - Nothing runs until the person turned it on here.
 * - One task holds the computer at a time.
 * - Every look and every act is checked against the app that owns the window
 *   (`shared/computer-access`), on the windows as they are at that moment.
 * - Somebody using the mouse or keyboard comes first: the step waits, then asks
 *   the model to look again.
 * - Stop ends the task and lets go of every key.
 *
 * No `electron` import: the system, the screen and the person are handed in.
 */

import * as view from "@/shared/computer-screen";
import * as access from "@/shared/computer-access";
import { isAllowWords } from "../../../../../dashboard/packages/core/src/computer-words";
import type { ControlInput, PixelRect } from "@/shared/remote-control";
import type { ComputerAction, ComputerAnswer, ComputerMark, ComputerOp, ComputerRefusal } from "../../../../../dashboard/packages/core/src/computer-control";

/** The screen as a live conversation is shown it. */
export interface ComputerGlance {
    /** JPEG in base64; null when nothing may be shown. */
    readonly image: string | null;
    /** The window and its elements, for a model that takes no images. */
    readonly text: string | null;
    readonly app: string | null;
    readonly blocked: "off" | "protected" | "not-allowed" | null;
}

export interface Eye {
    windows(): Promise<view.EyeWindow[]>;
    tree(handle: number): Promise<view.EyeElement[]>;
    capture(area: PixelRect, maxWidth: number, parts: readonly PixelRect[], masks: readonly PixelRect[]): Promise<{ data: string; width: number; height: number; } | null>;
    state(): Promise<view.EyeState | null>;
    focus(handle: number): Promise<void>;
    /** The addresses of the documents a window shows. */
    page(handle: number): Promise<string[]>;
}

/** The mouse and keyboard. `release` lets go of everything held. */
export interface Hands {
    move(x: number, y: number): void;
    apply(events: readonly ControlInput[]): void;
    /** Settled once the characters are on their way, where that takes a while. */
    type(text: string): void | Promise<void>;
    release(): void;
    close(): void;
}

export interface StartApp {
    readonly name: string;
    /** The program it starts. */
    readonly path: string;
    readonly shortcut: string;
}

export interface EngineDeps {
    readonly platform: access.Platform;
    /** Programs of Polaris itself. */
    readonly own: readonly string[];
    /** The addresses Polaris is served from: its pages are never used. */
    readonly selfAddresses: () => readonly string[];
    readonly enabled: () => boolean;
    readonly eye: () => Eye;
    /** Null when the system would not give the keyboard and the stop key. */
    readonly hands: () => Hands | null;
    readonly kept: () => ReadonlyMap<string, "always" | "deny">;
    readonly keep: (key: string, answer: "always" | "deny", name: string) => void;
    /** Every kept answer with its app's name, and forgetting one. */
    readonly grants: () => { key: string; name: string; answer: "always" | "deny"; }[];
    readonly forget: (key: string) => void;
    /** Null when the prompt was closed or left unanswered. */
    readonly ask: (name: string, canAlways: boolean) => Promise<access.AppChoice | null>;
    readonly startApps: () => Promise<StartApp[]>;
    readonly launch: (app: StartApp) => Promise<void>;
    readonly draw: (marks: readonly view.DrawnMark[], screen: PixelRect) => void;
    /** Shown while a task holds the computer; null hides it. */
    readonly indicator: (appName: string | null) => void;
    readonly now: () => number;
    readonly sleep: (ms: number) => Promise<void>;
}

const LOOK_WIDTH = 1_280;
const GLANCE_WIDTH = 768;
/** A task that asks nothing for this long gives the computer up. */
const TASK_IDLE_MS = 3 * 60_000;
const QUIET_MS = 1_500;
const WAIT_FOR_PERSON_MS = 30_000;
const TEXT_CHUNK = 20;

class Refused extends Error {
    constructor(readonly code: ComputerRefusal, readonly app?: string, readonly typed?: number) {
        super(code);
    }
}

interface Task {
    readonly id: string;
    readonly allowed: Set<string>;
    stopped: boolean;
    /** Paused by the person: nothing is pressed until they resume. */
    held: boolean;
    /** The instruction the step running belongs to. */
    epoch: number;
    lastUsed: number;
    ownInputAt: number;
    mapping: view.Mapping | null;
    elements: ReadonlyMap<string, view.EyeElement>;
    /** The window the elements belong to, where it was, and whether the look
     *  showed the whole screen instead. */
    window: number | null;
    bounds: PixelRect | null;
    wholeScreen: boolean;
    unknownSite: boolean;
    hands: Hands | null;
    pointer: "instant" | "smooth" | "slow";
    /** The window that was in front before the task touched anything. */
    before: number | null;
}

/** The app of a window: its program decides, its file name is what it is called. */
export function appOf(window: Pick<view.EyeWindow, "path" | "className" | "name">): access.AppIdentity {
    const program = access.programName(window.path);
    return { id: window.path, name: window.name || program.charAt(0).toUpperCase() + program.slice(1), className: window.className };
}

const matches = (wanted: string, name: string) => name.toLowerCase() === wanted.toLowerCase() || name.toLowerCase().includes(wanted.toLowerCase());

export class ComputerEngine {
    #task: Task | null = null;
    #queue: Promise<unknown> = Promise.resolve();
    /** Moved by every new instruction. */
    #epoch = 0;

    constructor(private readonly deps: EngineDeps) {}

    /** The app Polar may use now, for the screen. */
    get active(): boolean {
        return this.#task !== null && !this.#task.stopped;
    }

    /**
     * What a live conversation is shown, without asking anything and without
     * holding the computer: only apps already allowed, everything else painted
     * over, and nothing at all while a protected app is in front.
     */
    glance(image: boolean, sent = false): Promise<ComputerGlance> {
        const next = this.#queue.then(() => this.#glance(image, sent));
        this.#queue = next.catch(() => undefined);
        return next;
    }

    async #glance(wanted: boolean, sent: boolean): Promise<ComputerGlance> {
        const none = (blocked: ComputerGlance["blocked"]): ComputerGlance => ({ image: null, text: null, app: null, blocked });
        // A window the person sends with the shortcut is theirs to send, whether or
        // not Polar may use the computer.
        if (!sent && !this.deps.enabled()) return none("off");
        const eye = this.deps.eye();
        const state = await eye.state();
        if (!state || state.locked) return none("protected");
        const windows = await eye.windows();
        const own = (window: view.EyeWindow) => access.standingOf(appOf(window), this.deps.platform, this.deps.own) === "never";
        const usable = (window: view.EyeWindow) => !window.through && !window.unseen && window.path !== "";
        // Polaris's own window in front is the bar being spoken to.
        let front = windows.find((window) => window.front);
        if (front && this.deps.own.some((id) => id.toLowerCase() === front!.path.toLowerCase())) front = undefined;
        front ??= windows.find((window) => usable(window) && !own(window));
        if (!front) return none("not-allowed");
        if (own(front) || (await this.#siteOf(front)) === "own") return none("protected");
        const app = appOf(front);
        // A window the person sends with the shortcut is theirs to send; one Polar
        // merely looks at needs the app allowed.
        const task = sent ? { allowed: new Set([access.appKey(app, this.deps.platform)]) } : (this.#task ?? { allowed: new Set<string>() });
        if (this.#decision(task, app).kind !== "allow") return { ...none("not-allowed"), app: app.name };
        const elements = await eye.tree(front.handle).catch(() => [] as view.EyeElement[]);
        const listed = view.elementLines(elements, view.mappingFor(front.bounds, GLANCE_WIDTH), 4_000);
        const shot = wanted ? await this.#capture(task, front.bounds, windows, elements, GLANCE_WIDTH) : null;
        return { image: shot?.data ?? null, text: `Window: ${front.title.slice(0, 200)} (${app.name})\n${listed.text}`, app: app.name, blocked: null };
    }

    /** One step. Steps run one after another; Stop does not wait its turn. */
    run(taskId: string, op: ComputerOp): Promise<ComputerAnswer> {
        // The list of apps is read and trimmed whoever holds the computer.
        if (op.kind === "grants") return Promise.resolve({ ok: true, text: "", grants: this.deps.grants().slice(0, 500) });
        if (op.kind === "revoke") {
            this.deps.forget(op.key);
            this.#task?.allowed.delete(op.key);
            return Promise.resolve({ ok: true, text: "" });
        }
        if (op.kind === "hold" || op.kind === "redirect" || op.kind === "stop") return Promise.resolve(this.#steer(taskId, op));
        const epoch = this.#epoch;
        const next = this.#queue.then(() => this.#run(taskId, op, epoch));
        this.#queue = next.catch(() => undefined);
        return next;
    }

    /** What the person says about the task holding the computer, heard at once. */
    #steer(taskId: string, op: Extract<ComputerOp, { kind: "hold" | "redirect" | "stop"; }>): ComputerAnswer {
        const task = this.#task;
        if (!task || task.id !== taskId) return { ok: false, code: "stale" };
        if (op.kind === "stop") this.stop();
        else if (op.kind === "hold") {
            task.held = op.held;
            if (op.held) task.hands?.release();
        } else {
            this.#epoch += 1;
            task.hands?.release();
            // A stopped task ends here, so the new instruction can use the computer.
            if (task.stopped) this.#task = null;
            else task.held = false;
        }
        return { ok: true, text: "" };
    }

    /** Refuse the step running once a newer instruction or a Stop has arrived. */
    #current(task: Task): void {
        if (task.stopped) throw new Refused("stopped");
        if (task.epoch !== this.#epoch) throw new Refused("redirected");
    }

    /** Stop, from the button, a key, or turning it off. The task stays refused
     *  until it ends, so a step already on its way does nothing. */
    stop(): void {
        const task = this.#task;
        if (!task || task.stopped) return;
        task.stopped = true;
        this.#drop(task);
    }

    #drop(task: Task): void {
        task.hands?.release();
        task.hands?.close();
        task.hands = null;
        this.deps.indicator(null);
    }

    async #run(taskId: string, op: Exclude<ComputerOp, { kind: "hold" | "redirect" | "stop" | "grants" | "revoke"; }>, epoch: number): Promise<ComputerAnswer> {
        try {
            if (op.kind === "end") {
                if (this.#task?.id === taskId) {
                    const before = op.restore ? this.#task.before : null;
                    if (before !== null) await this.deps.eye().focus(before).catch(() => undefined);
                    this.#drop(this.#task);
                    this.#task = null;
                }
                return { ok: true, text: "" };
            }
            if (!this.deps.enabled()) throw new Refused("off");
            if (epoch !== this.#epoch) throw new Refused("redirected");
            const task = this.#claim(taskId);
            task.epoch = epoch;
            const state = await this.deps.eye().state();
            if (!state) throw new Refused("failed");
            if (state.locked) {
                this.stop();
                throw new Refused("locked");
            }
            const answer = await this.#step(task, op, state);
            task.lastUsed = this.deps.now();
            return answer;
        } catch (error) {
            if (error instanceof Refused)
                return { ok: false, code: error.code, ...(error.app ? { app: error.app } : {}), ...(error.typed !== undefined ? { typed: error.typed } : {}) };
            console.warn("computer: a step failed", error);
            return { ok: false, code: "failed" };
        }
    }

    #claim(taskId: string): Task {
        const held = this.#task;
        if (held && held.id === taskId) {
            if (held.stopped) throw new Refused("stopped");
            return held;
        }
        if (held && !held.stopped && this.deps.now() - held.lastUsed < TASK_IDLE_MS) throw new Refused("busy");
        if (held) this.#drop(held);
        this.#task = { id: taskId, allowed: new Set(), stopped: false, held: false, epoch: this.#epoch, lastUsed: this.deps.now(), ownInputAt: 0, mapping: null, elements: new Map(), window: null, bounds: null, wholeScreen: false, unknownSite: false, hands: null, pointer: "instant", before: null };
        return this.#task;
    }

    async #step(task: Task, op: Exclude<ComputerOp, { kind: "end" | "hold" | "redirect" | "stop" | "grants" | "revoke"; }>, state: view.EyeState): Promise<ComputerAnswer> {
        switch (op.kind) {
            case "list_apps":
                return this.#list();
            case "look":
                return this.#look(task, state, op);
            case "act":
                task.pointer = op.pointer ?? "instant";
                await this.#yieldToPerson(task);
                await this.#act(task, op.step);
                return this.#look(task, state, { image: op.image, screen: false });
            case "open_app":
                await this.#open(task, op.app);
                return this.#look(task, state, { image: op.image, screen: false });
            case "point":
                return this.#point(task, state, op.marks);
        }
    }

    #decision(task: Pick<Task, "allowed">, app: access.AppIdentity): access.AppDecision {
        return access.decideApp(app, this.deps.platform, { kept: this.deps.kept(), task: task.allowed }, this.deps.own);
    }

    #allowed(task: Pick<Task, "allowed">) {
        return (app: access.AppIdentity) => this.#decision(task, app).kind === "allow";
    }

    async #siteOf(window: view.EyeWindow): Promise<"own" | "other" | "unknown"> {
        if (!view.isBrowser(access.programName(window.path))) return "other";
        const urls = await this.deps.eye().page(window.handle).catch(() => [] as string[]);
        return view.siteOf(urls, this.deps.selfAddresses());
    }

    /** A browser showing Polaris could answer Polar's own cards: never used. */
    async #refuseOwnPage(window: view.EyeWindow): Promise<void> {
        if ((await this.#siteOf(window)) === "own") throw new Refused("protected", appOf(window).name);
    }

    /** Ask for an app when it needs asking, and refuse it when it is not to be used. */
    async #require(task: Task, app: access.AppIdentity): Promise<void> {
        const decision = this.#decision(task, app);
        if (decision.kind === "allow") return;
        if (decision.kind === "refuse") throw new Refused(decision.reason === "denied" ? "denied" : "protected", app.name);
        const choice = await this.deps.ask(app.name, decision.canAlways);
        if (task.stopped) throw new Refused("stopped");
        if (choice === null) throw new Refused("denied", app.name);
        const key = access.appKey(app, this.deps.platform);
        if (choice === "deny") {
            this.deps.keep(key, "deny", app.name);
            throw new Refused("denied", app.name);
        }
        task.allowed.add(key);
        if (choice === "always" && decision.canAlways) this.deps.keep(key, "always", app.name);
        // The prompt took the click: that input was the person answering Polar.
        task.ownInputAt = this.deps.now();
    }

    async #list(): Promise<ComputerAnswer> {
        const protectedApp = (app: access.AppIdentity) => access.standingOf(app, this.deps.platform, this.deps.own) === "never";
        const running = (await this.deps.eye().windows()).filter((window) => window.path).map(appOf).filter((app) => !protectedApp(app));
        const installed = (await this.deps.startApps()).filter((app) => !protectedApp({ id: app.path, name: app.name }));
        const open = [...new Set(running.map((app) => app.name))];
        const text = [`Open: ${open.join(", ") || "none"}`, `Installed: ${[...new Set(installed.map((app) => app.name))].slice(0, 200).join(", ")}`].join("\n");
        return { ok: true, text: text.slice(0, 40_000) };
    }

    async #look(task: Task, state: view.EyeState, op: { app?: string | undefined; screen?: boolean | undefined; image: boolean; }): Promise<ComputerAnswer> {
        const eye = this.deps.eye();
        let windows = await eye.windows();
        const usable = (window: view.EyeWindow) => !window.through && !window.unseen && window.path !== "" && access.standingOf(appOf(window), this.deps.platform, this.deps.own) !== "never";
        let target = op.app
            ? windows.find((window) => usable(window) && (matches(op.app!, appOf(window).name) || matches(op.app!, window.title)))
            : windows.find((window) => window.front);
        if (op.app && !target) throw new Refused("stale", op.app);
        // Polaris in front (the bar that sent the request): the window under it.
        if (!op.app && (!target || access.standingOf(appOf(target), this.deps.platform, this.deps.own) === "never")) target = windows.find(usable);
        if (!target) throw new Refused("stale");
        await this.#refuseOwnPage(target);
        const app = appOf(target);
        await this.#require(task, app);
        task.before ??= windows.find((window) => window.front)?.handle ?? null;
        if (op.app) await eye.focus(target.handle);
        this.deps.indicator(app.name);
        windows = await eye.windows();
        const handle = target.handle;
        const current = windows.find((window) => window.handle === handle) ?? target;
        const area = op.screen ? state.screen : current.bounds;
        const mapping = view.mappingFor(area, LOOK_WIDTH);
        const elements = await eye.tree(handle).catch(() => [] as view.EyeElement[]);
        const listed = view.elementLines(elements, mapping, 30_000);
        task.mapping = mapping;
        task.elements = listed.ids;
        task.window = handle;
        task.bounds = current.bounds;
        task.wholeScreen = op.screen === true;
        task.unknownSite = (await this.#siteOf(current)) === "unknown";
        const system = this.deps.platform === "darwin" ? "\nThis computer is a Mac: shortcuts use cmd, as in cmd+s." : "";
        const head = `Window: ${current.title.slice(0, 200)} (${app.name})\nImage size: ${Math.round(area.width * mapping.scale)}x${Math.round(area.height * mapping.scale)}${system}`;
        const body = listed.text || "This window lists no elements. Use coordinates from the image.";
        const image = op.image ? await this.#capture(task, area, windows, elements) : null;
        const focus = (await eye.state())?.focus ?? null;
        const size = (value: number) => Math.round(value * mapping.scale);
        const scene = {
            elements: [...listed.ids].map(([id, element]) => {
                const from = view.toImage(mapping, element.bounds.x, element.bounds.y);
                const box: [number, number, number, number] = [from.x, from.y, size(element.bounds.width), size(element.bounds.height)];
                return { id, role: element.type.slice(0, 40), name: element.name.slice(0, 200), box };
            }),
            focus: focus ? { role: focus.role.slice(0, 40), name: focus.name.slice(0, 200) } : null,
            unknownSite: task.unknownSite
        };
        return { ok: true, text: `${head}\n${body}`, app: app.name, scene, ...(image ? { image } : {}) };
    }

    /** A screenshot of only the allowed apps. Taken again if the windows moved
     *  while it was taken; none at all if they keep moving. */
    async #capture(task: Pick<Task, "allowed">, area: PixelRect, windows: view.EyeWindow[], elements: readonly view.EyeElement[], width = LOOK_WIDTH) {
        // A browser showing Polaris is painted over like an app nobody allowed.
        const own = new Set<number>();
        for (const window of windows) if ((await this.#siteOf(window)) === "own") own.add(window.handle);
        const parts = (list: view.EyeWindow[]) =>
            access.visibleParts(
                list.filter((window) => !window.unseen).map((window) => ({ app: own.has(window.handle) ? { id: "", name: "" } : appOf(window), bounds: window.bounds })),
                this.#allowed(task),
                area
            );
        const masks = elements.filter((element) => element.password).map((element) => element.bounds);
        let before = parts(windows);
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const shot = await this.deps.eye().capture(area, width, before, masks);
            const after = parts(await this.deps.eye().windows());
            if (JSON.stringify(after) === JSON.stringify(before)) return shot;
            before = after;
        }
        return null;
    }

    async #yieldToPerson(task: Task): Promise<void> {
        const eye = this.deps.eye();
        const started = this.deps.now();
        let waited = false;
        for (;;) {
            const state = await eye.state();
            this.#current(task);
            if (!state || state.locked) throw new Refused("locked");
            const since = waited ? Number.POSITIVE_INFINITY : this.deps.now() - task.ownInputAt;
            // Where the system tells the person's input apart, only that counts.
            const active = state.personMs === undefined ? view.personActive(state.idleMs, since, QUIET_MS) : state.personMs < Math.min(QUIET_MS, since);
            if (!task.held && !active) break;
            if (this.deps.now() - started > WAIT_FOR_PERSON_MS) throw new Refused("paused");
            waited = true;
            await this.deps.sleep(250);
        }
        // What was on screen may have moved while they worked.
        if (waited) throw new Refused("paused");
    }

    #hands(task: Task): Hands {
        this.#current(task);
        task.hands ??= this.deps.hands();
        if (!task.hands) throw new Refused("unsupported");
        return task.hands;
    }

    /** Refuse a point whose front window, now, is not an allowed app. */
    async #requirePoint(task: Task, point: { x: number; y: number; }): Promise<void> {
        const eye = this.deps.eye();
        const under = (list: view.EyeWindow[]) =>
            list.find((window) => !window.through && point.x >= window.bounds.x && point.y >= window.bounds.y
                && point.x < window.bounds.x + window.bounds.width && point.y < window.bounds.y + window.bounds.height);
        const first = under(await eye.windows());
        if (!first) throw new Refused("stale");
        await this.#refuseOwnPage(first);
        await this.#require(task, appOf(first));
        const now = under(await eye.windows());
        if (!now || !this.#allowed(task)(appOf(now))) throw new Refused("stale");
    }

    /** Refuse typing unless the window with the keyboard is an allowed app. */
    async #requireFront(task: Task): Promise<view.EyeWindow> {
        const front = (await this.deps.eye().windows()).find((window) => window.front);
        if (!front) throw new Refused("stale");
        await this.#refuseOwnPage(front);
        await this.#require(task, appOf(front));
        return front;
    }

    /** A place from the last look, only while its window is still where it was. */
    async #locate(task: Task, element: string | undefined, x: number | undefined, y: number | undefined): Promise<{ x: number; y: number; } | null> {
        let found: view.EyeElement | undefined;
        if (element) {
            found = task.elements.get(element);
            if (!found) throw new Refused("stale");
        } else if (x === undefined || y === undefined) return null;
        const windows = await this.deps.eye().windows();
        if (found || !task.wholeScreen) {
            const now = windows.find((window) => window.handle === task.window);
            if (!now || JSON.stringify(now.bounds) !== JSON.stringify(task.bounds)) throw new Refused("stale");
        }
        const at = found ? view.centerOf(found.bounds) : task.mapping ? view.toScreen(task.mapping, x!, y!) : null;
        if (!at) throw new Refused("stale");
        if (found) {
            // Another allowed window over the element since: not what would be clicked.
            const top = windows.find((window) => !window.through && at.x >= window.bounds.x && at.y >= window.bounds.y
                && at.x < window.bounds.x + window.bounds.width && at.y < window.bounds.y + window.bounds.height);
            if (top && top.handle !== task.window && this.#allowed(task)(appOf(top))) throw new Refused("stale");
        }
        return at;
    }

    /** In a browser whose page cannot be read, nothing that allows is pressed. */
    #refuseAllowing(task: Task, name: string | undefined): void {
        if (task.unknownSite && name && isAllowWords(name)) throw new Refused("protected");
    }

    /** The name of the smallest element of the last look under a point of the screen. */
    #nameAt(task: Task, at: { x: number; y: number; }): string | undefined {
        let found: view.EyeElement | undefined;
        for (const element of task.elements.values()) {
            const { x, y, width, height } = element.bounds;
            if (at.x < x || at.y < y || at.x >= x + width || at.y >= y + height) continue;
            if (!found || width * height < found.bounds.width * found.bounds.height) found = element;
        }
        return found?.name;
    }

    /** The pointer to a place, slowly enough to follow when the person wants. */
    async #move(task: Task, at: { x: number; y: number; }): Promise<void> {
        const hands = this.#hands(task);
        const steps = task.pointer === "slow" ? 30 : task.pointer === "smooth" ? 10 : 1;
        const from = steps > 1 ? ((await this.deps.eye().state())?.cursor ?? null) : null;
        if (from) {
            for (let step = 1; step < steps; step += 1) {
                this.#current(task);
                hands.move(Math.round(from.x + ((at.x - from.x) * step) / steps), Math.round(from.y + ((at.y - from.y) * step) / steps));
                await this.deps.sleep(16);
            }
        }
        this.#current(task);
        hands.move(at.x, at.y);
        // What is under the place may have changed on the way.
        if (from) await this.#requirePoint(task, at);
    }

    async #click(task: Task, at: { x: number; y: number; }, button: 0 | 2, times: number): Promise<void> {
        this.#refuseAllowing(task, this.#nameAt(task, at));
        await this.#requirePoint(task, at);
        await this.#move(task, at);
        const hands = this.#hands(task);
        for (let time = 0; time < times; time += 1)
            hands.apply([{ t: "button", b: button, down: true }, { t: "button", b: button, down: false }]);
    }

    async #act(task: Task, step: ComputerAction): Promise<void> {
        if (step.action === "wait") {
            await this.deps.sleep(step.ms ?? 1_000);
            return;
        }
        const at = await this.#locate(task, step.element, step.x, step.y);
        switch (step.action) {
            case "click":
            case "double_click":
            case "right_click":
                if (!at) throw new Refused("stale");
                await this.#click(task, at, step.action === "right_click" ? 2 : 0, step.action === "double_click" ? 2 : 1);
                break;
            case "drag": {
                const end = step.toX === undefined || step.toY === undefined || !task.mapping ? null : view.toScreen(task.mapping, step.toX, step.toY);
                if (!at || !end) throw new Refused("stale");
                this.#refuseAllowing(task, this.#nameAt(task, end));
                this.#refuseAllowing(task, this.#nameAt(task, at));
                await this.#requirePoint(task, end);
                await this.#requirePoint(task, at);
                const hands = this.#hands(task);
                hands.move(at.x, at.y);
                hands.apply([{ t: "button", b: 0, down: true }]);
                hands.move(end.x, end.y);
                hands.apply([{ t: "button", b: 0, down: false }]);
                break;
            }
            case "scroll": {
                if (at) {
                    await this.#requirePoint(task, at);
                    this.#hands(task).move(at.x, at.y);
                } else await this.#requireFront(task);
                const amount = step.amount ?? 3;
                const direction = step.direction ?? "down";
                this.#hands(task).apply([{ t: "wheel", dx: direction === "left" ? -amount : direction === "right" ? amount : 0, dy: direction === "up" ? -amount : direction === "down" ? amount : 0 }]);
                break;
            }
            case "type":
            case "keys": {
                if (step.element && task.elements.get(step.element)?.password) throw new Refused("password");
                const events = step.action === "keys" ? view.chordEvents(step.keys ?? "", this.deps.platform) : null;
                if (step.action === "keys" && !events) throw new Refused("unsupported");
                if (at) await this.#click(task, at, 0, 1);
                const front = await this.#requireFront(task);
                const state = await this.deps.eye().state();
                if (state?.password !== false && step.action === "type") throw new Refused("password");
                if (events) {
                    this.#refuseAllowing(task, state?.focus?.name);
                    this.#hands(task).apply(events);
                } else await this.#type(task, front, step.text ?? "", at !== null);
                break;
            }
        }
        task.ownInputAt = this.deps.now();
    }

    /**
     * Typed in pieces, each one after looking again: Stop, the person, and that
     * the keyboard is still where the first piece went. A piece ends at a line
     * break or a tab, which can move the keyboard elsewhere.
     */
    async #type(task: Task, into: view.EyeWindow, text: string, clicked: boolean): Promise<void> {
        const eye = this.deps.eye();
        const pieces = text.match(new RegExp(`[^\\n\\t]{1,${TEXT_CHUNK}}[\\n\\t]?|[\\n\\t]`, "g")) ?? [];
        // The click before this may still be on its way to the pointer.
        if (clicked) await this.deps.sleep(150);
        const cursor = (await eye.state())?.cursor ?? null;
        const started = this.deps.now();
        let typed = 0;
        const stop = (code: ComputerRefusal, app?: string): never => {
            task.hands?.release();
            throw new Refused(code, app, typed);
        };
        for (const piece of pieces) {
            if (typed > 0) await this.deps.sleep(0);
            const state = await eye.state();
            const front = (await eye.windows()).find((window) => window.front);
            if (task.stopped) stop("stopped");
            if (task.epoch !== this.#epoch) stop("redirected");
            if (task.held) stop("paused");
            if (!state || state.locked) stop("locked");
            const moved = cursor && state!.cursor && (cursor.x !== state!.cursor.x || cursor.y !== state!.cursor.y);
            // A key the person pressed between two pieces, where it can be told
            // from Polar's own; else whatever the system saw after the last one.
            const pressed = state!.personMs === undefined
                ? view.personActive(state!.idleMs, this.deps.now() - task.ownInputAt, QUIET_MS)
                : state!.personMs < Math.min(QUIET_MS, this.deps.now() - started);
            if (moved || pressed) stop("paused");
            if (!front || front.handle !== into.handle || !this.#allowed(task)(appOf(front))) stop("stale");
            if (front!.title !== into.title && (await this.#siteOf(front!)) === "own") stop("protected", appOf(front!).name);
            if (state!.password) stop("password");
            await this.#hands(task).type(piece);
            typed += piece.length;
            task.ownInputAt = this.deps.now();
        }
    }

    async #open(task: Task, wanted: string): Promise<void> {
        const eye = this.deps.eye();
        const running = (await eye.windows()).find((window) => window.path && !window.through && matches(wanted, appOf(window).name));
        if (running) {
            await this.#require(task, appOf(running));
            await eye.focus(running.handle);
        } else {
            const apps = await this.deps.startApps();
            const found = apps.find((app) => app.name.toLowerCase() === wanted.toLowerCase()) ?? apps.find((app) => matches(wanted, app.name));
            if (!found) throw new Refused("stale", wanted);
            // Judged on the program the shortcut starts, not on its name.
            await this.#require(task, { id: found.path, name: found.name });
            if (task.stopped) throw new Refused("stopped");
            await this.deps.launch(found);
            await this.deps.sleep(1_500);
        }
        task.ownInputAt = this.deps.now();
    }

    async #point(task: Task, state: view.EyeState, marks: readonly ComputerMark[]): Promise<ComputerAnswer> {
        const mapping = task.mapping;
        if (marks.length > 0 && !mapping) throw new Refused("stale");
        const at = (point: { x: number; y: number; }) => {
            const on = view.toScreen(mapping!, point.x, point.y);
            if (!on) throw new Refused("stale");
            return { x: on.x - state.screen.x, y: on.y - state.screen.y };
        };
        const size = (value: number) => Math.round(value / mapping!.scale);
        const drawn = marks.map((mark): view.DrawnMark => {
            switch (mark.kind) {
                case "arrow":
                    return { kind: "arrow", from: at(mark.from), to: at(mark.to), text: mark.text };
                case "box":
                case "highlight":
                    return { kind: mark.kind, at: at(mark.at), width: size(mark.width), height: size(mark.height), text: mark.text };
                case "draw":
                    return { kind: "draw", points: mark.points.map(at) };
                case "text":
                    return { kind: "text", at: at(mark.at), text: mark.text };
            }
        });
        this.deps.draw(drawn, state.screen);
        return { ok: true, text: marks.length ? "Shown on the screen." : "Cleared." };
    }
}
