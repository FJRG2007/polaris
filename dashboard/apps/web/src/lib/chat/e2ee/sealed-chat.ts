/**
 * The chat screens' side of sealed messages (docs/chat-e2ee-mls.md, "Chat
 * screens"): what the composer sends and what the message list shows, through
 * this browser's MLS device.
 *
 * Inert until `configureSealedChat` is given an account, which the chat
 * provider does only when the server says `chatE2eeEnabled()` is on. Until
 * then nothing here loads the device or its WebAssembly (`mls-browser` is
 * imported on first use), and every screen sends and reads as it always did.
 *
 * The content sealed is a small versioned JSON document, so what the server
 * used to hold in the clear (the text, a live translation's original) travels
 * inside the seal; who answers whom and in which thread stays metadata, as it
 * is for the server's every other rule. What a device opens is untrusted: it
 * is parsed against the same schema the plain send is, and a row that does not
 * parse shows as one that did not open.
 *
 * Opened bodies are kept in memory for the page (at most `OPENED_LIMIT`), and
 * the sender's own text is kept the moment the server takes it, so a row never
 * blinks empty between the draft and its stored copy. They are keyed by the id
 * and the time of the row's last edit, so an edited row is opened again.
 * Each one that opens is also kept in this device's search index
 * (`sealed-search-index.ts`), sealed at rest, so its words can be searched,
 * and goes into the conversation's shared search segments once its stretch
 * is whole here (`search-segments-client.ts`), so a member's new browser
 * finds it too.
 */

import { wifiCardSchema } from "@/lib/chat/message-components";
import { z } from "zod";
import { cardPicture, CARD_PICTURE_PATTERN, MAX_CARD_PICTURE_CHARS } from "./card-picture";
import type { ViewOnceChoice } from "@/lib/chat/view-once-choice";
import * as core from "@polaris/core";
import { mediaShapeSchema } from "@/lib/chat/media-shape";
import type { MlsDevice, SealedStored, SealedWire } from "./mls-client";
import type { IndexedSealed, SealedSearchIndex } from "./sealed-search-index";
import type { SegmentReader } from "./search-segments-client";
import type { KeptOpened, SealedOpenedStore } from "./sealed-opened-store";
import { bodyMatches } from "./sealed-search-index";
import { noteOpened } from "./sealed-delivered";
import { insecureOriginError, isInsecureOrigin, sealedCryptoAvailable } from "./secure-origin";
import { EDIT_UNOPENED, editUnopenedError, editWaitingError } from "./sealed-refusals";

const SEALED_CONTENT_VERSION = 1;
/** How many opened bodies this page keeps (oldest dropped first). */
export const OPENED_LIMIT = 5_000;
/** `read-sealed` takes at most this many ids per request. */
const READ_PAGE = 100;

/** 32 bytes as unpadded base64url: a file's key or the SHA-256 of its clear bytes. */
const key32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/**
 * One file the message carries (proposal 10b): which stored attachment holds
 * its sealed bytes, the key that opens them and the digest they must open to,
 * and everything the server used to hold about it in the clear - its name,
 * type, size, picture shape, sound and whether it arrives covered.
 */
export const sealedFileSchema = z
    .object({
        id: z.string().uuid(),
        key: key32,
        sha256: key32,
        name: z.string().min(1).max(200),
        type: z.string().min(1).max(200),
        size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        shape: mediaShapeSchema.nullable().optional(),
        durationMs: z.number().int().positive().max(60 * 60 * 1000).optional(),
        waveform: z.string().regex(/^[0-9]{1,64}$/).optional(),
        spoiler: z.boolean().optional()
    })
    .strict();

export type SealedFileRef = z.infer<typeof sealedFileSchema>;

/**
 * A poll's answers, in the order the server keeps its answer rows (the
 * question is the body). The server holds only how many there are, the rules
 * and the votes, never their words.
 */
export const sealedPollSchema = z
    .object({ options: z.array(z.string().trim().min(1).max(core.MAX_POLL_OPTION)).min(core.MIN_POLL_OPTIONS).max(core.MAX_POLL_OPTIONS) })
    .strict();

export type SealedPoll = z.infer<typeof sealedPollSchema>;

/**
 * A link's card, looked up for the sender before sealing and carried inside
 * the seal (docs/chat-e2ee-mls.md, "Sealed link cards"), so readers draw it
 * without asking the server about the message. Its picture is `linkImage`,
 * beside it: this object is strict, and a page from before that field would not
 * open a message with one more key in here.
 */
