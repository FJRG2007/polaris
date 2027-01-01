/**
 * The Stream Deck's catalog, its runs and its live state.
 *
 * Core's actions and the installed apps' (through the extension registry, so
 * core never imports an app) are held to one rule: an action is offered only
 * when the deck's key carries the permission it needs, and the same check runs
 * again on every press, because a key's scopes are narrowed to what its owner
 * holds at every call and the catalog the plugin cached may be older.
 *
 * Server-only.
 */

import { z } from "zod";
import { deckChanged } from "./live";
import { isDeckScope } from "./scopes";
import { callTool, mcpCallerFor } from "./tool-call";
import { MCP_ONLY_SCOPES } from "@/lib/mcp/scope-table";
import { wordsFor } from "@polaris/core";
import { scopesAvailableTo } from "@polaris/auth";
import { translatorFor } from "@/lib/i18n/translate";
import { appDeckActions } from "@/lib/app-extensions/registry";
import {
    deckTools,
    toolInput,
    toolView,
    TOOL_PREFIX,
    type DeckTool,
    type ToolListings
} from "./tool-actions";
import { coreDeckActions, type CoreDeckAction } from "./core-actions";
import type {
    AppDeckAction,
    DeckActionView,
    DeckCaller,
    DeckLevel,
    DeckLockedAction,
    DeckOptionField,
    DeckRunResult,
    DeckState
} from "./types";

/** The words labels and refusals are read from: the `api` catalog. */
export type DeckWords = (key: string, values?: Record<string, string | number>) => string;

/** One action, wherever it came from, in the one shape the service runs. */
interface Resolved {
    readonly id: string;
    readonly scope: string | null;
    readonly core?: CoreDeckAction;
    readonly app?: AppDeckAction;
    /** An MCP tool offered as it is; already narrowed to the key's scopes. */
    readonly tool?: DeckTool;
}

/** The most choices one picker carries. */
const CHOICE_LIMIT = 100;
/** Polaris Desktop's pickers search only what they were sent, with no key to
 *  ask `/api/deck/choices`, so a device's catalog carries more. */
const DEVICE_CHOICE_LIMIT = 1000;

/** Whether the key carries a scope - a finer one (`calendar.manage`) counts
 *  as carried when the key holds the permission it stands on, as it does for
 *  the tool the action then calls. */
function allowed(scope: string | null, caller: DeckCaller): boolean {
    return scope === null || (mcpCallerFor(caller).scopes as string[]).includes(scope);
}

/** The permission a scope stands on: itself, or a finer one's base. */
function baseScope(scope: string): string {
    return scope in MCP_ONLY_SCOPES
        ? MCP_ONLY_SCOPES[scope as keyof typeof MCP_ONLY_SCOPES].requires
        : scope;
}

/**
 * The scopes a deck's key lacks though its owner holds them - a deck connected
 * before the scope was offered, or approved with it unticked. Connecting again
 * is what allows them, and a key set to one says so instead of failing
 * silently. Read once per request, lazily.
 */
function reconnectable(caller: DeckCaller): (scope: string | null) => Promise<boolean> {
    let held: Promise<Set<string>> | null = null;
    return async (finer) => {
        if (finer === null || allowed(finer, caller)) return false;
        const scope = baseScope(finer);
        if (!isDeckScope(scope)) return false;
        held ??= scopesAvailableTo(caller.userId, caller.isAdmin)
            .then((scopes) => new Set<string>(scopes))
            .catch(() => new Set<string>());
        return (await held).has(scope);
    };
}

/** "Reconnect this deck to allow: Control places and cameras." */
function reconnectMessage(scope: string, caller: DeckCaller, words: DeckWords): string {
    const scopes = translatorFor(caller.locale, "mcp") as unknown as DeckWords;
    return words("deck.errors.reconnect", { what: scopes(`scopes.${scope.replace(".", "_")}`) });
}

