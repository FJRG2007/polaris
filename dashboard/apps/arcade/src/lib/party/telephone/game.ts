/**
 * Scribble Chain: everybody writes a sentence, then the books go round the table,
 * drawn and described in turn, until each has passed through every player. A book
 * is with its owner only for its first page, so nobody sees their own again
 * before the reveal.
 */

import { IDEA_COUNT } from "./ideas";
import type { InkOp } from "../draw/ink";
import type { Actor, Context, ExtraBase } from "../extra";

/** What the timers of a step wait past the shown time, for the last save. */
export const GRACE_MS = 1500;
export const VOTE_MS = 60_000;

export type Task = "write" | "draw" | "describe";

export type Page =
    | { readonly type: "text"; readonly by: string; readonly text: string; readonly idea?: number }
    | { readonly type: "drawing"; readonly by: string; readonly ops: readonly InkOp[] };

export interface TelephoneState extends ExtraBase {
    readonly kind: "telephone";
    readonly stage: "step" | "reveal" | "vote" | "over";
    readonly step: number;
    /** Who sat down, fixed for the game: a book is its owner's place in it. */
    readonly order: readonly string[];
    readonly names: Readonly<Record<string, string>>;
    readonly books: readonly (readonly Page[])[];
    /** What each has made of this step so far, used when their time runs out. */
    readonly drafts: Readonly<Record<string, Page>>;
    readonly done: readonly string[];
    readonly gone: readonly string[];
    readonly book: number;
    readonly page: number;
    /** Moves on with each page turned, so a second press does not turn two. */
    readonly seq: number;
    /** Who liked each page, by "book:page". */
    readonly likes: Readonly<Record<string, readonly string[]>>;
    readonly votes: Readonly<Record<string, number>>;
    /** The book each viewer is looking through once it is over. */
    readonly opened: Readonly<Record<string, number>>;
}

export const taskOf = (step: number): Task =>
    step === 0 ? "write" : step % 2 ? "draw" : "describe";

const SECONDS: Readonly<Record<Task, string>> = {
    write: "writeSeconds",
    draw: "drawSeconds",
    describe: "describeSeconds"
};

export const stepSeconds = (step: number, rules: Context["rules"]): number =>
    Number(rules[SECONDS[taskOf(step)]]);

/** The book the player at `seat` holds on `step`. */
export const bookAt = (seat: number, step: number, count: number): number =>
    (((seat - step) % count) + count) % count;

const until = (context: Context, ms: number) => (context.timed ? context.now + ms : null);

export function startTelephone(context: Context): TelephoneState {
    const order = context.players.map((player) => player.id);
    return {
        kind: "telephone",
        stage: "step",
        step: 0,
        order,
        names: Object.fromEntries(context.players.map(({ id, name }) => [id, name])),
        books: order.map(() => []),
        drafts: {},
        done: [],
        gone: [],
        book: 0,
        page: 0,
        seq: 0,
        likes: {},
        votes: {},
        opened: {},
        deadline: until(context, stepSeconds(0, context.rules) * 1000 + GRACE_MS),
        over: false,
        ply: 0,
        scores: {},
        winnerIds: null
    };
}

const present = (state: TelephoneState) => state.order.filter((id) => !state.gone.includes(id));

function blank(state: TelephoneState, id: string, random: () => number): Page {
    const task = taskOf(state.step);
    if (task === "draw") return { type: "drawing", by: id, ops: [] };
    const idea = task === "write" ? { idea: Math.floor(random() * IDEA_COUNT) } : {};
    return { type: "text", by: id, text: "", ...idea };
}

/** Puts what everybody has into the books and passes them on. */
function pass(state: TelephoneState, context: Context): TelephoneState {
    const count = state.order.length;
    const books = state.books.map((pages) => [...pages]);
    state.order.forEach((id, seat) => {
        const draft = state.drafts[id];
        // A first sentence left empty is filled with an idea
        const empty = draft?.type === "text" && !draft.text && taskOf(state.step) === "write";
        const page = !draft || empty ? blank(state, id, context.random) : draft;
        books[bookAt(seat, state.step, count)]!.push(page);
    });
    const step = state.step + 1;
    const next = { ...state, books, step, drafts: {}, done: [] };
    if (step === count) return { ...next, stage: "reveal", deadline: null };
    const ms = stepSeconds(step, context.rules) * 1000 + GRACE_MS;
    return { ...next, deadline: until(context, ms) };
}