export const sealedLinkSchema = z
    .object({
        url: z.string().url().max(2048),
        target: z.string().url().max(2048).nullable(),
        title: z.string().max(500),
        description: z.string().max(2000),
        author: z.string().max(300),
        siteName: z.string().max(300),
        accent: z.string().regex(/^#[0-9a-f]{6}$/i).nullable()
    })
    .strict();

export type SealedLink = z.infer<typeof sealedLinkSchema>;

const sealedContent = z
    .object({
        v: z.literal(SEALED_CONTENT_VERSION),
        // Empty only beside files (BUG-0142): a voice note, a picture with no caption. Read with the
        // plain body's rule, every one of those opened to nothing on every device, the sender's too.
        body: z.union([core.chatSendSchema.shape.body, z.literal("")]),
        translation: core.chatSendSchema.shape.translation,
        files: z.array(sealedFileSchema).min(1).max(core.CHAT_ATTACHMENT_COUNT_CEILING).optional(),
        poll: sealedPollSchema.optional(),
        /** A forum post's title, on the message that opens it. */
        title: core.chatForumPostFieldsSchema.shape.title.optional(),
        /** The card of the body's first link, when one was made. */
        link: sealedLinkSchema.optional(),
        /** The card's picture, small (`card-picture.ts`). A reader from before this ignores it. */
        linkImage: z.string().max(MAX_CARD_PICTURE_CHARS).regex(CARD_PICTURE_PATTERN).optional(),
        /**
         * Passed on from another message (a sealed forward): the content is a copy
         * the forwarder's page made, drawn under "Forwarded" and naming nobody, as
         * Signal and WhatsApp do. A reader from before this ignores it.
         */
        forwarded: z.literal(true).optional(),
        /** A Wi-Fi network sent as a card (router share dialog): the password never leaves the seal. */
        wifi: wifiCardSchema.optional()
    })
    // i18n-ignore: a decode refusal no screen shows (`decodeSealedContent` answers null)
    .refine((content) => content.body !== "" || (content.files?.length ?? 0) > 0, { message: "a sealed message says something or carries a file" });

/** What a sealed message carries inside its seal. */
export type SealedContent = Omit<z.infer<typeof sealedContent>, "v">;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function encodeSealedContent(content: SealedContent): Uint8Array {
    return encoder.encode(JSON.stringify({ v: SEALED_CONTENT_VERSION, ...contentOf(content) }));
}

/** The content of an opened message, or null when it is not one this version reads. */
export function decodeSealedContent(bytes: Uint8Array): SealedContent | null {
    try {
        const parsed = sealedContent.safeParse(JSON.parse(decoder.decode(bytes)));
        if (!parsed.success) return null;
        return contentOf(parsed.data);
    } catch {
        return null;
    }
}

let viewer: string | null = null;
/** The kill switch is set (`chatE2eeState()` is `held`): only a conversation sealed already takes sealed sends. */
let held = false;
/** While held, which conversations are sealed already; nothing new becomes sealed then, so an answer stays true. */
let opening: Promise<MlsDevice> | null = null;
/**
 * Whether this page's device holds the account's chat key (BUG-0232): null
 * until the device opened. Without it, what is sealed to the account never
 * opens here, however long a row waits, so the screen says so instead.
 */
let keyHere: boolean | null = null;
const keyHereListeners = new Set<() => void>();
/** When this page last looked for an account key that reached the browser after its device opened. */
let keyCheckedAt = 0;
/** How often a device opened without the account key looks for it again. */
const KEY_RECHECK_MS = 30_000;
/** Stops listening for an account key kept on this browser (`onAccountKeyKept`). */
let stopKeyWatch: (() => void) | null = null;
let indexing: Promise<SealedSearchIndex> | null = null;
let sharing: Promise<SegmentReader> | null = null;
/** When each conversation's epoch was last put through a segment build on this page. */
const builtAt = new Map<string, number>();
/** A conversation's epoch is built again at most this often per page. */
const BUILD_EVERY_MS = 10 * 60 * 1000;
/** How long after opening messages a build starts, so it never competes with the screen. */
const BUILD_DELAY_MS = 5_000;
/** How long a search waits for shared segments still arriving; the rest are there for the next one. */
const SEGMENT_WAIT_MS = 2_000;
/** Message id (and last edit) -> its opened content, or null when it did not open here. */
const opened = new Map<string, SealedContent | null>();
/** Conversations this page already had its device join (or find itself in) on opening them. */
const joinedOnOpen = new Map<string, Promise<void>>();

/** One sealed row to open: its id, and when it was last edited (absent if never). */
export type SealedRef = string | { readonly id: string; readonly editedAt?: string };

const versionKey = (id: string, editedAt?: string): string => (editedAt ? `${id}@${editedAt}` : id);
const refKey = (ref: SealedRef): string => (typeof ref === "string" ? ref : versionKey(ref.id, ref.editedAt));
const refId = (ref: SealedRef): string => (typeof ref === "string" ? ref : ref.id);

/**
 * Sealed chat for this account, or off (`null`). Called by the chat provider,
 * which also says whether it is held; a caller that does not say keeps it.
 */
export function configureSealedChat(viewerId: string | null, options?: { readonly held?: boolean }): void {
    if (options?.held !== undefined && options.held !== held) {
        held = options.held;
        sealing.clear();
    }
    if (viewer === viewerId) return;
    sealing.clear();
    viewer = viewerId;
    for (const listener of activeListeners) listener();
    opening = null;
    warming = null;
    setKeyHere(null);
    keyCheckedAt = 0;
    stopKeyWatch?.();
    stopKeyWatch = null;
    void indexing?.then((index) => index.close()).catch(() => undefined);
    indexing = null;
    void sharing?.then((reader) => reader.clear()).catch(() => undefined);
    sharing = null;
    builtAt.clear();
    opened.clear();
    void keeping?.then((store) => store?.close()).catch(() => undefined);
    keeping = null;
    keptVersions.clear();
    joinedOnOpen.clear();
    waitingRows.clear();
    waitingChanged();
    askedAt.clear();
    forgetStuck();
}

export function sealedChatActive(): boolean {
    return viewer !== null;
}

/** The account sealed chat is open for on this page, or null: whose name an opened message is read for. */
export function sealedViewerId(): string | null {
    return viewer;
}

const activeListeners = new Set<() => void>();

/**
 * Told whenever `sealedChatActive` changes. A screen that shows something only
 * while sealed chat is on reads it through this (BUG-0295): the chat provider
 * turns it on in an effect, after the conversation's first render, and a
 * conversation drawn from what the page already held may not render again on
 * its own - its missing-key line then never appeared. Answers the unsubscribe.
 */
export function onSealedChatActive(listener: () => void): () => void {
    activeListeners.add(listener);
    return () => void activeListeners.delete(listener);
}

/**
 * Whether a new message, poll, file or post sent into `channelId` is sealed:
 * every one while sealed chat is on; while it is held, only in a conversation
 * that is sealed already (any other one sends as it always did - the server
 * refuses a plain write into a sealed one either way). Throws when that cannot
 * be told, so the caller sends later rather than in the clear.
 */
export async function sealsSendsIn(channelId: string): Promise<boolean> {
    if (viewer === null) return false;
    const sealing = await sealingIn(channelId);
    return held ? sealing.sealed : sealing.seals;
}

/** How long a conversation's sealing answer is kept: a channel made public or private is followed within it. */
const SEALING_TTL_MS = 60_000;
type Sealing = { sealed: boolean; seals: boolean; open: boolean };
const sealing = new Map<string, { readonly at: number; readonly answer: Promise<Sealing>; settled?: Sealing }>();

/** Whether this answer has a new send sealed (see `sealsSendsIn`). */
const sealsBy = (answer: Sealing | undefined): answer is Sealing => (answer ? (held ? answer.sealed : answer.seals) : false);

function sealingIn(channelId: string): Promise<Sealing> {
    // A switch still on its way to the server decides what this send is: asked before it lands, the answer is the old one.
    const switching = changing.get(channelId);
    if (switching) return switching.then(() => sealingIn(channelId));
    const kept = sealing.get(channelId);
    if (kept && Date.now() - kept.at < SEALING_TTL_MS) return sealsBy(kept.settled) ? Promise.resolve(kept.settled) : kept.answer;
    const entry: { at: number; answer: Promise<Sealing>; settled?: Sealing } = { at: Date.now(), answer: import("./mls-client").then((client) => client.askSealing(channelId)), ...(kept?.settled ? { settled: kept.settled } : {}) };
    sealing.set(channelId, entry);
    entry.answer.then(
        (answer) => {
            if (sealing.get(channelId) !== entry) return;
            const was = entry.settled;
            entry.settled = answer;
            // A conversation sealed (or opened) since this page last asked: what a screen drew from the old answer is asked again.
            if (was && sealsBy(was) !== sealsBy(answer)) sealingChanged(channelId);
        },
        // A question that could not be answered is asked again next time, never kept.
        () => void (sealing.get(channelId) === entry && sealing.delete(channelId))
    );
    // Past its time, an answer that seals is used while it is asked again, so
    // a send does not wait on that round trip: a stale "seal" can at worst seal
    // what no longer had to be. An answer that sends in the clear is always
    // asked again first.
    return sealsBy(entry.settled) ? Promise.resolve(entry.settled) : entry.answer;
}

/**
 * Forget what this page was told about sealing in `channelId`, so the next send
 * asks again: the conversation was just sealed (chosen for the pilot here, or a
 * plain send refused because somebody sealed it meanwhile).
 */
export function forgetSealing(channelId: string): void {
    sealing.delete(channelId);
    sealingChanged(channelId);
}

const sealingListeners = new Set<(channelId: string) => void>();

function sealingChanged(channelId: string): void {
    for (const listener of sealingListeners) listener(channelId);
}

/**
 * Told when what `sealsSendsIn` answers for a conversation may have changed
 * while a screen is open on it - sealed by the switch here, by a plain send
 * the server refused as sealed, or found sealed when asked again - so what a
 * screen drew from the old answer (Polar, app commands) is asked again.
 * Answers the unsubscribe.
 */
export function onSealingChanged(listener: (channelId: string) => void): () => void {
    sealingListeners.add(listener);
    return () => void sealingListeners.delete(listener);
}

/** Switches of a conversation's sealing this page sent and the server has not answered yet. */
const changing = new Map<string, Promise<void>>();

/**
 * Hold every send into `channelId` until `change` (the pilot switch) is
 * answered, then ask again: the screen shows the switch at once, so a message
 * typed right after it must not be sent on what the server said before it.
 */
export function sealingChanging(channelId: string, change: Promise<unknown>): void {
    sealing.delete(channelId);
    const settled: Promise<void> = change.then(
        () => undefined,
        () => undefined
    ).finally(() => {
        if (changing.get(channelId) === settled) changing.delete(channelId);
        sealing.delete(channelId);
        sealingChanged(channelId);
    });
    changing.set(channelId, settled);
}

/**
 * Whether `channelId` is a public channel, not end-to-end encrypted
 * (`encryption-policy.ts`): what its header and info say. False while sealed
 * chat is off and when it cannot be told.
 */
export async function publicUnsealed(channelId: string): Promise<boolean> {
    if (viewer === null) return false;
    return (await sealingIn(channelId).catch(() => null))?.open ?? false;
}

/** When each call's group was last brought in line with its roster, by `${channelId}/${room}`. */
const reconciledCalls = new Map<string, { at: number; run: Promise<void> }>();
const RECONCILED_CALLS_MAX = 64;
/** How long one roster check serves the reads of a call's binding after it. */
const RECONCILE_EVERY_MS = 5_000;

/**
 * Bring the conversation's group in line with its roster at most every few
 * seconds per call, not on every read of the binding: a rekey burst asks
 * once, but somebody who joins the call later without a leaf - or whose
 * device had no key package yet at the first check - is still added. A failed
 * attempt is forgotten so the next read tries again.
 */
function reconcileForCall(mls: { reconcile(channelId: string): Promise<void> }, channelId: string, room: string, now = Date.now()): Promise<void> {
    const key = `${channelId}/${room}`;
    const held = reconciledCalls.get(key);
    if (held && now - held.at < RECONCILE_EVERY_MS) return held.run;
    reconciledCalls.delete(key);
    if (reconciledCalls.size >= RECONCILED_CALLS_MAX) reconciledCalls.delete(reconciledCalls.keys().next().value!);
    const run = mls.reconcile(channelId).catch(() => {
        if (reconciledCalls.get(key)?.run === run) reconciledCalls.delete(key);
    });
    reconciledCalls.set(key, { at: now, run });
    return run;
}

/**
 * The conversation's MLS secret one call is bound to, or null when this browser
 * holds no group for it (sealed chat off, a public channel, a guest). See
 * `lib/chat/call-e2ee`.
 */
export async function callBinding(channelId: string, room: string): Promise<{ epoch: string; secret: Uint8Array } | null> {
    if (!sealedChatActive()) return null;
    const mls = await device().catch(() => null);
    if (!mls) return null;
    // A device that opened the conversation after its first sealed message
    // went out holds no leaf until someone sends again, and joining on its own
    // is refused while its account has none (`joinOnOpen`). The end that holds
    // the group adds the people missing from it now, as the next send would,
    // so the other end finds its Welcome when it reads its group again (seen
    // in the call e2e: one end at epoch 0, the other at none, never bound).
    if (mls.hasGroup(channelId)) await reconcileForCall(mls, channelId, room);
    // A conversation opened before anything in it was sealed has no group on
    // this device until the next open: the group made since is joined now, or
    // the call can never be bound to it (the other end announces its epoch,
    // this one none).
    if (!mls.hasGroup(channelId) && (await mls.joinOnOpen(channelId).catch(() => false))) keysArrived(channelId);
    if (!mls.hasGroup(channelId)) return null;
    return mls.currentCallSecret(channelId, room);
}

/**
 * The account key's HPKE pair from this browser, made first when the account
 * has none at all (BUG-0102): opening encrypted chat is all it takes, with no
 * button and no prompt, as WhatsApp and Signal make their keys at install. An
 * account whose key lives on another browser is not given a new one here - that
 * key is brought over by sign-in, a QR from that browser, or recovery.
 */
export async function accountHpkeFor(keys: Pick<typeof import("./account-key-client"), "deviceAccountHpke" | "setUpAccountKey">) {
    const held = await keys.deviceAccountHpke().catch(() => null);
    if (held) return held;
    if (!(await keys.setUpAccountKey().catch(() => false))) return null;
    return keys.deviceAccountHpke().catch(() => null);
}

/**
 * Open this browser's device as soon as a chat screen is shown, not at the
 * first sealed send or read: its account key and device are created then, and
 * its key packages published, so a member's next send adds it and nothing is
 * sealed past it. Best effort and silent.
 */
export function prepareSealedDevice(): void {
    if (viewer === null) return;
    void device().catch(() => undefined);
}

/**
 * Have this device join a sealed conversation's group as it is opened, so it
 * receives what is sent from then on (BUG-0232, `MlsDevice.joinOnOpen`). Once
 * per conversation and page; a failure is let go and tried at the next open.
 * When it joined, rows waiting on keys are opened again.
 */
export function joinSealedOnOpen(channelId: string): Promise<void> {
    if (viewer === null) return Promise.resolve();
    const known = joinedOnOpen.get(channelId);
    if (known) return known;
    const joining = device()
        .then(async (mls) => {
            const joined = await mls.joinOnOpen(channelId);
            if (joined) keysArrived(channelId);
            // The first send here then skips the catch-up and the roster; best effort, the send does them itself otherwise.
            await mls.warm(channelId).catch(() => undefined);
        })
        .catch((caught: unknown) => {
            joinedOnOpen.delete(channelId);
            console.warn("polaris: this device could not join the encrypted conversation it opened:", caught);
        });
    joinedOnOpen.set(channelId, joining);
    return joining;
}

/** How long the background joining waits between conversations past the first, to leave the screens their share of the rate limit. */
export const WARM_PACE_MS = 10_000;
/** How many conversations are joined back to back before that pace. */
export const WARM_AT_ONCE = 50;
/** How long after a refused or failed pass the next one starts. */
const WARM_RETRY_MS = 5 * 60 * 1000;
let warming: Promise<void> | null = null;

/**
 * Join every sealed conversation's group this device is not in yet and fetch
 * its history keys, the latest first and one at a time, so the first open and
 * the first call find them ready. Does nothing until the account key is here.
 * One pass at a time; a conversation that fails is left for its next open.
 */
export function warmSealedConversations(): Promise<void> {
    if (viewer === null) return Promise.resolve();
    const userId = viewer;
    warming ??= (async () => {
        const mls = await device();
        if (!mls.holdsAccountKey) {
            keyCheckedAt = 0;
            await lookForLateKey(mls);
            if (!mls.holdsAccountKey) return;
            // Said to the server too: its device list marks this one as holding the key.
            await mls.register?.();
        }
        let joinedSoFar = 0;
        for (const channelId of await mls.sealedConversations()) {
            if (viewer !== userId) return;
            if (mls.hasGroup(channelId)) continue;
            if (joinedSoFar >= WARM_AT_ONCE) await new Promise((resolve) => setTimeout(resolve, WARM_PACE_MS));
            try {
                if (!(await mls.joinOnOpen(channelId))) continue;
                joinedSoFar += 1;
                keysArrived(channelId);
                await mls.fetchHistoryKeys(channelId);
                await mls.warm(channelId);
            } catch (caught) {
                // Out of the rate limit: the rest waits for the next pass.
                if ((caught as { status?: number })?.status === 429) throw caught;
                console.warn("polaris: an encrypted conversation could not be prepared on this device:", caught);
            }
        }
    })()
        .catch((caught: unknown) => {
            console.warn("polaris: encrypted conversations could not be prepared on this device:", caught);
            setTimeout(() => void (viewer === userId && warmSealedConversations()), WARM_RETRY_MS);
        })
        .finally(() => {
            warming = null;
        });
    return warming;
}

function device(): Promise<MlsDevice> {
    const userId = viewer;
    if (!userId) return Promise.reject(new Error("sealed chat is off"));
    // A plain http page has no browser cryptography: refused at once, never waited on (`secure-origin.ts`).
    if (!sealedCryptoAvailable()) return Promise.reject(insecureOriginError());
    // Imported on first use, so a page with sealed chat off never loads them.
    opening ??= Promise.all([import("./mls-browser"), import("./account-key-client")])
        .then(async ([browser, keys]) => {
            // Listening before the key is looked for: one kept while the device opens (a
            // hand-over answered in the meantime) is looked for again once it is open,
            // not missed until the next look half a minute on.
            stopKeyWatch ??= keys.onAccountKeyKept(accountKeyKept);
            keyCheckedAt = Date.now();
            const mls = await browser.openBrowserDevice(userId, (await accountHpkeFor(keys)) ?? undefined);
            setKeyHere(mls.holdsAccountKey);
            return mls;
        })
        .catch((caught: unknown) => {
            opening = null;
            throw caught;
        });
    const current = opening;
    void current.then((mls) => lookForLateKey(mls)).catch(() => undefined);
    return current;
}

function setKeyHere(next: boolean | null): void {
    if (keyHere === next) return;
    keyHere = next;
    for (const listener of keyHereListeners) listener();
}

/**
 * A device opened before the account key reached this browser - the page was
 * open when it was signed in elsewhere, handed over or restored - kept no
 * account key for the rest of the page (BUG-0232). Looked for again at most
 * every `KEY_RECHECK_MS`; once found the device takes it, and every row that
 * waited on the account's envelopes is opened again.
 */
function lookForLateKey(mls: MlsDevice, now = Date.now()): Promise<void> {
    if (mls.holdsAccountKey || now - keyCheckedAt < KEY_RECHECK_MS) return Promise.resolve();
    keyCheckedAt = now;
    return import("./account-key-client")
        .then((keys) => keys.deviceAccountHpke())
        .then((account) => {
            if (!account || mls.holdsAccountKey) return;
            mls.adoptAccount(account);
            setKeyHere(true);
            for (const channelId of new Set([...waitingRows.values()].map((row) => row.channelId))) keysArrived(channelId);
        })
        .catch(() => undefined);
}

/**
 * An account key was just kept on this browser (a recovery code, a sign-in, a
 * QR hand-over on this same page): the device looks for it now rather than at
 * its next look `KEY_RECHECK_MS` on, and what waited on it opens (BUG-0259).
 */
function accountKeyKept(): void {
    keyCheckedAt = 0;
    void opening?.then((mls) => lookForLateKey(mls)).catch(() => undefined);
}

/** Whether this device is known not to hold the account's chat key, so sealed rows waiting here never open by themselves. */
export function sealedKeyMissingHere(): boolean {
    return keyHere === false;
}

/** Told whenever `sealedKeyMissingHere` changes. */
export function onSealedKeyHere(listener: () => void): () => void {
    keyHereListeners.add(listener);
    return () => void keyHereListeners.delete(listener);
}

function searchIndex(): Promise<SealedSearchIndex> {
    const userId = viewer;
    if (!userId) return Promise.reject(new Error("sealed chat is off"));
    indexing ??= Promise.all([import("./mls-browser"), import("./sealed-search-index")])
        .then(([browser, search]) => search.SealedSearchIndex.open(browser.browserDeviceId(userId)))
        .catch((caught: unknown) => {
            indexing = null;
            throw caught;
        });
    return indexing;
}

/** Keep an opened message searchable on this device; a failure costs only the search. */
function index(channelId: string, id: string, editedAt: string | undefined, content: SealedContent | null): void {
    const words = searchableWords(content);
    if (!words) return;
    searchIndex()
        .then((kept) => kept.record({ id, channelId, ...(editedAt ? { editedAt } : {}), body: words }))
        .catch((caught: unknown) => console.warn("polaris: an opened message could not be kept searchable here:", caught));
}

/** The words a message is found by: a forum post's title as well as its text. */
function searchableWords(content: SealedContent | null | undefined): string | undefined {
    return content?.title ? `${content.title}\n\n${content.body}` : content?.body;
}

/** The shared search segments this account may read, opening in a Worker (`search-segments-client.ts`). */
function sharedSegments(): Promise<SegmentReader> {
    if (!viewer) return Promise.reject(new Error("sealed chat is off"));
    sharing ??= Promise.all([device(), import("./search-segments-client")])
        .then(([mls, shared]) => {
            let host = shared.pageSearchHost();
            try {
                if (typeof Worker !== "undefined") host = shared.workerSearchHost();
            } catch (caught) {
                console.warn("polaris: sealed search runs on the page, its Worker did not start:", caught);
            }
            return new shared.SegmentReader(mls, host);
        })
        .catch((caught: unknown) => {
            sharing = null;
            throw caught;
        });
    return sharing;
}

/**
 * Messages the shared segments name for `term` that this device has not
 * kept: opened here first, and kept only when their words, as they are now,
 * hold it - a segment can hide a match but never show one.
 */
async function segmentEntries(term: string, channelId: string | null, limit: number, known: ReadonlySet<string>): Promise<IndexedSealed[]> {
    const reader = await sharedSegments();
    const refresh = reader.refresh().catch((caught: unknown) => console.warn("polaris: shared search segments could not be read:", caught));
    await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, SEGMENT_WAIT_MS))]);
    const candidates = (await reader.search(term, channelId, limit)).filter((hit) => !known.has(hit.id));
    const byChannel = new Map<string, SealedRef[]>();
    for (const hit of candidates) byChannel.set(hit.channelId, [...(byChannel.get(hit.channelId) ?? []), hit.editedAt ? { id: hit.id, editedAt: hit.editedAt } : hit.id]);
    const out: IndexedSealed[] = [];
    for (const [channel, refs] of byChannel) {
        const contents = await openVersioned(channel, refs).catch(() => new Map<string, OpenedVersion>());
        for (const ref of refs) {
            const found = contents.get(refId(ref));
            const words = searchableWords(found?.content);
            if (!words || !bodyMatches(words, term)) continue;
            // The version that opened, which an edit since the segment was built moved past the ref's.
            out.push({ id: refId(ref), channelId: channel, ...(found?.editedAt ? { editedAt: found.editedAt } : {}), body: words });
        }
    }
    return out;
}