/** The actions a key could be set to once the deck is connected again. */
export async function lockedActions(
    caller: DeckCaller,
    words: DeckWords
): Promise<DeckLockedAction[]> {
    const may = reconnectable(caller);
    const locked: DeckLockedAction[] = [];
    for (const action of await everyAction(words, caller, false)) {
        if (!action.scope || !(await may(action.scope))) continue;
        locked.push({
            id: action.id,
            label: action.core
                ? words(`deck.actions.${action.id.replace(".", "_")}`)
                : wordsFor(action.app!.label, caller.locale),
            message: reconnectMessage(baseScope(action.scope), caller, words)
        });
    }
    return locked;
}

/** Every action there is right now: core's and the apps' before the key's
 *  scopes are applied, the tools after (a tool's scope is the MCP one). The
 *  tools are left out when nothing asked for one. */
async function everyAction(
    words: DeckWords,
    caller: DeckCaller,
    withTools = true
): Promise<Resolved[]> {
    const core = coreDeckActions(words("deck.errors.refused")).map((action) => ({
        id: action.id,
        scope: action.scope,
        core: action
    }));
    const taken = new Set(core.map((action) => action.id));
    const apps: Resolved[] = [];
    for (const action of await appDeckActions()) {
        // An app's id lives under its own name, never over one of core's.
        if (taken.has(action.id) || !/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/.test(action.id)) continue;
        taken.add(action.id);
        apps.push({ id: action.id, scope: action.scope, app: action });
    }
    if (!withTools) return [...core, ...apps];
    const tools = (await deckTools(caller)).map((tool) => ({ id: tool.id, scope: null, tool }));
    return [...core, ...apps, ...tools];
}

async function viewOf(
    action: Resolved,
    caller: DeckCaller,
    words: DeckWords,
    listings: ToolListings
): Promise<DeckActionView> {
    if (action.tool) return toolView(action.tool, caller, words, listings);
    if (action.core) {
        const core = action.core;
        const fields: DeckOptionField[] = await Promise.all(
            core.fields.map(async (field) => ({
                name: field.name,
                type: field.type,
                label: words(`deck.fields.${field.name}`),
                required: field.required,
                ...(field.min === undefined ? {} : { min: field.min }),
                ...(field.max === undefined ? {} : { max: field.max }),
                ...(field.fixed
                    ? {
                          choices: field.fixed.map((value) => ({
                              value,
                              label: words(`deck.choice.${value}`)
                          }))
                      }
                    : field.read
                      ? { choices: (await field.read(caller)).slice(0, CHOICE_LIMIT) }
                      : {})
            }))
        );
        return {
            id: core.id,
            kind: core.kind,
            area: core.area,
            label: words(`deck.actions.${core.id.replace(".", "_")}`),
            icon: core.icon,
            options: fields,
            live: core.read !== undefined,
            ...(core.path ? { path: core.path } : {}),
            ...(core.confirm ? { confirm: true } : {})
        };
    }
    const app = action.app!;
    const fields: DeckOptionField[] = await Promise.all(
        app.fields.map(async (field) => {
            let choices: { value: string; label: string }[] | undefined;
            if (field.fixed) {
                choices = field.fixed.map((choice) => ({
                    value: choice.value,
                    label: wordsFor(choice.label, caller.locale)
                }));
            }
            if (field.choices) {
                const outcome = await callTool(caller, field.choices.tool, field.choices.input);
                const listed = outcome.ok ? field.choices.pick(outcome.structured, caller.locale) : [];
                choices = [...(choices ?? []), ...listed].slice(0, caller.via === "device" ? DEVICE_CHOICE_LIMIT : CHOICE_LIMIT);
            }
            return {
                name: field.name,
                type: field.type,
                label: wordsFor(field.label, caller.locale),
                required: field.required,
                ...(field.min === undefined ? {} : { min: field.min }),
                ...(field.max === undefined ? {} : { max: field.max }),
                ...(field.multiple ? { multiple: true } : {}),
                ...(choices ? { choices } : {})
            };
        })
    );
    return {
        id: app.id,
        kind: app.kind,
        area: app.area,
        label: wordsFor(app.label, caller.locale),
        icon: app.icon,
        options: fields,
        live: app.read !== undefined,
        ...(app.confirm ? { confirm: true } : {}),
        ...(app.dial ? { dial: app.dial } : {})
    };
}

