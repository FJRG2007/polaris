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
import type { ControlInput, PixelRect } from "@/shared/remote-control";
import type { ComputerAction, ComputerAnswer, ComputerMark, ComputerOp, ComputerRefusal } from "../../../../../dashboard/packages/core/src/computer-control";

export interface Eye {
    windows(): Promise<view.EyeWindow[]>;
    tree(handle: number): Promise<view.EyeElement[]>;
    capture(area: PixelRect, maxWidth: number, parts: readonly PixelRect[], masks: readonly PixelRect[]): Promise<{ data: string; width: number; height: number; } | null>;
    state(): Promise<view.EyeState | null>;
    focus(handle: number): Promise<void>;
}

/** The mouse and keyboard. `release` lets go of everything held. */
export interface Hands {
    move(x: number, y: number): void;
    apply(events: readonly ControlInput[]): void;
    type(text: string): void;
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
    readonly enabled: () => boolean;
    readonly eye: () => Eye;
    /** Null when the system would not give the keyboard and the stop key. */
    readonly hands: () => Hands | null;
    readonly kept: () => ReadonlyMap<string, "always" | "deny">;
    readonly keep: (key: string, answer: "always" | "deny", name: string) => void;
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
/** A task that asks nothing for this long gives the computer up. */
const TASK_IDLE_MS = 3 * 60_000;
const QUIET_MS = 1_500;
const WAIT_FOR_PERSON_MS = 30_000;
const TEXT_CHUNK = 20;

class Refused extends Error {
    constructor(readonly code: ComputerRefusal, readonly app?: string) {
        super(code);
    }
}

interface Task {
    readonly id: string;
    readonly allowed: Set<string>;
    stopped: boolean;
    lastUsed: number;
    ownInputAt: number;
    mapping: view.Mapping | null;
    elements: ReadonlyMap<string, view.EyeElement>;
    /** The window the elements belong to. */
    window: number | null;
    hands: Hands | null;
}

/** The app of a window: its program decides, its file name is what it is called. */
export function appOf(window: Pick<view.EyeWindow, "path">): access.AppIdentity {
    const program = access.programName(window.path);
    return { id: window.path, name: program.charAt(0).toUpperCase() + program.slice(1) };
}

const matches = (wanted: string, name: string) => name.toLowerCase() === wanted.toLowerCase() || name.toLowerCase().includes(wanted.toLowerCase());

export class ComputerEngine {
    #task: Task | null = null;
    #queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly deps: EngineDeps) {}

    /** The app Polar may use now, for the screen. */
    get active(): boolean {
        return this.#task !== null && !this.#task.stopped;
    }

    /** One step. Steps run one after another; Stop does not wait its turn. */
    run(taskId: string, op: ComputerOp): Promise<ComputerAnswer> {
        const next = this.#queue.then(() => this.#run(taskId, op));
        this.#queue = next.catch(() => undefined);
        return next;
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

    async #run(taskId: string, op: ComputerOp): Promise<ComputerAnswer> {
        try {
            if (op.kind === "end") {
                if (this.#task?.id === taskId) {
                    this.#drop(this.#task);
                    this.#task = null;
                }
                return { ok: true, text: "" };
            }
            if (!this.deps.enabled()) throw new Refused("off");
            const task = this.#claim(taskId);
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
            if (error instanceof Refused) return { ok: false, code: error.code, ...(error.app ? { app: error.app } : {}) };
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
        this.#task = { id: taskId, allowed: new Set(), stopped: false, lastUsed: this.deps.now(), ownInputAt: 0, mapping: null, elements: new Map(), window: null, hands: null };
        return this.#task;
    }

    async #step(task: Task, op: Exclude<ComputerOp, { kind: "end"; }>, state: view.EyeState): Promise<ComputerAnswer> {
        switch (op.kind) {
            case "list_apps":
                return this.#list();
            case "look":
                return this.#look(task, state, op);
            case "act":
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

    #decision(task: Task, app: access.AppIdentity): access.AppDecision {
        return access.decideApp(app, this.deps.platform, { kept: this.deps.kept(), task: task.allowed }, this.deps.own);
    }

    #allowed(task: Task) {
        return (app: access.AppIdentity) => this.#decision(task, app).kind === "allow";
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
        const app = appOf(target);
        await this.#require(task, app);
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
        const head = `Window: ${current.title.slice(0, 200)} (${app.name})\nImage size: ${Math.round(area.width * mapping.scale)}x${Math.round(area.height * mapping.scale)}`;
        const body = listed.text || "This window lists no elements. Use coordinates from the image.";
        const image = op.image ? await this.#capture(task, area, windows, elements) : null;
        return { ok: true, text: `${head}\n${body}`, app: app.name, ...(image ? { image } : {}) };
    }