/**
 * The sealed messages whose words hold `term`, newest first, in `channelId`
 * when one is named: what this device opened, and what the conversation's
 * shared segments name and opens here. Empty while sealed chat is off.
 */
export async function searchSealedText(term: string, channelId: string | null, limit: number): Promise<string[]> {
    return (await searchSealedEntries(term, channelId, limit)).map((entry) => entry.id);
}

/** As `searchSealedText`, with the words each was found in and the version they are. */
export async function searchSealedEntries(term: string, channelId: string | null, limit: number): Promise<IndexedSealed[]> {
    if (!sealedChatActive() || !term.trim()) return [];
    const index = await searchIndex();
    const ids = await index.search(term, channelId, limit);
    const own = ids.flatMap((id) => index.entry(id) ?? []);
    const shared = await segmentEntries(term, channelId, limit, new Set(ids)).catch((caught: unknown) => {
        console.warn("polaris: shared search segments could not be searched:", caught);
        return [] as IndexedSealed[];
    });
    if (!shared.length) return own;
    return [...own, ...shared].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).slice(0, limit);
}

/** Put this conversation's epochs through a segment build soon, each at most every `BUILD_EVERY_MS`. */
function buildSoon(channelId: string, epochs: Iterable<bigint>): void {
    const now = Date.now();
    const due = [...new Set(epochs)].filter((epoch) => now - (builtAt.get(`${channelId}/${epoch}`) ?? -Infinity) >= BUILD_EVERY_MS);
    if (!due.length) return;
    for (const epoch of due) builtAt.set(`${channelId}/${epoch}`, now);
    const forViewer = viewer;
    setTimeout(() => {
        if (viewer !== forViewer || !viewer) return;
        void Promise.all([device(), searchIndex(), import("./search-segments-client")])
            .then(async ([mls, index, shared]) => {
                for (const epoch of due) await shared.buildSegments(mls, index, channelId, epoch);
            })
            .catch((caught: unknown) => console.warn("polaris: a shared search segment could not be built:", caught));
    }, BUILD_DELAY_MS);
}