/** What this key may put on a deck, in its owner's words. */
export async function deckCatalogue(
    caller: DeckCaller,
    words: DeckWords
): Promise<DeckActionView[]> {
    const offered = (await everyAction(words, caller)).filter((action) =>
        allowed(action.scope, caller)
    );
    const listings: ToolListings = new Map();
    return Promise.all(offered.map((action) => viewOf(action, caller, words, listings)));
}

/** Lower case without accents, for a search. */
const folded = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** One field's choices narrowed by what the person typed, asked of Polaris so
 *  a picker reaches past the first `CHOICE_LIMIT`. Null when this key may not
 *  have that field. */
export async function deckChoices(
    caller: DeckCaller,
    words: DeckWords,
    ask: { readonly action: string; readonly field: string; readonly query: string }
): Promise<{ value: string; label: string }[] | null> {
    const action = (await everyAction(words, caller, false)).find((candidate) => candidate.id === ask.action);
    const source = action?.app?.fields.find((field) => field.name === ask.field)?.choices;
    if (!action || !source || !allowed(action.scope, caller)) return null;
    const wanted = folded(ask.query).split(/\s+/).filter(Boolean);
    const search = async (input: Record<string, unknown>) => {
        const outcome = await callTool(caller, source.tool, input);
        const listed = outcome.ok ? source.pick(outcome.structured, caller.locale) : [];
        return listed.filter((choice) => wanted.every((word) => folded(choice.label).includes(word)));
    };
    let found = await search(source.input);
    // The tool answers a bounded list: what is past it is found by asking it.
    if (found.length === 0 && ask.query) found = await search({ ...source.input, query: ask.query });
    return found.slice(0, CHOICE_LIMIT);
}

/** A run as the plugin asks for it. */
export const deckRunSchema = z.object({
    action: z.string().trim().min(1).max(80),
    options: z.record(z.unknown()).default({}),
    /** A dial's turn, in ticks: negative is anticlockwise. */
    step: z.number().int().min(-50).max(50).optional(),
    /** A dial pushed rather than turned. */
    push: z.boolean().optional(),
    /** For a toggle: on or off, as the key showed the press going. The press
     *  then asks for that rather than for the opposite of what is stored, so
     *  sending it twice, or after a reading the key had not caught up with,
     *  lands where the person saw it going instead of flipping it back. */
    on: z.boolean().optional()
});

export type DeckRunInput = z.infer<typeof deckRunSchema>;

/** Run one action. Unknown, not allowed and badly set all answer as a refusal
 *  in words, never by naming what is inside. */