    /** A screenshot of only the allowed apps. Taken again if the windows moved
     *  while it was taken; none at all if they keep moving. */
    async #capture(task: Task, area: PixelRect, windows: view.EyeWindow[], elements: readonly view.EyeElement[]) {
        const parts = (list: view.EyeWindow[]) =>
            access.visibleParts(list.filter((window) => !window.unseen).map((window) => ({ app: appOf(window), bounds: window.bounds })), this.#allowed(task), area);
        const masks = elements.filter((element) => element.password).map((element) => element.bounds);
        let before = parts(windows);
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const shot = await this.deps.eye().capture(area, LOOK_WIDTH, before, masks);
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
            if (task.stopped) throw new Refused("stopped");
            if (!state || state.locked) throw new Refused("locked");
            const since = this.deps.now() - task.ownInputAt;
            if (!view.personActive(state.idleMs, waited ? Number.POSITIVE_INFINITY : since, QUIET_MS)) break;
            if (this.deps.now() - started > WAIT_FOR_PERSON_MS) throw new Refused("paused");
            waited = true;
            await this.deps.sleep(250);
        }
        // What was on screen may have moved while they worked.
        if (waited) throw new Refused("paused");
    }

    #hands(task: Task): Hands {
        if (task.stopped) throw new Refused("stopped");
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
        await this.#require(task, appOf(first));
        const now = under(await eye.windows());
        if (!now || !this.#allowed(task)(appOf(now))) throw new Refused("stale");
    }

    /** Refuse typing unless the window with the keyboard is an allowed app. */
    async #requireFront(task: Task): Promise<void> {
        const front = (await this.deps.eye().windows()).find((window) => window.front);
        if (!front) throw new Refused("stale");
        await this.#require(task, appOf(front));
    }

    #locate(task: Task, element: string | undefined, x: number | undefined, y: number | undefined): { x: number; y: number; } | null {
        if (element) {
            const found = task.elements.get(element);
            if (!found) throw new Refused("stale");
            return view.centerOf(found.bounds);
        }
        if (x === undefined || y === undefined) return null;
        const at = task.mapping ? view.toScreen(task.mapping, x, y) : null;
        if (!at) throw new Refused("stale");
        return at;
    }

    async #click(task: Task, at: { x: number; y: number; }, button: 0 | 2, times: number): Promise<void> {
        await this.#requirePoint(task, at);
        const hands = this.#hands(task);
        hands.move(at.x, at.y);
        for (let time = 0; time < times; time += 1)
            hands.apply([{ t: "button", b: button, down: true }, { t: "button", b: button, down: false }]);
    }

    async #act(task: Task, step: ComputerAction): Promise<void> {
        if (step.action === "wait") {
            await this.deps.sleep(step.ms ?? 1_000);
            return;
        }
        const at = this.#locate(task, step.element, step.x, step.y);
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
                const events = step.action === "keys" ? view.chordEvents(step.keys ?? "") : null;
                if (step.action === "keys" && !events) throw new Refused("unsupported");
                if (at) await this.#click(task, at, 0, 1);
                await this.#requireFront(task);
                if ((await this.deps.eye().state())?.password !== false && step.action === "type") throw new Refused("password");
                if (events) this.#hands(task).apply(events);
                else {
                    const text = step.text ?? "";
                    for (let from = 0; from < text.length; from += TEXT_CHUNK) {
                        // Stop and the person are looked for between pieces.
                        if (from > 0) await this.deps.sleep(0);
                        this.#hands(task).type(text.slice(from, from + TEXT_CHUNK));
                    }
                }
                break;
            }
        }
        task.ownInputAt = this.deps.now();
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