/** Drop messages the server says are gone from this device's search index. */
export async function forgetSealedText(ids: readonly string[]): Promise<void> {
    if (!sealedChatActive() || !ids.length) return;
    forgetOpenedRows(ids);
    await (await searchIndex()).forget(ids);
}

/** This device's copy of what it opened (`sealed-opened-store.ts`); null where the page cannot keep one. */
let keeping: Promise<SealedOpenedStore | null> | null = null;
/** Versions known to be in that copy, so a redraw writes nothing again. */
const keptVersions = new Set<string>();
/** Conversations behind the chat lock: nothing of theirs is kept on the device or read back from it. */
const unkept = new Set<string>();

function openedStore(): Promise<SealedOpenedStore | null> | null {
    const userId = viewer;
    if (!userId || typeof indexedDB === "undefined" || !sealedCryptoAvailable()) return null;
    keeping ??= Promise.all([import("./mls-browser"), import("./sealed-opened-store")])
        .then(async ([browser, store]) => {
            // A browser with no device yet has kept nothing, and a signed-out one must not get a database back.
            const known = browser.existingBrowserDeviceId(userId);
            if (known) return store.SealedOpenedStore.open(known);
            keeping = null;
            return null;
        })
        .catch((caught: unknown) => {
            keeping = null;
            console.warn("polaris: this device's copy of opened messages is unavailable:", caught);
            return null;
        });
    return keeping;
}