export async function runDeckAction(
    caller: DeckCaller,
    input: DeckRunInput,
    words: DeckWords
): Promise<DeckRunResult> {
    const actions = await everyAction(words, caller, input.action.startsWith(TOOL_PREFIX));
    const action = actions.find((candidate) => candidate.id === input.action);
    if (!action) return { ok: false, message: words("deck.errors.unknownAction") };
    if (!allowed(action.scope, caller))
        return {
            ok: false,
            message:
                action.scope && (await reconnectable(caller)(action.scope))
                    ? reconnectMessage(baseScope(action.scope), caller, words)
                    : words("deck.errors.notAllowed")
        };

    if (action.core) {
        const core = action.core;
        const options = core.options.safeParse(input.options);
        if (!options.success) return { ok: false, message: words("deck.errors.badOptions") };
        if (!core.run) return { ok: false, message: words("deck.errors.notRunnable") };
        const result = await core.run(options.data, caller);
        // A press drew its guess on this key and the ones it moves; their
        // truth is sent again a moment later even when it did not change, so
        // a guess the tab on the call did not carry out does not stay drawn.
        if (result.ok)
            void deckChanged(
                caller.userId,
                actions.filter((other) => other.core?.area === core.area).map((other) => other.id),
                true
            );
        return result;
    }

    if (action.tool) {
        // The tool's own schema, scope and budgets decide, in callTool.
        const outcome = await callTool(
            caller,
            action.tool.tool.name,
            toolInput(action.tool, input.options)
        );
        return outcome.ok
            ? { ok: true }
            : { ok: false, message: outcome.message ?? words("deck.errors.refused") };
    }

    const app = action.app!;
    const options = app.options.safeParse(input.options);
    if (!options.success) return { ok: false, message: words("deck.errors.badOptions") };
    // A toggle flips what is there now and a dial moves from it, so both read
    // it first, through the same tool the key's state comes from.
    const raw = app.read
        ? await callTool(caller, app.read.tool, app.read.input(options.data))
        : null;
    const current =
        app.read && raw
            ? withPress(app, pickState(app, raw, caller, options.data), options.data, raw, caller)
            : undefined;
    // Already where the press would put it: nothing is sent, and the key is
    // told what it is.
    if (current?.press?.noop && !input.push) return { ok: true, state: current };
    const sent = app.run.input(options.data, {
        step: input.step,
        push: input.push,
        on: app.kind === "toggle" ? input.on : undefined,
        current,
        read: raw?.ok ? raw.structured : undefined
    });
    if (sent === null) return { ok: false, message: words("deck.errors.refused") };
    const tool =
        typeof app.run.tool === "string"
            ? app.run.tool
            : app.run.tool(options.data, {
                  step: input.step,
                  read: raw?.ok ? raw.structured : undefined
              });
    const outcome = await callTool(caller, tool, sent);
    if (!outcome.ok) return { ok: false, message: outcome.message ?? words("deck.errors.refused") };
    const after = app.read ? await readApp(app, options.data, caller) : undefined;
    // As for core's: the keys of this area are sent again a moment later, so
    // one whose press timed out, or another key showing the same device,
    // shows what happened rather than the face it had.
    void deckChanged(
        caller.userId,
        actions.filter((other) => other.app?.area === app.area).map((other) => other.id),
        true
    );
    return after ? { ok: true, state: after } : { ok: true };
}

async function readApp(
    app: AppDeckAction,
    options: Record<string, unknown>,
    caller: DeckCaller
): Promise<DeckState> {
    const read = app.read!;
    const outcome = await callTool(caller, read.tool, read.input(options));
    return withPress(app, pickState(app, outcome, caller, options), options, outcome, caller);
}

/** The state with what a press would do from it, when the action knows. */
function withPress(
    app: AppDeckAction,
    state: DeckState,
    options: Record<string, unknown>,
    outcome: Awaited<ReturnType<typeof callTool>>,
    caller: DeckCaller
): DeckState {
    const press = app.read?.press;
    if (!press || !outcome.ok) return state;
    try {
        const next = press(state, options, outcome.structured, caller.locale);
        return next ? { ...state, press: next } : state;
    } catch {
        return state;
    }
}

function pickState(
    app: AppDeckAction,
    outcome: Awaited<ReturnType<typeof callTool>>,
    caller: DeckCaller,
    options: Record<string, unknown>
): DeckState {
    if (!outcome.ok) return { tone: "idle" };
    try {
        return app.read!.pick(outcome.structured, caller.locale, options);
    } catch {
        return { tone: "idle" };
    }
}

/** One key the plugin wants the state of: its own id, the action and its
 *  settings. */
export const deckWatchSchema = z
    .array(
        z.object({
            key: z.string().trim().min(1).max(64),
            action: z.string().trim().min(1).max(80),
            options: z.record(z.unknown()).default({})
        })
    )
    .max(64);

export type DeckWatch = z.infer<typeof deckWatchSchema>;

/** Longest `watch` parameter read: 64 keys with their settings, with room. */
const WATCH_MAX = 16_384;

/** The keys a stream is asked for, from its base64url JSON parameter; null when
 *  it is not a list of them. Absent is no keys. */
export function readWatch(raw: string | null): DeckWatch | null {
    if (raw === null) return [];
    if (raw.length > WATCH_MAX) return null;
    try {
        const parsed = deckWatchSchema.safeParse(
            JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))
        );
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** What each watched key shows, and which of them the chat bus wakes. */
export interface DeckReading {
    readonly key: string;
    readonly state: DeckState;
}