function closeVote(state: TelephoneState): TelephoneState {
    const tally = state.order.map(
        (_, book) => Object.values(state.votes).filter((each) => each === book).length
    );
    const top = Math.max(...tally);
    const winnerIds = present(state).filter(
        (id) => top === 0 || tally[state.order.indexOf(id)] === top
    );
    // A like counts one for whoever made the page, a favorite vote three
    const likedBy = (id: string) =>
        Object.entries(state.likes).reduce((sum, [key, who]) => {
            const [book, page] = key.split(":").map(Number);
            return state.books[book!]![page!]!.by === id ? sum + who.length : sum;
        }, 0);
    const scores = Object.fromEntries(
        state.order.map((id, book) => [id, likedBy(id) + tally[book]! * 3])
    );
    return { ...state, stage: "over", over: true, deadline: null, winnerIds, scores };
}

/** The next page, book, or the vote once every book has been read. */
function turn(state: TelephoneState, context: Context): TelephoneState {
    const seq = state.seq + 1;
    if (state.page + 1 < state.books[state.book]!.length)
        return { ...state, page: state.page + 1, seq };
    if (state.book + 1 < state.books.length)
        return { ...state, book: state.book + 1, page: 0, seq };
    return { ...state, stage: "vote", seq, deadline: until(context, VOTE_MS) };
}

export const revealed = (state: TelephoneState, book: number, page: number): boolean =>
    state.stage !== "reveal" || book < state.book || (book === state.book && page <= state.page);

function settle(state: TelephoneState, context: Context): TelephoneState {
    const here = present(state);
    if (state.stage === "step" && here.every((id) => state.done.includes(id)))
        return pass(state, context);
    if (state.stage === "vote" && here.every((id) => id in state.votes)) return closeVote(state);
    return state;
}

export type TelephoneAction =
    | { type: "tell"; step: number; text: string; done: boolean }
    | { type: "sketch"; step: number; ops: readonly InkOp[]; done: boolean }
    | { type: "advance"; at: number }
    | { type: "like"; book: number; page: number }
    | { type: "favorite"; book: number }
    | { type: "open"; book: number };

export function actTelephone(
    state: TelephoneState,
    actor: Actor,
    action: TelephoneAction,
    context: Context
): TelephoneState | null {
    const id = actor.playerId;
    const seat = id === null ? -1 : state.order.indexOf(id);
    const playing = seat >= 0 && !state.gone.includes(id!);
    switch (action.type) {
        case "tell":
        case "sketch": {
            if (state.stage !== "step" || !playing || action.step !== state.step) return null;
            if (state.done.includes(id!)) return null;
            if ((action.type === "sketch") !== (taskOf(state.step) === "draw")) return null;
            if (action.type === "tell" && action.done && !action.text) return null;
            const page: Page =
                action.type === "sketch"
                    ? { type: "drawing", by: id!, ops: action.ops }
                    : { type: "text", by: id!, text: action.text };
            const next = {
                ...state,
                drafts: { ...state.drafts, [id!]: page },
                done: action.done ? [...state.done, id!] : state.done,
                ply: state.ply + 1
            };
            return action.done ? settle(next, context) : next;
        }
        case "advance":
            if (!actor.host || action.at !== state.seq) return null;
            if (state.stage === "reveal") return turn(state, context);
            return state.stage === "vote" ? closeVote(state) : null;
        case "like": {
            const page = state.books[action.book]?.[action.page];
            if (state.stage !== "reveal" || !playing || !page || page.by === id) return null;
            if (!revealed(state, action.book, action.page)) return null;
            const key = `${action.book}:${action.page}`;
            const held = state.likes[key] ?? [];
            const likes = held.includes(id!) ? held.filter((each) => each !== id) : [...held, id!];
            return { ...state, likes: { ...state.likes, [key]: likes } };
        }
        case "favorite": {
            if (state.stage !== "vote" || !playing || action.book === seat) return null;
            if (action.book >= state.books.length) return null;
            const votes = { ...state.votes, [id!]: action.book };
            return settle({ ...state, votes, ply: state.ply + 1 }, context);
        }
        case "open":
            if (state.stage !== "over" || action.book >= state.books.length) return null;
            if (!playing && !actor.host) return null;
            return { ...state, opened: { ...state.opened, [id ?? "host"]: action.book } };
    }
}