/** Take out of `missing` every version this device kept, and answer what they hold. */
async function restoreKept(channelId: string, missing: Map<string, SealedRef>): Promise<Map<string, OpenedVersion>> {
    const out = new Map<string, OpenedVersion>();
    if (unkept.has(channelId)) return out;
    const store = await openedStore();
    if (!store) return out;
    const wanted = [...missing.values()].map((ref) => (typeof ref === "string" ? { id: ref } : ref));
    const found = await store.read(channelId, wanted).catch((caught: unknown) => {
        console.warn("polaris: this device's copy of opened messages could not be read:", caught);
        return new Map<string, Uint8Array>();
    });
    for (const { id, editedAt } of wanted) {
        const bytes = found.get(id);
        const content = bytes ? decodeSealedContent(bytes) : null;
        if (!content || unkept.has(channelId)) continue;
        const version = versionKey(id, editedAt);
        keptVersions.add(version);
        noteNotWaiting(version);
        keep(version, content);
        missing.delete(id);
        out.set(id, { content, ...(editedAt ? { editedAt } : {}) });
    }
    return out;
}

/** One opened row of a conversation, as the screen holds it. */
export interface OpenedRow {
    readonly id: string;
    readonly channelId: string;
    readonly editedAt?: string;
    readonly expiresAt?: string;
}

/** Keep these opened rows on this device, so they draw at once next time. Best effort. */
export function keepOpenedRows(rows: readonly OpenedRow[]): void {
    const byChannel = new Map<string, KeptOpened[]>();
    for (const row of rows) {
        const version = versionKey(row.id, row.editedAt);
        const content = opened.get(version);
        if (!content || unkept.has(row.channelId) || keptVersions.has(version)) continue;
        keptVersions.add(version);
        const entry = { id: row.id, ...(row.editedAt ? { editedAt: row.editedAt } : {}), ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}), content: encodeSealedContent(content) };
        byChannel.set(row.channelId, [...(byChannel.get(row.channelId) ?? []), entry]);
    }
    if (!byChannel.size) return;
    void openedStore()?.then(async (store) => {
        for (const [channelId, entries] of byChannel) {
            // Locked while this was on its way.
            if (!store || unkept.has(channelId)) continue;
            await store.keep(channelId, entries).catch((caught: unknown) => console.warn("polaris: an opened message could not be kept on this device:", caught));
        }
    });
}

/** Rows that were deleted: their copy goes too. */
export function forgetOpenedRows(ids: readonly string[]): void {
    if (!ids.length) return;
    void openedStore()?.then((store) => store?.forget(ids)).catch(() => undefined);
}

/** A conversation behind the chat lock keeps nothing here, and what it had is deleted; once the lock is off it is kept again. */
export function setConversationKept(channelId: string, kept: boolean): void {
    if (kept) return void unkept.delete(channelId);
    if (unkept.has(channelId)) return;
    unkept.add(channelId);
    keptVersions.clear();
    void openedStore()?.then((store) => store?.forgetConversation(channelId)).catch(() => undefined);
}

function keep(id: string, content: SealedContent | null): void {
    opened.delete(id);
    opened.set(id, content);
    while (opened.size > OPENED_LIMIT) opened.delete(opened.keys().next().value as string);
}

/**
 * Sealed rows whose signature checked out but whose epoch's key has not reached
 * this account yet, by version key: drawn as "Waiting for this message" and
 * opened again when keys arrive (`keysArrived`), never kept as did-not-open.
 */
const waitingRows = new Map<string, { readonly channelId: string; readonly epoch: bigint }>();
/** When this page last asked for each waiting epoch's key, by `channelId/epoch`. */
const askedAt = new Map<string, number>();
/**
 * A page asks the holders again for the same epoch's key no sooner than this.
 * Per epoch, never per conversation (BUG-0259): a row of a new epoch waited out
 * the rest of an ask made for an earlier one, and nothing asked for it after.
 */
const ASK_AGAIN_MS = 20_000;
const keyListeners = new Set<(channelId: string) => void>();

/**
 * How long a sealed row may wait on this device before it stops saying it is
 * on its way (BUG-0232): past this it reads as stuck, with why and what opens
 * it, and the server is told once per conversation and page, so a device that
 * never opens what it is sent is seen instead of waiting in silence.
 */
export const STUCK_AFTER_MS = 60_000;
/** When this page first found each waiting row waiting, by version key. */
const waitingSince = new Map<string, number>();
/** Waiting rows that passed `STUCK_AFTER_MS`, by version key. */
const stuckRows = new Set<string>();
/** Conversations whose stuck rows this page already reported. */
const reportedStuck = new Set<string>();
const stuckListeners = new Set<() => void>();
let stuckTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Whether this version of a sealed row may still be read on this device and
 * has not been: it is waiting for its key or has not been tried yet (BUG-0127).
 * One that was tried and did not open is not: no wait opens it, and holding
 * the read mark before it would pin every later message unread for good.
 */
export function sealedUnreadHere(id: string, editedAt?: string): boolean {
    const key = versionKey(id, editedAt);
    return waitingRows.has(key) || !opened.has(key);
}

/** Whether this version of a sealed row has waited past `STUCK_AFTER_MS` on this device and still has not opened. */
export function sealedStuckHere(id: string, editedAt?: string): boolean {
    return stuckRows.has(versionKey(id, editedAt));
}

/** Told whenever a row starts or stops being stuck; answers the unsubscribe. */
export function onSealedStuck(listener: () => void): () => void {
    stuckListeners.add(listener);
    return () => void stuckListeners.delete(listener);
}

/**
 * Whether `channelId` has sealed rows on this page still waiting for a key
 * (BUG-0295): what the missing-key notice is shown by, per conversation, so a
 * conversation with nothing that failed to open - a plain one above all - never
 * shows it.
 */
export function sealedWaitingIn(channelId: string): boolean {
    for (const row of waitingRows.values()) if (row.channelId === channelId) return true;
    return false;
}

/** Whether this version of a sealed row is waiting for a key, rather than only still opening. */
export function sealedWaitingHere(id: string, editedAt?: string): boolean {
    return waitingRows.has(versionKey(id, editedAt));
}

const waitingListeners = new Set<() => void>();

/** Told whenever a row starts or stops waiting; answers the unsubscribe. */
export function onSealedWaiting(listener: () => void): () => void {
    waitingListeners.add(listener);
    return () => void waitingListeners.delete(listener);
}

function waitingChanged(): void {
    for (const listener of waitingListeners) listener();
}

/**
 * Forget the waiting entries of `id` other than `keep` (every one when null):
 * a row edited while it waited is drawn at its new version, and one deleted is
 * not drawn at all, so the old version would hold `sealedWaitingIn` - and the
 * missing-key notice - for the rest of the page with nothing on screen waiting
 * (BUG-0314). Message ids carry no "@", so `id@` names its versions alone.
 */
function forgetOtherVersions(id: string, keep: string | null): boolean {
    let changed = false;
    for (const key of [...waitingRows.keys()]) {
        if (key === keep || (key !== id && !key.startsWith(`${id}@`))) continue;
        waitingRows.delete(key);
        waitingSince.delete(key);
        if (stuckRows.delete(key)) for (const listener of stuckListeners) listener();
        changed = true;
    }
    return changed;
}

/**
 * What a surface holds now for each of these messages: a deleted row waits on
 * nothing, and a sealed one waits at most at the version it stands at. Only
 * the ids given are touched, so a surface never clears what another one is
 * still waiting on (BUG-0314).
 */
export function settleWaiting(
    messages: readonly { readonly id: string; readonly deleted?: boolean; readonly sealed?: boolean; readonly sealedEditedAt?: string }[]
): void {
    let changed = false;
    for (const message of messages) {
        const keep = message.deleted ? null : message.sealed ? versionKey(message.id, message.sealedEditedAt) : undefined;
        // Neither deleted nor sealed: this surface says nothing about the row's seal.
        if (keep === undefined) continue;
        if (forgetOtherVersions(message.id, keep)) changed = true;
    }
    if (changed) waitingChanged();
}

function noteWaiting(key: string, channelId: string, epoch: bigint, now = Date.now()): void {
    const older = forgetOtherVersions(key.split("@")[0]!, key);
    const added = !waitingRows.has(key);
    waitingRows.set(key, { channelId, epoch });
    if (added || older) waitingChanged();
    if (waitingSince.has(key)) return;
    waitingSince.set(key, now);
    stuckTimer ??= setTimeout(checkStuck, STUCK_AFTER_MS);
}

function noteNotWaiting(key: string): void {
    // Opened at this version: no other version of the row is waiting either.
    const older = forgetOtherVersions(key.split("@")[0]!, key);
    if (waitingRows.delete(key) || older) waitingChanged();
    waitingSince.delete(key);
    if (stuckRows.delete(key)) for (const listener of stuckListeners) listener();
}