/** Read every watched key once. A key whose action is gone, not allowed or set
 *  wrongly reads as idle rather than failing the others. */
export async function readDeckStates(
    caller: DeckCaller,
    watched: DeckWatch,
    words: DeckWords
): Promise<{ readings: DeckReading[]; chat: boolean; call: boolean }> {
    const actions = new Map(
        (await everyAction(words, caller, false)).map((action) => [action.id, action])
    );
    let chat = false;
    let call = false;
    const may = reconnectable(caller);
    const readings = await Promise.all(
        watched.map(async (entry): Promise<DeckReading> => {
            const action = actions.get(entry.action);
            if (!action) return { key: entry.key, state: { tone: "idle" } };
            if (!allowed(action.scope, caller))
                return {
                    key: entry.key,
                    state: (await may(action.scope))
                        ? { tone: "bad", detail: words("deck.status.reconnect") }
                        : { tone: "idle" }
                };
            if (action.core?.read) {
                const options = action.core.options.safeParse(entry.options);
                if (!options.success) return { key: entry.key, state: { tone: "idle" } };
                if (action.core.wakes === "chat") chat = true;
                if (action.core.wakes === "call") call = true;
                try {
                    return { key: entry.key, state: await action.core.read(options.data, caller) };
                } catch (caught) {
                    console.error(`deck: reading ${entry.action} failed`, caught);
                    return { key: entry.key, state: { tone: "idle" } };
                }
            }
            if (action.app?.read) {
                const options = action.app.options.safeParse(entry.options);
                if (!options.success) return { key: entry.key, state: { tone: "idle" } };
                return { key: entry.key, state: await readApp(action.app, options.data, caller) };
            }
            return { key: entry.key, state: { tone: "idle" } };
        })
    );
    return { readings, chat, call };
}

/** One turn or push of a knob set to a dial action. */
export interface DialTurn {
    readonly action: string;
    readonly options: Record<string, unknown>;
    /** Detents: each is one of the device's own steps. Zero only reads. */
    readonly ticks: number;
    readonly push?: boolean;
}

/**
 * Move a dial from where its device is now. The number is read, stepped and
 * held inside the device's range here, so a caller sends only how far the knob
 * turned, and a run is checked exactly as a key's press is.
 */
export async function turnDial(
    caller: DeckCaller,
    turn: DialTurn,
    words: DeckWords
): Promise<{ ok: true; level: DeckLevel } | { ok: false; message: string }> {
    const action = (await everyAction(words, caller, false)).find((candidate) => candidate.id === turn.action);
    const app = action?.app;
    if (!action || !app || app.kind !== "dial" || !app.read)
        return { ok: false, message: words("deck.errors.unknownAction") };
    if (!allowed(action.scope, caller)) return { ok: false, message: words("deck.errors.notAllowed") };
    const options = app.options.safeParse(turn.options);
    if (!options.success) return { ok: false, message: words("deck.errors.badOptions") };
    const read = await readApp(app, options.data, caller);
    const level = read.level;
    // No number: the device is gone, offline, not the caller's, or never reported one.
    if (!level) return { ok: false, message: read.detail ?? words("deck.errors.refused") };

    if (turn.push) {
        const pressed = await runDeckAction(caller, { action: turn.action, options: turn.options, push: true }, words);
        if (!pressed.ok) return { ok: false, message: pressed.message };
        return { ok: true, level: { ...level, off: !level.off } };
    }
    if (turn.ticks === 0) return { ok: true, level };
    if (level.value === null) return { ok: false, message: words("deck.errors.refused") };
    // On the device's own grid, whatever the size of its step.
    const stepped = level.min + Math.round((level.value + turn.ticks * level.step - level.min) / level.step) * level.step;
    const target = Number(Math.min(level.max, Math.max(level.min, stepped)).toFixed(3));
    if (target === level.value) return { ok: true, level };
    const result = await runDeckAction(caller, { action: turn.action, options: { ...turn.options, level: target } }, words);
    return result.ok ? { ok: true, level: { ...level, value: target } } : { ok: false, message: result.message };
}