export function tickTelephone(state: TelephoneState, context: Context): TelephoneState | null {
    if (state.stage === "step") return pass(state, context);
    return state.stage === "vote" ? closeVote(state) : null;
}

/** Somebody walked out: their steps are left to the clock. */
export function leaveTelephone(
    state: TelephoneState,
    id: string,
    context: Context
): TelephoneState {
    return settle({ ...state, gone: [...state.gone, id] }, context);
}

export interface BookView {
    readonly index: number;
    readonly owner: string;
    readonly pages: readonly Page[];
    /** The likes of each of those pages, and whether the viewer is among them. */
    readonly likes: readonly { readonly count: number; readonly mine: boolean }[];
}

export interface TelephoneView {
    readonly kind: "telephone";
    readonly stage: TelephoneState["stage"];
    readonly step: number;
    readonly steps: number;
    readonly seconds: number;
    readonly remainingMs: number | null;
    readonly seq: number;
    /** What the viewer does now; null for those who only watch. */
    readonly task: Task | null;
    /** The page their task answers. */
    readonly source: Page | null;
    /** What they have made so far, so a reload keeps it. */
    readonly draft: Page | null;
    readonly submitted: boolean;
    readonly waiting: readonly string[];
    /** The book on show: being read, or browsed once it is over. */
    readonly book: BookView | null;
    readonly owners: readonly string[];
    readonly favorite: number | null;
    /** The viewer's own book, which they may not vote for. */
    readonly own: number | null;
    readonly winnerIds: readonly string[] | null;
}

function bookView(state: TelephoneState, index: number, viewer: string | null): BookView {
    const pages = state.books[index]!.filter((_, page) => revealed(state, index, page));
    return {
        index,
        owner: state.names[state.order[index]!]!,
        pages,
        likes: pages.map((_, page) => {
            const who = state.likes[`${index}:${page}`] ?? [];
            return { count: who.length, mine: viewer !== null && who.includes(viewer) };
        })
    };
}

export function viewTelephone(
    state: TelephoneState,
    actor: Actor,
    context: Context
): TelephoneView {
    const id = actor.playerId;
    const seat = id === null ? -1 : state.order.indexOf(id);
    const stepping = state.stage === "step" && seat >= 0;
    const source =
        stepping && state.step > 0
            ? (state.books[bookAt(seat, state.step, state.order.length)]![state.step - 1] ?? null)
            : null;
    const shown =
        state.stage === "reveal"
            ? state.book
            : state.stage === "over"
              ? (state.opened[id ?? "host"] ?? 0)
              : null;
    const seconds = state.stage === "vote" ? VOTE_MS / 1000 : stepSeconds(state.step, context.rules);
    const grace = state.stage === "step" ? GRACE_MS : 0;
    const left = state.deadline === null ? null : state.deadline - grace - context.now;
    return {
        kind: "telephone",
        stage: state.stage,
        step: state.step,
        steps: state.order.length,
        seconds,
        remainingMs: left === null ? null : Math.min(seconds * 1000, Math.max(0, left)),
        seq: state.seq,
        task: stepping ? taskOf(state.step) : null,
        source,
        draft: stepping ? (state.drafts[id!] ?? null) : null,
        submitted: id !== null && state.done.includes(id),
        waiting:
            state.stage === "step"
                ? present(state)
                      .filter((each) => !state.done.includes(each))
                      .map((each) => state.names[each]!)
                : [],
        book: shown === null ? null : bookView(state, shown, id),
        owners: state.order.map((each) => state.names[each]!),
        favorite: id === null ? null : (state.votes[id] ?? null),
        own: seat >= 0 ? seat : null,
        winnerIds: state.winnerIds
    };
}