function forgetStuck(): void {
    if (stuckTimer) clearTimeout(stuckTimer);
    stuckTimer = null;
    waitingSince.clear();
    reportedStuck.clear();
    if (stuckRows.size) {
        stuckRows.clear();
        for (const listener of stuckListeners) listener();
    }
}

/**
 * Mark the rows that waited past `STUCK_AFTER_MS`, tell the server about each
 * conversation once, and look again when the next one is due. What is reported
 * is how many rows and whether this device holds the account key - never what
 * a row says, or any key.
 */
function checkStuck(now = Date.now()): void {
    stuckTimer = null;
    let next = Infinity;
    let changed = false;
    const counts = new Map<string, number>();
    for (const [key, since] of waitingSince) {
        const row = waitingRows.get(key);
        if (!row) {
            waitingSince.delete(key);
            continue;
        }
        const due = since + STUCK_AFTER_MS;
        if (due > now) {
            next = Math.min(next, due);
            continue;
        }
        if (!stuckRows.has(key)) {
            stuckRows.add(key);
            changed = true;
        }
        counts.set(row.channelId, (counts.get(row.channelId) ?? 0) + 1);
    }
    if (changed) for (const listener of stuckListeners) listener();
    // Rows still stuck are asked for again every `STUCK_AFTER_MS` while the page is open (BUG-0314):
    // asking only once, when they turned stuck, left them waiting for good whenever no device holding
    // their key had a page open in that minute - a holder that came back later was never asked.
    if (counts.size) next = Math.min(next, now + STUCK_AFTER_MS);
    if (next !== Infinity) stuckTimer = setTimeout(checkStuck, Math.max(next - now, 1_000));
    if (!counts.size || viewer === null) return;
    const fresh = new Set([...counts.keys()].filter((channelId) => !reportedStuck.has(channelId)));
    for (const channelId of fresh) reportedStuck.add(channelId);
    void device()
        .then(async (mls) => {
            for (const [channelId, rows] of counts) {
                // A holder who came online since the last ask passes the key over.
                forgetAsked(channelId);
                askForWaiting(mls, channelId);
                // The server is told once per conversation and page.
                if (fresh.has(channelId)) await mls.reportStuck(channelId, rows);
            }
        })
        .catch(() => undefined);
}

const openedListeners = new Set<(channelId: string) => void>();

/**
 * Told when sealed messages of a conversation open on this page for the first
 * time, late ones included (their key arrived after they did); answers the
 * unsubscribe. A read held back at a row that had not opened (`sealedUnreadHere`)
 * goes out from here, since nothing the conversation holds changes when a row's
 * words land (BUG-0310).
 */
export function onSealedOpened(listener: (channelId: string) => void): () => void {
    openedListeners.add(listener);
    return () => void openedListeners.delete(listener);
}

/** Told when keys may have reached this account in a conversation; answers the unsubscribe. */
export function onKeysArrived(listener: (channelId: string) => void): () => void {
    keyListeners.add(listener);
    return () => void keyListeners.delete(listener);
}

/** Keys were sealed to this account in `channelId` (a live frame): what waited on them is opened again. */
export function keysArrived(channelId: string): void {
    for (const listener of keyListeners) listener(channelId);
}

/** A device of somebody in `channelId` is waiting for keys: this one seals over what it holds. */
export function answerKeyRequest(channelId: string): void {
    if (viewer === null) return;
    void device()
        .then((mls) => mls.shareEpochKeys(channelId, true))
        .catch(() => undefined);
}

/** What this page already opened for `id` as last edited at `editedAt`: content, null (did not open), or undefined (not tried). */
export function openedContent(id: string, editedAt?: string): SealedContent | null | undefined {
    return opened.get(versionKey(id, editedAt));
}

/** The content to seal from a send or edit, with no empty field. */
function contentOf(input: SealedContent): SealedContent {
    return {
        body: input.body,
        ...(input.translation ? { translation: input.translation } : {}),
        ...(input.files?.length ? { files: input.files } : {}),
        ...(input.poll ? { poll: input.poll } : {}),
        ...(input.title ? { title: input.title } : {}),
        ...(input.link ? { link: input.link } : {}),
        ...(input.link && input.linkImage ? { linkImage: input.linkImage } : {}),
        ...(input.forwarded ? { forwarded: true as const } : {}),
        ...(input.wifi ? { wifi: input.wifi } : {})
    };
}

/** How long a send waits for its link's card before going without one. */
const CARD_WAIT_MS = 5_000;

/**
 * The card for the first link in `body`, for the seal: asked of the server
 * (`sealedLinkCardAction`), which looks it up as it would for any message and
 * keeps nothing tying it to this one, with its picture made small here. Null
 * when there is no link or no card may be made here. The message never waits
 * longer than `CARD_WAIT_MS` for both, goes with the words alone when only the
 * picture is late, and never fails for want of either.
 */
export async function linkCardFor(channelId: string, body: string): Promise<Pick<SealedContent, "link" | "linkImage"> | null> {
    const link = core.firstLink(body);
    if (!link) return null;
    const deadline = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
            deadline.abort();
            resolve(null);
        }, CARD_WAIT_MS);
    });
    try {
        const { sealedLinkCardAction } = await import("@/app/(app)/chat/actions");
        const asked = sealedLinkCardAction(channelId, link).then((answer) => answer.preview);
        const view = await Promise.race([asked, late]);
        if (!view) return null;
        const card = sealedLinkSchema.safeParse({
            url: view.url,
            target: view.target,
            title: view.title,
            description: view.description,
            author: view.author,
            siteName: view.siteName,
            accent: view.accent
        });
        if (!card.success) return null;
        const picture = view.hasImage ? await Promise.race([cardPicture(view.id, deadline.signal), late]) : null;
        return { link: card.data, ...(picture ? { linkImage: picture } : {}) };
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** `input` with its link's card added, unless it carries one or a poll (whose body is a question). */
async function withCard<T extends SealedContent & { channelId: string }>(input: T): Promise<T> {
    if (input.link || input.poll) return input;
    const card = await linkCardFor(input.channelId, input.body);
    return card ? { ...input, ...card } : input;
}

export interface SealedSendInput extends SealedContent {
    channelId: string;
    /** The outbox key: the message id inside the seal and the send's idempotency key. */
    clientKey: string;
    parentId?: string | null;
    replyToId?: string | null;
    /** With `poll`: the rules the server keeps beside its answer rows. */
    pollRules?: { readonly multiple: boolean; readonly hideResults: boolean; readonly anonymous: boolean; readonly hours: number };
    /** With `title`: the new forum post's tags, which the server keeps beside the post. */
    forumTags?: readonly string[];
    /** Which of `files` are to be seen once, by position (kept beside the seal; their keys stay inside it). */
    viewOnce?: readonly ViewOnceChoice[];
}

/** Seal and send one message; answers the stored message's id. */
export async function sendSealedMessage(input: SealedSendInput): Promise<string> {
    // The link card is asked beside opening the device and catching the group
    // up, not ahead of them: the seal waits for it only once the group is
    // current (`MlsDevice.sendSealed`). It never rejects.
    const sealed = withCard(input).then(contentOf);
    const mls = await device();
    await mls.ensureGroup(input.channelId);
    // What the server keeps beside the seal does not depend on the card.
    const bare = contentOf(input);
    const id = await mls.sendSealed(input.channelId, sealed.then(encodeSealedContent), {
        clientKey: input.clientKey,
        parentId: input.parentId ?? null,
        replyToId: input.replyToId ?? null,
        ...(bare.files ? { uploads: bare.files.map((file) => file.id) } : {}),
        ...(bare.files && input.viewOnce?.length ? { viewOnce: input.viewOnce } : {}),
        ...(bare.poll ? { poll: { options: bare.poll.options.length, multiple: input.pollRules?.multiple ?? false, hideResults: input.pollRules?.hideResults ?? false, anonymous: input.pollRules?.anonymous ?? true, hours: input.pollRules?.hours ?? core.DEFAULT_POLL_HOURS } } : {}),
        ...(bare.title ? { forum: { tagIds: input.forumTags ?? [] } } : {})
    });
    const content = await sealed;
    keep(id, content);
    index(input.channelId, id, undefined, content);
    // Who it names, said beside the seal - account ids and the room, never words (`sealed-mentions.ts`).
    void import("./sealed-mentions-client")
        .then((mentions) => mentions.noteMentions(id, content.body))
        .catch((caught: unknown) => console.warn("polaris: who a sealed message names was not said:", caught));
    return id;
}

/**
 * Seal one message now and have the server send it at `sendAt`
 * (docs/chat-e2ee-mls.md, "Sealed scheduled messages"); answers the waiting
 * row's id. Text and files only, as a plain scheduled message.
 */
export async function scheduleSealedMessage(input: Omit<SealedSendInput, "pollRules" | "forumTags" | "poll" | "title"> & { sendAt: string }): Promise<string> {
    // As a send: the card is asked beside the catch-up.
    const sealed = withCard(input).then((carded) => encodeSealedContent(contentOf(carded)));
    const mls = await device();
    await mls.ensureGroup(input.channelId);
    const bare = contentOf(input);
    return mls.scheduleSealed(input.channelId, sealed, {
        clientKey: input.clientKey,
        parentId: input.parentId ?? null,
        replyToId: input.replyToId ?? null,
        ...(bare.files ? { uploads: bare.files.map((file) => file.id) } : {}),
        sendAt: input.sendAt
    });
}

/** Open this account's sealed scheduled messages; answers what each opened to (null for one that did not), by row id. */
export async function openScheduled(channelId: string, rows: readonly { readonly id: string; readonly sealed: SealedStored }[]): Promise<ReadonlyMap<string, SealedContent | null>> {
    const out = new Map<string, SealedContent | null>();
    if (!rows.length) return out;
    const mls = await device();
    for (const row of rows) {
        const opened = await mls.openScheduled(channelId, row.sealed).catch(() => null);
        out.set(row.id, opened ? decodeSealedContent(opened) : null);
    }
    return out;
}

/**
 * Seal these scheduled messages again at the conversation's current epoch, so
 * they still go after its keys changed. Answers how many were sealed again; one
 * that does not open on this device is left as it was.
 */
export async function resealScheduled(channelId: string, rows: readonly { readonly id: string; readonly sealed: SealedStored }[]): Promise<number> {
    if (!rows.length) return 0;
    const mls = await device();
    await mls.ensureGroup(channelId);
    let done = 0;
    for (const row of rows) {
        if (await mls.resealScheduled(channelId, row.id, row.sealed).catch((caught: unknown) => (console.warn("polaris: a scheduled message was not sealed again:", caught), false))) done += 1;
    }
    return done;
}

/**
 * How a failed sealed send reads to the outbox: refused when the server
 * answered it with a refusal, else unreachable (sent again later). Never sent
 * in the clear instead.
 */
export function sealedSendFailure(caught: unknown): "refused" | "unreachable" {
    // By name and status rather than class, so this module does not load the MLS client.
    const failure = caught as { name?: unknown; status?: unknown } | null;
    const status = typeof failure?.status === "number" ? failure.status : 0;
    // A build without the MLS binding (`mls-browser.ts`, MLS_UNAVAILABLE): waiting never brings it.
    if (failure?.name === "MlsUnavailable") return "refused";
    // A page without the browser's cryptography (plain http): only the secure address brings it.
    if (isInsecureOrigin(caught)) return "refused";
    // An edit whose earlier version does not open here: sending it would drop the files it carries.
    if (failure?.name === EDIT_UNOPENED) return "refused";
    return failure?.name === "MlsRequestError" && status >= 400 && status < 500 && status !== 429 ? "refused" : "unreachable";
}

/**
 * Open these sealed messages of one conversation; answers what each opened
 * to (null for one that did not), by id. Versions already opened on this page
 * are not asked for again.
 */
export async function openSealed(channelId: string, refs: readonly SealedRef[]): Promise<ReadonlyMap<string, SealedContent | null>> {
    return new Map([...(await openVersioned(channelId, refs))].map(([id, found]) => [id, found.content]));
}

/** Sealed rows that came with a page of messages, by `channelId/messageId`; taken once each. Bounded. */
const handed = new Map<string, SealedWire>();
const MOST_HANDED = 500;

/** Keep the sealed rows a page read brought (`readSinceAction`, or the history route's `?after=`), so opening them asks nothing more. */
export function handSealed(channelId: string, rows: readonly SealedWire[] | undefined): void {
    for (const row of rows ?? []) {
        handed.set(`${channelId}/${row.id}`, row);
        if (handed.size > MOST_HANDED) handed.delete(handed.keys().next().value!);
    }
}

function takeHanded(channelId: string, ids: readonly string[]): SealedWire[] {
    return ids.flatMap((id) => {
        const row = handed.get(`${channelId}/${id}`);
        handed.delete(`${channelId}/${id}`);
        return row ? [row] : [];
    });
}

/** What a sealed message opened to, and the version that is: when it was last edited (absent if never). */
interface OpenedVersion {
    readonly content: SealedContent | null;
    readonly editedAt?: string;
}

/**
 * As `openSealed`, with the version each one opened at. The server hands out
 * a message as it stands, which may be later than the version a ref names (a
 * search segment built before an edit): what it opened to is kept, and
 * indexed, under the version the server handed out, never under the ref's.
 */
async function openVersioned(channelId: string, refs: readonly SealedRef[]): Promise<ReadonlyMap<string, OpenedVersion>> {
    const out = new Map<string, OpenedVersion>();
    const missing = new Map<string, SealedRef>();
    for (const ref of refs) {
        const known = opened.get(refKey(ref));
        const editedAt = typeof ref === "string" ? undefined : ref.editedAt;
        if (known !== undefined) out.set(refId(ref), { content: known, ...(editedAt ? { editedAt } : {}) });
        else missing.set(refId(ref), ref);
    }
    if (!missing.size) return out;
    // Opened here before: drawn from this device's own copy, with no device to load and nothing asked.
    const restored = await restoreKept(channelId, missing);
    for (const [id, found] of restored) out.set(id, found);
    if (restored.size) for (const listener of openedListeners) listener(channelId);
    if (!missing.size) return out;
    // Read without joining the group: the history keys sealed to this account open it.
    const mls = await device();
    const heldAtRead = mls.holdsAccountKey;
    const ids = [...missing.keys()];
    // Opened here for the first time: the second tick for each (`sealed-delivered.ts`).
    const decrypted: string[] = [];
    for (let start = 0; start < ids.length; start += READ_PAGE) {
        const page = ids.slice(start, start + READ_PAGE);
        const rows = await mls.readSealed(channelId, page, takeHanded(channelId, page));
        const byId = new Map(rows.map((row) => [row.id, row]));
        buildSoon(channelId, rows.filter((row) => row.opened).map((row) => row.epoch));
        for (const id of page) {
            const row = byId.get(id);
            const content = row?.opened ? decodeSealedContent(row.opened) : null;
            const ref = missing.get(id)!;
            // A row handed out is the version it is; one not handed out is kept as missing under the ref.
            const editedAt = row ? row.editedAt : typeof ref === "string" ? undefined : ref.editedAt;
            // Waiting for its key: not kept as did-not-open, so it is opened again once the key arrives.
            if (row?.waiting && !content) {
                noteWaiting(versionKey(id, editedAt), channelId, row.epoch);
                out.set(id, { content: null, ...(editedAt ? { editedAt } : {}) });
                continue;
            }
            noteNotWaiting(versionKey(id, editedAt));
            keep(row ? versionKey(id, editedAt) : refKey(ref), content);
            index(channelId, id, editedAt, content);
            out.set(id, { content, ...(editedAt ? { editedAt } : {}) });
            if (content) decrypted.push(id);
        }
    }
    noteOpened(channelId, decrypted);
    if (decrypted.length) for (const listener of openedListeners) listener(channelId);
    // The account key reached the device while these rows were read without it: the
    // rows it would open were noted waiting after the key's own "opened again" went out.
    if (!heldAtRead && mls.holdsAccountKey && [...waitingRows.values()].some((row) => row.channelId === channelId)) keysArrived(channelId);
    askForWaiting(mls, channelId);
    return out;
}

/** Tell the conversation's people this page waits for keys (at most every `ASK_AGAIN_MS`), so their devices seal them over. */
function askForWaiting(mls: MlsDevice, channelId: string, now = Date.now()): void {
    const epochs = new Set([...waitingRows.values()].filter((row) => row.channelId === channelId).map((row) => row.epoch));
    const due = [...epochs].filter((epoch) => now - (askedAt.get(`${channelId}/${epoch}`) ?? -Infinity) >= ASK_AGAIN_MS);
    if (!due.length) return;
    for (const epoch of due) askedAt.set(`${channelId}/${epoch}`, now);
    void mls.askForEpochKeys(channelId, due).catch(() => undefined);
}

/** Let the next `askForWaiting` in this conversation ask for every epoch again. */
function forgetAsked(channelId: string): void {
    for (const slot of [...askedAt.keys()]) if (slot.startsWith(`${channelId}/`)) askedAt.delete(slot);
}

/**
 * What a report of this sealed message hands the moderators: its own key, which
 * opens it and nothing else (docs/chat-e2ee-mls.md, "Sealed reports"). Null
 * when sealed chat is off here or the message does not open on this device.
 */
export async function discloseSealed(channelId: string, messageId: string): Promise<string | null> {
    if (!sealedChatActive()) return null;
    const mls = await device();
    return mls.discloseSealed(channelId, messageId).catch(() => null);
}

/**
 * The keys of these sealed messages for a report of their whole conversation,
 * by id; one that does not open here is left out and goes with no words.
 */
export async function discloseSealedMany(channelId: string, messageIds: readonly string[]): Promise<Record<string, string>> {
    if (!sealedChatActive() || !messageIds.length) return {};
    const found = await Promise.all(messageIds.map(async (id) => [id, await discloseSealed(channelId, id)] as const));
    return Object.fromEntries(found.filter((entry): entry is readonly [string, string] => entry[1] !== null));
}

export interface SealedEditInput extends SealedContent {
    channelId: string;
    messageId: string;
    /** When the version being replaced was last edited (absent if never): the one the row shows now. */
    editedAt?: string;
}

/**
 * Seal and store a new version of one of this account's sealed messages. The
 * row shows it at once and goes back to what it showed if it is refused;
 * answers when the new version was stored (the row's new `sealedEditedAt`).
 */
export async function editSealedMessage(input: SealedEditInput): Promise<string> {
    const shown = versionKey(input.messageId, input.editedAt);
    let before = opened.get(shown);
    // Not opened on this page (an edit kept offline and sent after a reload): the version it replaces
    // is opened first, so the files, title and card it carries are sealed again - never dropped for everybody.
    if (before === undefined) {
        const found = (await openVersioned(input.channelId, [{ id: input.messageId, ...(input.editedAt ? { editedAt: input.editedAt } : {}) }])).get(input.messageId);
        if (found?.content) before = found.content;
        else if (waitingRows.has(versionKey(input.messageId, found?.editedAt ?? input.editedAt))) throw editWaitingError();
        else throw editUnopenedError();
    }
    if (before === null) throw editUnopenedError();
    // An edit rewrites the words; the files the message carries stay, with their keys, and a forum post keeps its title.
    // Its card too while the first link is the same one; a new link gets a new card.
    const kept = before.link && core.firstLink(input.body) === before.link.url ? before.link : undefined;
    let content = contentOf({ ...input, files: input.files ?? before.files, title: input.title ?? before.title, link: input.link ?? kept, linkImage: input.linkImage ?? (kept && before.linkImage) });
    keep(shown, content);
    try {
        if (!content.link && !content.poll) {
            const card = await linkCardFor(input.channelId, input.body);
            if (card) content = { ...content, ...card };
        }
        const mls = await device();
        await mls.ensureGroup(input.channelId);
        const editedAt = await mls.editSealed(input.channelId, input.messageId, encodeSealedContent(content));
        keep(versionKey(input.messageId, editedAt), content);
        index(input.channelId, input.messageId, editedAt, content);
        correctSegments(mls, input.channelId, input.messageId, editedAt, content);
        return editedAt;
    } catch (caught) {
        keep(shown, before);
        throw caught;
    }
}

/** Put an edited message's new words in its conversation's shared segments; a failure costs only the search. */
function correctSegments(mls: MlsDevice, channelId: string, messageId: string, editedAt: string, content: SealedContent): void {
    const epoch = mls.currentEpoch(channelId);
    const words = searchableWords(content);
    if (epoch === null || !words) return;
    void import("./search-segments-client")
        .then((shared) => shared.writeCorrection(mls, channelId, epoch, { id: messageId, editedAt, body: words }))
        .catch((caught: unknown) => console.warn("polaris: an edit could not be put in the shared search segments:", caught));
}

/** Open the earlier versions of a sealed message its edit history holds; null for one that does not open here. */
export async function openSealedVersions(channelId: string, messageId: string, versions: readonly SealedStored[]): Promise<(SealedContent | null)[]> {
    if (!versions.length) return [];
    const mls = await device();
    const bytes = await mls.openVersions(channelId, messageId, versions);
    return bytes.map((opened) => (opened ? decodeSealedContent(opened) : null));
}

/**
 * Take these accounts' devices out of a sealed conversation's group from this
 * browser's device (Polar, once somebody took it out), so what is said there
 * next is sealed to keys they no longer hold. A conversation this device has
 * no group for is left alone: a device that is in it will do it.
 */
export async function removeSealedAccounts(channelId: string, userIds: readonly string[]): Promise<void> {
    const mls = await device();
    if (!mls.hasGroup(channelId)) return;
    await mls.removeAccounts(channelId, [...userIds]);
}

/** A stored sealed reaction set as the server hands it out (`sealed-reactions.ts`). */
export interface StoredReactions {
    readonly messageId: string;
    readonly userId: string;
    readonly setId: string;
    readonly epoch: string;
    readonly sealed: string;
}

/** Seal this account's whole set of reactions on a message of a sealed conversation. */
export async function sealReactions(channelId: string, messageId: string, emoji: readonly string[]): Promise<{ setId: string; epoch: string; sealed: string }> {
    const mls = await device();
    await mls.ensureGroup(channelId);
    // Bound to the account it is for; a page that does not know who it is reacts nowhere.
    if (!viewer) throw new Error("sealed chat has not been started for an account");
    return mls.sealReactions(channelId, messageId, viewer, emoji);
}

/** The emoji of each of these sets, in order; null for one that does not open here. */
export async function openReactions(channelId: string, rows: readonly StoredReactions[]): Promise<(string[] | null)[]> {
    if (!rows.length) return [];
    const mls = await device();
    return Promise.all(rows.map((row) => mls.openReactions(channelId, row)));
}

/** A stored sealed ballot as the server hands it out (`poll-ballots.ts`). */
export interface StoredBallot {
    readonly ballotId: string;
    readonly epoch: string;
    readonly sealed: string;
    readonly mine: boolean;
    readonly voter?: { readonly id: string; readonly name: string };
}

/**
 * Seal this account's vote on a sealed poll: the answer positions it picks,
 * bound to this account on a public poll and to nobody on an anonymous one.
 */
export async function sealBallot(channelId: string, pollId: string, anonymous: boolean, picks: readonly number[]): Promise<{ ballotId: string; epoch: string; sealed: string }> {
    const mls = await device();
    await mls.ensureGroup(channelId);
    return mls.sealBallot(channelId, pollId, anonymous ? null : viewer, picks);
}

/**
 * What each of these ballots picks, in order; null for one that does not open
 * here. A public ballot is opened as its named voter's (or this account's own),
 * so one the server moved to somebody else's row does not open.
 */
export async function openBallots(channelId: string, pollId: string, anonymous: boolean, rows: readonly StoredBallot[]): Promise<(number[] | null)[]> {
    if (!rows.length) return [];
    const mls = await device();
    const me = viewer;
    return Promise.all(
        rows.map((row) => {
            const voter = anonymous ? null : (row.voter?.id ?? (row.mine ? me : null));
            // A public ballot with nobody to bind it to cannot be checked, so it is not counted.
            if (!anonymous && !voter) return null;
            return mls.openBallot(channelId, pollId, voter, row);
        })
    );
}
