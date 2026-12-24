/**
 * One device's side of chat MLS (docs/chat-e2ee-mls.md), against the delivery
 * service at `/api/e2ee/mls`: register the device and keep its key packages
 * topped up, create or join a conversation's group, add accounts to it, send
 * application messages and read the group's log in order.
 *
 * Crash safety is the store's (`@polaris/core-rs/mls-store`): every operation
 * commits the member's storage changes together with the request it has to
 * send, in one transaction, and only then sends it. A device restarted between
 * the two finds the request in the outbox and sends it again (`open`), so a
 * commit is never made locally and lost on the way to the server.
 *
 * The server only orders: a commit is taken for the epoch the group is at. A
 * device that loses that race drops its pending commit, reads the winner's and
 * tries again. A device too far behind to catch up commit by commit (the log
 * keeps 256 epochs) rejoins from the group's latest GroupInfo by an external
 * commit, after forgetting its own copy of the group. A device that lost its
 * store rejoins with a new key, so its old leaf is still in the group: it
 * removes that leaf itself once it is back (a device that kept its key needs
 * nothing, the external commit replaces its leaf). A device removed from the
 * group forgets it; a later Welcome, or a rejoin the server allows, brings it
 * back.
 *
 * History keys (docs/chat-e2ee-proposal.md 4.2 item 4): the device that moves
 * the group to a new epoch makes that epoch's history key `HK` - the group's
 * MLS exporter at that epoch, so every member of the epoch can check it - sends
 * it to the group as an MLS application message, and seals it to its own
 * account and to each account it just added (`sealHistoryKey`, the public keys
 * from `account-keys`). Every device that reads it seals it to its own account
 * too (the first envelope written wins), so the account's next new device -
 * which MLS cannot give the past - opens the history from those envelopes. The
 * committer also seals it to every other member with an account key
 * (`member-account-keys`), so a member with no device in the group yet - a
 * dormant one - finds it too. Every envelope is signed by the device that
 * sealed it. A key is sealed under only once this device has checked it
 * against its own copy of the group (its own commit, the committer's message
 * in the group, or the exporter); one opened from an envelope it cannot check
 * opens what was sealed under it and nothing more.
 * Before sealing a message a device brings the group's leaves in line with the
 * conversation (`reconcile`): the devices of anybody who left are taken out,
 * and those of anybody in it with no leaf are added, so a message is never
 * sealed to a key of somebody who left, whoever moved who and from where.
 * Application messages carry a one-byte kind in front: 0 content, 1 an `HK`.
 *
 * Nothing here is reachable while `chatE2eeEnabled()` is off: the route answers
 * 404 and no screen constructs a device.
 */

import { MAX_STUCK_ROWS, MAX_TREE_PARTS, TREE_PART_BYTES, type MlsBody } from "./schemas";
import type { ViewOnceChoice } from "@/lib/chat/view-once-choice";
import { LEGACY_EPOCH, SWEEP_EPOCH_FLOOR, type MlsHistoryKeyStore } from "./mls-history-keys";
import * as content from "@polaris/chat-crypto/message-content";

/** The hybrid ML-KEM-768 + X25519 suite (polaris_core::mls). */
export const MLS_SUITE = 0x004f;
/** The protocol version a device declares when it registers. */
export const MLS_E2EE_VERSION = 1;
const KEY_PACKAGE_TARGET = 20;
const KEY_PACKAGE_LOW = 10;
const COMMIT_ATTEMPTS = 3;
const EVENTS_PAGE = 200;
const CONTENT_KIND = 0;
const HISTORY_KEY_KIND = 1;
/** Envelopes per `put-history-keys` request. */
const ENVELOPES_PER_PUT = 100;
/**
 * The MLS exporter label an epoch's history key is derived under (RFC 9420
 * section 8.5), with the conversation as its context: every member of the
 * epoch derives the same key, and checks a key it is handed against it.
 */
const HISTORY_KEY_EXPORT_LABEL = "polaris/chat-e2ee/history-key/v2";
/** How long a conversation whose group could not be rejoined waits before the next try: doubling from the first to the last. */
const REJOIN_BACKOFF_MS = { first: 5_000, last: 10 * 60_000 } as const;
/** Times a send is sealed again when the group moved on between sealing it and storing it. */
const SEND_ATTEMPTS = 3;
/** Member pages a committer reads (100 members each): a conversation's first 10,000 people. */
const MEMBER_PAGES = 100;
/** How often one run asks whether a conversation's migrated history still has members to be sealed to. */
const LEGACY_SHARE_MS = 10 * 60 * 1000;
/** How often a device passes epoch keys on to late members unasked (`shareEpochKeys`). */
const EPOCH_SHARE_MS = 30 * 1000;
/** Epochs one `request-history-keys` names at most. */
const MAX_ASKED_EPOCHS = 20;
/** Pages of server-sealed epochs `shareLegacyKey` passes on per turn. */
const GAP_PAGES = 4;
/** A member missing a server-sealed key, as `legacy-key-gaps` names them. */
type KeyGap = { userId: string; hpkePublicKey: string };
/** Accounts per `roster` request. */
const ROSTER_PAGE = 1_000;
/**
 * Accounts one `reconcile` adds at most: a `claim-key-packages` call's worth.
 * In a large channel the rest are added by the sends after it, or join by their
 * own external commit when they open it (proposal decision 9), so one send
 * never stalls on thousands of adds.
 */
const ADD_BATCH = 100;
/**
 * Leaves one remove commit takes out at most. Every removed leaf blanks its
 * path, and the committer then encrypts to each node left under a blank, so
 * one commit removing thousands could pass the delivery service's 1 MiB commit
 * limit and never land; past this the rest go in the commits after it, all of
 * them before anything is sealed.
 */
const REMOVE_BATCH = 100;

/** Groups a sweep (`sweepRemovals`) works on at once, and the pages of memberships it reads at most (500 each). */
const SWEEP_AT_ONCE = 4;
const SWEEP_PAGES = 20;
/** Sealed message ids whose row this page remembers (`rowOf`). */
const ROWS_REMEMBERED = 50_000;
/**
 * Members from which a device fills its own path. A group built by one
 * device's adds has every parent node blank but that device's path, and a
 * blank node is encrypted to through every leaf under it (RFC 9420, 4.2), so
 * each commit grows by one HPKE ciphertext (~1.2 KB with the hybrid suite)
 * per member and passes the route's 1 MiB at some 880 members. One commit of
 * a joiner's own path fills its ancestors (RFC 9750, 5.1: update leaf keys as
 * early as possible). Below this the blanks cost a few KB and nobody commits
 * for them.
 */
const FILL_MIN_MEMBERS = 32;
/**
 * Longest a device waits before that commit, spread at random (at most 100 ms
 * per member) so the hundred joiners of one add batch do not all race for
 * the same epoch.
 */
const FILL_SPREAD_MS = 2 * 60 * 1000;
/** Least time between two tries of one conversation's fill: a lost race or a commit still too large. */
const FILL_RETRY_MS = 60 * 1000;
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** `${userId}/${device}`, as the delivery service addresses a device. */
const DEVICE_ADDRESS =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9_-]{8,64}$/;

export interface MlsCommitOut {
    commit: Uint8Array;
    welcome?: Uint8Array | null;
    groupInfo?: Uint8Array | null;
    /** The new epoch's tree, when the group is large enough that the Welcome and GroupInfo left it out. */
    ratchetTree?: Uint8Array | null;
}

/**
 * A commit as the outbox keeps it: with the tree the Welcome and GroupInfo
 * left out, which goes up in parts (`put-tree-part`) before the commit itself.
 */
type CommitBody = Extract<MlsBody, { op: "commit" }> & { ratchetTree?: string };

export interface MlsProcessedOut {
    kind: string;
    senderIdentity: Uint8Array;
    plaintext: Uint8Array;
    epoch: bigint;
    active: boolean;
}

/** What this module uses of `MlsMember` (napi and WebAssembly expose the same). */
export interface MlsMemberLike {
    signaturePublicKey(): Uint8Array;
    keyPackage(): Uint8Array;
    createGroup(groupId: Uint8Array): void;
    addMembers(groupId: Uint8Array, keyPackages: Uint8Array[]): MlsCommitOut;
    /** Past the route's 1 MiB a removal throws `MlsCommitTooLarge` (nothing staged); an add drops its optional path first. */
    removeMembers(groupId: Uint8Array, leaves: number[]): MlsCommitOut;
    selfUpdate(groupId: Uint8Array): MlsCommitOut;
    /** Blank nodes on this member's path; above zero, its `selfUpdate` fills them. */
    blankPath(groupId: Uint8Array): number;
    /**
     * Members this device may still add before a commit through the group's
     * never-opened members could pass the route's limit (`add_headroom` in
     * `polaris_core::mls`). Optional: a member without it adds as before.
     */
    addHeadroom?(groupId: Uint8Array): number;
    forgetGroup(groupId: Uint8Array): void;
    members(
        groupId: Uint8Array
    ): { leaf: number; identity: Uint8Array; signatureKey: Uint8Array }[];
    ownLeaf(groupId: Uint8Array): number;
    signContent(payload: Uint8Array): Uint8Array;
    mergePendingCommit(groupId: Uint8Array): void;
    clearPendingCommit(groupId: Uint8Array): void;
    /** `ratchetTree`: that epoch's tree, for a Welcome that left it out (else it throws `MlsMissingTree`). */
    joinByWelcome(welcome: Uint8Array, ratchetTree?: Uint8Array | null): Uint8Array;
    joinByExternalCommit(
        groupInfo: Uint8Array,
        ratchetTree?: Uint8Array | null
    ): { groupId: Uint8Array; commit: Uint8Array };
    groupInfo(groupId: Uint8Array): Uint8Array;
    /** This epoch's GroupInfo, and the tree on its own once the group is large enough to leave it out. */
    groupInfoParts(groupId: Uint8Array): { groupInfo: Uint8Array; ratchetTree?: Uint8Array | null };
    encrypt(groupId: Uint8Array, plaintext: Uint8Array): Uint8Array;
    process(groupId: Uint8Array, message: Uint8Array): MlsProcessedOut;
    epoch(groupId: Uint8Array): bigint;
    /** The MLS exporter (RFC 9420 section 8.5) at the current epoch. Optional so a test double need not have it. */
    exportSecret?(
        groupId: Uint8Array,
        label: string,
        context: Uint8Array,
        length: number
    ): Uint8Array;
    storeChanges(): { key: Uint8Array; value?: Uint8Array | null }[];
}

export interface MlsMemberClass {
    new (identity: Uint8Array, ciphersuite: number, seed: Uint8Array): MlsMemberLike;
    restore(
        identity: Uint8Array,
        ciphersuite: number,
        seed: Uint8Array,
        keys: Uint8Array[],
        values: Uint8Array[],
        signaturePublicKey: Uint8Array
    ): MlsMemberLike;
}

/** `IndexedDbMlsStore`'s surface. */
export interface MlsDeviceStore {
    load(): Promise<{
        keys: Uint8Array[];
        values: Uint8Array[];
        outbox: { id: number; message: Uint8Array }[];
    }>;
    commit(
        changes: readonly { key: Uint8Array; value?: Uint8Array | null }[],
        messages?: readonly Uint8Array[]
    ): Promise<number[]>;
    sent(id: number): Promise<void>;
}

/** Small public values kept beside the store: the signature key, each group's id and log cursor. */
export interface MlsDeviceNotes {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

/** A refusal from the delivery service: `reason` is its `error` field. */
/** The route ops of shared search segments. */
export type SearchSegmentBody = Extract<
    MlsBody,
    {
        op:
            | "claim-index-build"
            | "index-stretch"
            | "put-index-segment"
            | "index-segments"
            | "index-segment";
    }
>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export class MlsRequestError extends Error {
    constructor(
        readonly status: number,
        readonly reason: string,
        /** The refusal in the reader's language, when the server answered one (a chat rule). */
        readonly text?: string
    ) {
        super(`the MLS delivery service refused the request (${status} ${reason})`);
        this.name = "MlsRequestError";
    }
}

export type MlsTransport = (body: MlsBody) => Promise<Record<string, unknown>>;

/** POST each op as JSON to the delivery route; a non-2xx answer throws `MlsRequestError`. */
export function fetchTransport(endpoint = "/api/e2ee/mls"): MlsTransport {
    return async (body) => {
        const response = await fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body)
        });
        const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (!response.ok) throw requestError(response.status, answer);
        return answer;
    };
}

/** What the server says of a conversation's sealing (see `MlsDevice.sealingOf`). */
export interface Sealing {
    sealed: boolean;
    seals: boolean;
    open: boolean;
}

/** The server's `group` answer as a `Sealing`; `inGroup` when this device already knows the conversation's group. */
export function sealingFrom(answer: Record<string, unknown>, inGroup: boolean): Sealing {
    const open = answer.open === true;
    const sealed = open
        ? false
        : Boolean(answer.group) || answer.sealed === true || (inGroup && answer.sealed !== false);
    return { sealed, seals: typeof answer.seals === "boolean" ? answer.seals : !open, open };
}

/**
 * The server's answer on a conversation's sealing, asked without a device: it
 * is the server's to say, so it never waits on the MLS WebAssembly binding to
 * load, and a page where that binding cannot load still sends plain messages
 * into a conversation that is not sealed.
 */
export async function askSealing(
    channelId: string,
    transport: MlsTransport = fetchTransport()
): Promise<Sealing> {
    return sealingFrom(await transport({ op: "group", channelId }), false);
}

/** A refused answer as the error a caller reads its reason and its reader's sentence from. */
export function requestError(status: number, answer: Record<string, unknown>): MlsRequestError {
    return new MlsRequestError(
        status,
        typeof answer.error === "string" ? answer.error : "unknown",
        typeof answer.text === "string" ? answer.text : undefined
    );
}

/** A message another member sent to the group. */
export interface MlsApplication {
    channelId: string;
    /** `${userId}/${device}` of the sending device. */
    sender: string;
    epoch: bigint;
    plaintext: Uint8Array;
}

/** A stored sealed message, opened by `readSealed`. */
export interface MlsSealedMessage {
    id: string;
    authorId: string | null;
    /** `${userId}/${device}` of the device that signed it; null when the server names no account for it. */
    sender: string | null;
    epoch: bigint;
    /** Which version of the message this is: 0 as sent, one more per edit. */
    revision: number;
    /** When the version handed out was stored by an edit; absent for one never edited. */
    editedAt?: string;
    /**
     * The content; null when its signature or sealing does not check out, no
     * key here opens it, or it is older than a version this device has seen.
     */
    opened: Uint8Array | null;
    /**
     * True when the signature checks out but no history key for its epoch has
     * reached this account yet - sealed before this account (or this browser)
     * had a key. Shown as "Waiting for this message" and opened again once a
     * member's device seals the key over (`shareEpochKeys`), never as an empty row.
     */
    waiting?: boolean;
}

/** A sealed message's stored columns, as the server hands them back (bytes in base64url). */
export interface SealedStored {
    /** The message id the content is bound to. */
    clientKey: string;
    device: string;
    epoch: string;
    senderLeaf: number;
    /** Which version of the message: 0 as sent, one more per edit; absent (0) from older servers. */
    revision?: number;
    ciphertext: string;
    signature: string;
    signatureKey: string;
}

export interface SealedWire extends SealedStored {
    id: string;
    authorId: string | null;
    /** The account of the signing device when `authorId` is null (a member the server runs); absent from older servers. */
    signer?: string | null;
    /** When the version handed out was stored by an edit; absent for one never edited. */
    editedAt?: string;
}

/** How many times an edit is sealed again when another device's edit landed first. */
const EDIT_ATTEMPTS = 3;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toText(value: Uint8Array): string {
    let binary = "";
    for (const byte of value) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromText(value: string): Uint8Array {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** The account ids in an answer's list; anything else in it is ignored. */
/** A roster answer, gathered across its pages. */
interface RosterAnswer {
    readonly departed: Set<string>;
    readonly joinable: Set<string>;
    readonly retired: Set<string>;
    /** Somebody who left with no leaf still holds the current epoch's key: the epoch has to move. */
    readonly rekey: boolean;
}

function accountIds(value: unknown): string[] {
    return Array.isArray(value)
        ? value.filter((id): id is string => typeof id === "string" && ACCOUNT_ID.test(id))
        : [];
}

function deviceAddresses(value: unknown): string[] {
    return Array.isArray(value)
        ? value.filter(
              (address): address is string =>
                  typeof address === "string" && DEVICE_ADDRESS.test(address)
          )
        : [];
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
    a.length === b.length && a.every((byte, i) => byte === b[i]);

interface LogEvent {
    seq: string;
    epoch: string;
    kind: string;
    sender: string;
    payload: string;
}

export interface MlsDeviceOptions {
    userId: string;
    device: string;
    MlsMember: MlsMemberClass;
    store: MlsDeviceStore;
    notes: MlsDeviceNotes;
    transport: MlsTransport;
    ciphersuite?: number;
    random?: (length: number) => Uint8Array;
    /**
     * The account key's HPKE pair, once the account key is unlocked: history
     * keys are sealed to the public half and opened with the private one.
     * Without it the device still reads and distributes history keys in the
     * group, and writes no envelope for its own account.
     */
    account?: {
        hpkePublicKey: Uint8Array;
        hpkePrivateKey: CryptoKey;
        previousPrivateKeys?: CryptoKey[];
    };
    /**
     * Where the history keys this device reads or makes are kept across
     * restarts, sealed (`IndexedDbHistoryKeyStore`). Without it they last one
     * run, and a device with its account key locked loses them on restart.
     */
    historyKeys?: MlsHistoryKeyStore;
    /** Changes per commit (`ADD_BATCH`, `REMOVE_BATCH` unless given): tests use small ones. */
    batch?: { add?: number; remove?: number };
    /** When a device fills its path (`FILL_MIN_MEMBERS`, `FILL_SPREAD_MS` unless given): tests use small groups and no wait. */
    fill?: { minMembers?: number; spreadMs?: number };
    /**
     * The key log's word on account keys the server handed out (design 4.6,
     * `vouchedAccounts` in `key-log-client.ts`): which of them it vouches for,
     * or null when it could not be asked. A history key is sealed only to a
     * vouched key; a log that cannot be asked fails the distribution, which is
     * retried, as a failed `account-keys` call is. Without it every handed-out
     * key is taken as is (tests, and members the server runs).
     */
    vouch?: (
        channelId: string,
        served: ReadonlyArray<{
            userId: string;
            hpkePublicKey: Uint8Array;
            signPublicKey?: Uint8Array;
        }>
    ) => Promise<Set<string> | null>;
}

/** A message sealed and signed by this device, as `send-sealed` and `schedule-sealed` carry it. */
type Seal = {
    clientKey: string;
    epoch: string;
    senderLeaf: number;
    ciphertext: string;
    signature: string;
};
/** The roster a send sealed without catching up names, for the server to check (`send-sealed`'s `current`). */
type CurrentRoster = { accounts: string[]; devices: string[]; ciphersuite: 0x004f };

export class MlsDevice {
    readonly address: string;
    private readonly ciphersuite: number;
    /** Messages read while catching up before a send, handed out by the next `sync`. */
    private readonly inbox: MlsApplication[] = [];
    /**
     * Conversations whose last catch-up before a send left nothing for the
     * roster to do: the next send seals at once and the server checks what
     * the catch-up would have found (`send-sealed` with `current`), one round
     * trip instead of two (BUG-0224). A hint only: a refused send catches up.
     */
    private readonly settled = new Set<string>();
    /** Group ids and cursors belong to one member: a device whose store was lost starts with none. */
    private readonly scope: string;
    /** History keys this run holds, by `${channelId}/${epoch}` (the persisted ones load on first use). */
    private readonly historyKeys = new Map<string, Uint8Array>();
    /** When this run last passed each conversation's migrated history on, by channel. */
    private readonly legacyShared = new Map<string, number>();
    /** When this run next tries to fill its path in each conversation, by channel. */
    private readonly fillDue = new Map<string, number>();
    /** History keys whose envelope for this account was checked this run, by `${channelId}/${epoch}` (BUG-0232). */
    private readonly ownChecked = new Set<string>();
    /**
     * History keys checked against this device's own MLS state this run, by
     * `${channelId}/${epoch}`: made by its own commit, sent by the epoch's
     * committer inside the group, or equal to the epoch's exporter-derived
     * key. Only these, or a key equal to the exporter's, seal anything new.
     */
    private readonly verifiedKeys = new Set<string>();
    /**
     * History keys opened from an envelope this device could not check (an
     * unsigned one, or one whose signer holds no leaf here), by
     * `${channelId}/${epoch}`: they open what was sealed under them, and are
     * never sealed under, kept, or passed on.
     */
    private readonly readOnlyKeys = new Map<string, Uint8Array>();
    /** Who committed each epoch this run saw a commit for, by `${channelId}/${epoch}` (the latest one is also noted). */
    private readonly committers = new Map<string, string>();
    /**
     * How a read that is not holding the device's cross-tab lock catches the
     * group up for a key (`useLockedCatchUp`): through the lock, on whichever
     * copy of the device holds it. Unset, it catches up directly.
     */
    private lockedCatchUp:
        ((channelId: string, epoch: bigint) => Promise<Uint8Array | null>) | null = null;

    private constructor(
        private readonly options: MlsDeviceOptions,
        private member: MlsMemberLike
    ) {
        this.address = `${options.userId}/${options.device}`;
        this.ciphersuite = options.ciphersuite ?? MLS_SUITE;
        this.scope = `${options.device}/${toText(member.signaturePublicKey()).slice(0, 16)}`;
    }

    /**
     * Restore this device from its store (a fresh member on first use), then
     * send whatever an earlier run committed and never got to send.
     */
    static async open(options: MlsDeviceOptions): Promise<MlsDevice> {
        const random =
            options.random ?? ((length) => crypto.getRandomValues(new Uint8Array(length)));
        const suite = options.ciphersuite ?? MLS_SUITE;
        const identity = encoder.encode(`${options.userId}/${options.device}`);
        const snapshot = await options.store.load();
        const signatureKey = options.notes.getItem(noteKey(options.device, "signature-key"));
        let member: MlsMemberLike;
        if (snapshot.keys.length && signatureKey)
            member = options.MlsMember.restore(
                identity,
                suite,
                random(32),
                snapshot.keys,
                snapshot.values,
                fromText(signatureKey)
            );
        else {
            member = new options.MlsMember(identity, suite, random(32));
            // Noted first: a store that carries notes in its commit (the server's) writes both at once.
            options.notes.setItem(
                noteKey(options.device, "signature-key"),
                toText(member.signaturePublicKey())
            );
            await options.store.commit(member.storeChanges());
        }
        const device = new MlsDevice(options, member);
        for (const entry of snapshot.outbox) {
            await device.resend(JSON.parse(decoder.decode(entry.message)) as MlsBody);
            await options.store.sent(entry.id);
        }
        return device;
    }

    /** Whether this device holds the account key's HPKE pair, and so opens what is sealed to the account. */
    get holdsAccountKey(): boolean {
        return this.options.account !== undefined;
    }

    /**
     * Take the account key's HPKE pair that reached this browser after the
     * device opened (BUG-0232): a sign-in, a QR hand-over or a recovery code
     * on a page that already had sealed chat open. From then on the device
     * opens the account's envelopes and seals its own. One already held is kept.
     */
    adoptAccount(account: NonNullable<MlsDeviceOptions["account"]>): void {
        if (this.options.account) return;
        this.options.account = account;
        this.ownChecked.clear();
    }

    /** Register (or refresh) the device and top its one-use key packages up when they run low. */
    async register(): Promise<void> {
        const answer = await this.send({
            op: "register-device",
            device: this.options.device,
            signatureKey: toText(this.member.signaturePublicKey()),
            e2eeVersion: MLS_E2EE_VERSION,
            ciphersuite: this.ciphersuite as 0x004f,
            holdsAccountKey: this.holdsAccountKey
        });
        const held = typeof answer.heldKeyPackages === "number" ? answer.heldKeyPackages : 0;
        if (held >= KEY_PACKAGE_LOW) return;
        const keyPackages = Array.from({ length: KEY_PACKAGE_TARGET - held }, () =>
            toText(this.member.keyPackage())
        );
        await this.commitAndSend({
            op: "publish-key-packages",
            device: this.options.device,
            ciphersuite: this.ciphersuite as 0x004f,
            keyPackages,
            lastResort: false
        });
    }

    /**
     * Whether the conversation is sealed already: this device is in its group,
     * or the server has one or the migration sealed it. What a page asks while
     * sealed chat is held, where only a sealed conversation takes sealed sends.
     */
    async sealedAlready(channelId: string): Promise<boolean> {
        return (await this.sealingOf(channelId)).sealed;
    }

    /**
     * What the server says of the conversation's sealing (`encryption-policy.ts`):
     * `sealed`, whether it is sealed already (a public channel that sealed before
     * is not: it seals nothing new); `seals`, whether a new send is sealed while
     * sealed chat is on (not in a public channel, nor in one too large to seal);
     * `open`, whether it is a public channel, labeled as not end-to-end encrypted.
     */
    async sealingOf(channelId: string): Promise<Sealing> {
        return sealingFrom(
            await this.send({ op: "group", channelId }),
            this.groupOf(channelId) !== null
        );
    }

    /** Whether this device is in the conversation's group (as far as it has read). */
    hasGroup(channelId: string): boolean {
        return this.groupOf(channelId) !== null;
    }

    /**
     * The conversation's group id: the group this device is in, the one a
     * Welcome waiting in the log puts it in, a new one when nobody has created
     * it yet, or else the existing group joined by an external commit (a new
     * device of a member, or one that lost its store).
     */
    async ensureGroup(channelId: string): Promise<Uint8Array> {
        const known = this.groupOf(channelId);
        if (known) return known;
        const answer = await this.send({ op: "group", channelId });
        if (answer.group) {
            // `pull`, not `sync`: messages read after the Welcome wait for the caller's next `sync`.
            await this.pull(channelId);
            return this.groupOf(channelId) ?? (await this.rejoin(channelId));
        }
        const groupId = (
            this.options.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)))
        )(16);
        this.member.createGroup(groupId);
        const body: MlsBody = {
            op: "create-group",
            channelId,
            groupId: toText(groupId),
            ciphersuite: this.ciphersuite as 0x004f,
            groupInfo: toText(this.member.groupInfo(groupId))
        };
        // Recorded before sending, so a restart that resends the create knows the group is this one.
        this.setGroup(channelId, groupId);
        try {
            await this.commitAndSend(body);
        } catch (caught) {
            if (!(caught instanceof MlsRequestError) || caught.reason !== "groupExists")
                throw caught;
            // Another device created it first: join that one.
            this.setGroup(channelId, null);
            return this.rejoin(channelId);
        }
        await this.distributeHistoryKey(channelId, []);
        return groupId;
    }

    /**
     * Join the conversation's existing group on opening it, the way a linked
     * device does on WhatsApp, Signal or Wire (BUG-0232, owner's decision
     * 2026-12-01): a Welcome waiting in the log, else an external commit. A
     * new device of an account already in the group is never added by the
     * others (`reconcileLeaves` adds accounts), so without this it received
     * nothing until it sent there itself. From the join on it receives what
     * is sent; what came before still opens only with the account key.
     *
     * Only for an account already in the group: one that is not is added by
     * the member who sends next (`reconcileLeaves`), and joining on its own
     * then would race the device creating the group and adding it - the
     * creator's add loses the epoch and its first message waits on the
     * joiner's history key (seen in the two-browser test). So the join is
     * built locally and sent only when the tree it joins holds another leaf
     * of this account.
     *
     * Once: a device already in the group, or a conversation with no group
     * (nothing sealed yet - opening never creates one), makes no commit. Tabs
     * of one browser take turns on the device and the next one reopens the
     * store the first wrote, so it finds the group; two devices at once race
     * on the epoch and `rejoin` retries the loser from the newer GroupInfo.
     * Answers whether this call joined.
     */
    async joinOnOpen(channelId: string): Promise<boolean> {
        if (this.groupOf(channelId)) return false;
        const answer = await this.send({ op: "group", channelId });
        if (!(answer.group as { groupInfo?: string | null } | null)?.groupInfo) return false;
        await this.pull(channelId);
        if (this.groupOf(channelId)) return false;
        const own = `${this.options.userId}/`;
        const accountIn = (groupId: Uint8Array) =>
            this.member.members(groupId).filter((m) => decoder.decode(m.identity).startsWith(own))
                .length > 1;
        return (await this.externalJoin(channelId, accountIn)) !== null;
    }

    /**
     * Add every device of these accounts to the conversation's group. Accounts
     * with no device registered are left out; the answer lists who was added.
     */
    async addAccounts(channelId: string, userIds: string[]): Promise<string[]> {
        const groupId = this.requireGroup(channelId);
        let wanted = userIds;
        for (let attempt = 0; attempt < COMMIT_ATTEMPTS; attempt++) {
            // After losing the epoch, the accounts the winning commit already added are not added twice.
            if (attempt) {
                const present = new Set(this.rosterAccounts(groupId));
                wanted = wanted.filter((id) => !present.has(id));
                if (!wanted.length) return [];
            }
            const claimed = await this.send({
                op: "claim-key-packages",
                channelId,
                userIds: wanted,
                ciphersuite: this.ciphersuite as 0x004f
            });
            const packages = claimed.keyPackages as { address: string; keyPackage: string }[];
            if (!packages.length) return [];
            const epoch = this.member.epoch(groupId);
            const out = this.member.addMembers(
                groupId,
                packages.map((p) => fromText(p.keyPackage))
            );
            if (!out.welcome || !out.groupInfo)
                throw new Error("an MLS add commit came back without its Welcome or GroupInfo");
            const welcome = toText(out.welcome);
            const body: CommitBody = {
                op: "commit",
                channelId,
                device: this.options.device,
                epoch: epoch.toString(),
                commit: toText(out.commit),
                groupInfo: toText(out.groupInfo),
                welcomes: packages.map((p) => ({ recipient: p.address, welcome })),
                ...(out.ratchetTree ? { ratchetTree: toText(out.ratchetTree) } : {})
            };
            if (await this.settleCommit(body, groupId)) {
                await this.distributeHistoryKey(channelId, [
                    ...new Set(packages.map((p) => p.address.slice(0, p.address.indexOf("/"))))
                ]);
                return packages.map((p) => p.address);
            }
            // The epoch moved under us: catch up and claim fresh packages (the claimed ones are spent).
            await this.sync(channelId);
        }
        throw new MlsRequestError(409, "staleEpoch");
    }

    /**
     * Bring the group's leaves in line with who is in the conversation, as
     * the server answers it (`roster`): every device of the accounts that
     * left is removed, then the devices of the people in it who hold no leaf
     * are added (a Welcome, and the new epoch's history key sealed to them),
     * so they read what is said next without having opened the conversation.
     * In the same commit go the leaves of retired devices - a browser its
     * account signed out of, or one unseen past the instance's limit (decision
     * 7) - of anybody, this account's other devices included: a lost browser
     * stops receiving what is said from the next send on. A retired device that
     * comes back rejoins by its own external commit.
     * A removal that fails fails the caller - `sendSealed` does not seal past
     * it; an add that fails is logged and tried again next time, and the
     * newcomer can still join by its own external commit.
     */
    async reconcile(channelId: string): Promise<void> {
        // The migrated history is passed on beside the roster, not ahead of it: neither waits on the other.
        await Promise.all([
            this.shareLegacyKey(channelId),
            this.shareEpochKeys(channelId),
            this.reconcileLeaves(channelId)
        ]);
    }

    /**
     * What the server says of the group's roster as this copy holds it: the
     * accounts that left, the ones that may join, and the retired devices,
     * every page asked at once. Null when the group has nobody to ask about.
     */
    private async askRoster(channelId: string, groupId: Uint8Array): Promise<RosterAnswer | null> {
        const roster = this.rosterAccounts(groupId);
        if (!roster.length) return null;
        const leaves = this.leafAddresses(groupId).filter((address) => address !== this.address);
        const pages: string[][] = [];
        for (let start = 0; start < roster.length; start += ROSTER_PAGE)
            pages.push(roster.slice(start, start + ROSTER_PAGE));
        const answers = await Promise.all(
            pages.map(async (accounts) => {
                const page = new Set(accounts);
                const devices = leaves
                    .filter((address) => page.has(address.slice(0, address.indexOf("/"))))
                    .slice(0, ROSTER_PAGE);
                return {
                    page,
                    answer: await this.send({
                        op: "roster",
                        channelId,
                        accounts,
                        devices,
                        ciphersuite: this.ciphersuite as 0x004f
                    })
                };
            })
        );
        const departed = new Set<string>();
        const joinable = new Set<string>();
        const retired = new Set<string>();
        let rekey = false;
        for (const { page, answer } of answers) {
            if (answer.rekey === true) rekey = true;
            for (const id of accountIds(answer.departed)) departed.add(id);
            for (const id of accountIds(answer.joinable)) joinable.add(id);
            for (const address of deviceAddresses(answer.retired))
                if (page.has(address.slice(0, address.indexOf("/")))) retired.add(address);
        }
        return { departed, joinable, retired, rekey };
    }

    /**
     * `reconcile` without the migrated history: the leaves brought in line
     * with the roster. `asked` is a roster answer for this very copy of the
     * group (same group, same epoch, so the same leaves), asked while it
     * caught up; without it the roster is asked now. Answers whether it left
     * nobody for a later send to add (`settled`).
     */
    private async reconcileLeaves(
        channelId: string,
        asked?: Promise<RosterAnswer | null>
    ): Promise<boolean> {
        const found = await (asked ?? this.askRoster(channelId, this.requireGroup(channelId)));
        if (!found) return false;
        const { departed, joinable, retired } = found;
        departed.delete(this.options.userId);
        retired.delete(this.address);
        let removed: string[] = [];
        if (departed.size || retired.size) {
            const prefixes = [...departed].map((id) => `${id}/`);
            removed = await this.removeLeaves(
                channelId,
                (identity) =>
                    identity !== this.address &&
                    (retired.has(identity) ||
                        prefixes.some((prefix) => identity.startsWith(prefix)))
            );
        }
        // Somebody who left holds the current epoch's key but no leaf, so no removal moved the epoch: an update
        // commit does, and its key is sealed to the people in the conversation now. Not sealed past it either way.
        if (found.rekey && !removed.length) await this.moveOn(channelId);
        const present = new Set(this.rosterAccounts(this.requireGroup(channelId)));
        // A newcomer past the tree's headroom is left to join by its own external
        // commit when it opens the conversation, which fills its path: added
        // here, its closed device would be one more leaf every later commit
        // encrypts to, and past the headroom no commit fits (docs row 12).
        const headroom =
            this.member.addHeadroom?.(this.requireGroup(channelId)) ?? Number.POSITIVE_INFINITY;
        const newcomers = [...joinable].filter((id) => !present.has(id) && !departed.has(id));
        const adding = newcomers.slice(0, Math.min(this.options.batch?.add ?? ADD_BATCH, headroom));
        // Whether nobody is left for a later send to add: what lets that send skip the catch-up.
        const everyone = adding.length === newcomers.length;
        if (!adding.length) return everyone;
        return this.addAccounts(channelId, adding).then(
            () => everyone,
            (caught: unknown) => {
                console.warn(
                    "polaris: people new to a sealed conversation could not be added to its group:",
                    caught
                );
                return false;
            }
        );
    }

    /** The device addresses holding a leaf in this copy of the group, this device's own among them. */
    private leafAddresses(groupId: Uint8Array): string[] {
        return [
            ...new Set(this.member.members(groupId).map((m) => decoder.decode(m.identity)))
        ].filter((address) => DEVICE_ADDRESS.test(address));
    }

    /**
     * This device is leaving for good (its account signs out of the browser):
     * the server forgets it and its key packages, and every group drops its
     * leaf at the next member's send.
     */
    async retire(): Promise<void> {
        await this.send({ op: "retire-device", device: this.options.device });
    }

    /**
     * Bring every group this device is in in line with who may be in it, now
     * rather than at somebody's next send: the leaves of retired devices (one
     * removed, signed out or revoked, a ghost included) and of accounts that
     * left are removed, and each removal commit moves the group to a new epoch,
     * so what is said next is sealed to keys they no longer hold. `only` limits it
     * to those conversations (an admin's removal of one member), `limit` to that many. Groups are
     * walked a few at a time and one that fails does not stop the rest. Returns
     * the conversations whose epoch moved and the ones that failed.
     */
    async sweepRemovals(
        only?: readonly string[],
        limit = Number.POSITIVE_INFINITY
    ): Promise<{ rotated: string[]; failed: string[] }> {
        const channelIds = (only ? [...new Set(only)] : await this.memberGroupIds()).slice(
            0,
            limit
        );
        const rotated: string[] = [];
        const failed: string[] = [];
        for (let start = 0; start < channelIds.length; start += SWEEP_AT_ONCE) {
            await Promise.all(
                channelIds.slice(start, start + SWEEP_AT_ONCE).map(async (channelId) => {
                    if (!this.hasGroup(channelId)) return;
                    try {
                        // Caught up first: a removal commit over a stale epoch would only be refused.
                        await this.pull(channelId);
                        const before = this.member.epoch(this.requireGroup(channelId));
                        await this.reconcileLeaves(channelId);
                        if (this.member.epoch(this.requireGroup(channelId)) !== before)
                            rotated.push(channelId);
                    } catch (caught) {
                        console.warn(
                            "polaris: a sealed conversation's group could not be brought in line with its members:",
                            caught
                        );
                        failed.push(channelId);
                    }
                })
            );
        }
        return { rotated, failed };
    }

    /** The sealed conversations the account is in, from the server, a page at a time (bounded at `SWEEP_PAGES`). */
    private async memberGroupIds(): Promise<string[]> {
        const found: string[] = [];
        let after: string | undefined;
        for (let page = 0; page < SWEEP_PAGES; page++) {
            const answer = await this.send({ op: "my-groups", ...(after ? { after } : {}) });
            found.push(...accountIds(answer.channelIds));
            if (typeof answer.next !== "string") break;
            after = answer.next;
        }
        return [...new Set(found)];
    }

    /** The accounts holding a leaf in this copy of the group, this device's own among them. */
    private rosterAccounts(groupId: Uint8Array): string[] {
        const accounts = this.member.members(groupId).map((m) => {
            const identity = decoder.decode(m.identity);
            return identity.slice(0, identity.indexOf("/"));
        });
        return [...new Set(accounts)].filter((id) => ACCOUNT_ID.test(id));
    }

    /**
     * Remove every device of these accounts from the conversation's group (an
     * account that left it). Returns the addresses removed; none when they
     * hold no leaf.
     */
    async removeAccounts(channelId: string, userIds: string[]): Promise<string[]> {
        const prefixes = userIds.map((id) => `${id}/`);
        return this.removeLeaves(
            channelId,
            (identity) =>
                prefixes.some((prefix) => identity.startsWith(prefix)) && identity !== this.address
        );
    }

    /**
     * Commit the removal of the leaves whose identity `pick` selects, at most
     * `REMOVE_BATCH` per commit, until none is left. Returns them all.
     * Leaves that keep coming back (rejoining as fast as they go) fail the
     * caller once the commits it should have taken are spent, rather than
     * stopping with one of them still in the group. A batch too large for the
     * route is split (`removeBatch`), so the budget is one commit per leaf at
     * worst: every commit takes at least one out.
     */
    private async removeLeaves(
        channelId: string,
        pick: (identity: string) => boolean
    ): Promise<string[]> {
        const own = this.member.ownLeaf(this.requireGroup(channelId));
        const picked = this.member
            .members(this.requireGroup(channelId))
            .filter((m) => m.leaf !== own && pick(decoder.decode(m.identity))).length;
        const commits = picked + COMMIT_ATTEMPTS;
        const removed = new Set<string>();
        for (let round = 0; round < commits; round++) {
            const batch = await this.removeBatch(channelId, pick);
            if (!batch.length) return [...removed];
            for (const identity of batch) removed.add(identity);
        }
        throw new MlsRequestError(409, "staleEpoch");
    }

    /**
     * Commit the removal of up to one batch of the leaves `pick` selects,
     * catching up and choosing again when another commit wins the epoch. A
     * commit past the route's limit (`MlsCommitTooLarge`, a sparse tree) is
     * built again with half the leaves; one leaf still too large fails the
     * send as not delivered yet (`commitTooLarge`, 503: the outbox tries it
     * again), since the members filling their paths (`fillPath`) shrink it.
     */
    private async removeBatch(
        channelId: string,
        pick: (identity: string) => boolean
    ): Promise<string[]> {
        for (let attempt = 0; attempt < COMMIT_ATTEMPTS; attempt++) {
            const groupId = this.requireGroup(channelId);
            const own = this.member.ownLeaf(groupId);
            let leaves = this.member
                .members(groupId)
                .flatMap((m) => {
                    const identity = decoder.decode(m.identity);
                    return m.leaf !== own && pick(identity) ? [{ leaf: m.leaf, identity }] : [];
                })
                .slice(0, this.options.batch?.remove ?? REMOVE_BATCH);
            if (!leaves.length) return [];
            const epoch = this.member.epoch(groupId);
            let out: MlsCommitOut;
            for (;;) {
                try {
                    out = this.member.removeMembers(
                        groupId,
                        leaves.map((l) => l.leaf)
                    );
                    break;
                } catch (caught) {
                    if ((caught as { code?: unknown } | null)?.code !== "MlsCommitTooLarge")
                        throw caught;
                    if (leaves.length === 1) throw new MlsRequestError(503, "commitTooLarge");
                    leaves = leaves.slice(0, Math.ceil(leaves.length / 2));
                }
            }
            if (!out.groupInfo)
                throw new Error("an MLS remove commit came back without its GroupInfo");
            const body: CommitBody = {
                op: "commit",
                channelId,
                device: this.options.device,
                epoch: epoch.toString(),
                commit: toText(out.commit),
                groupInfo: toText(out.groupInfo),
                welcomes: [],
                ...(out.ratchetTree ? { ratchetTree: toText(out.ratchetTree) } : {})
            };
            if (await this.settleCommit(body, groupId)) {
                await this.distributeHistoryKey(channelId, []);
                return [...new Set(leaves.map((l) => l.identity))];
            }
            await this.sync(channelId);
        }
        throw new MlsRequestError(409, "staleEpoch");
    }

    /**
     * Encrypt and send one application message to the whole group, after
     * catching up: a message sealed in an epoch the group has left cannot be
     * read by the members that joined since.
     */
    async sendApplication(channelId: string, plaintext: Uint8Array): Promise<void> {
        this.requireGroup(channelId);
        await this.pull(channelId);
        const groupId = this.requireGroup(channelId);
        const epoch = this.member.epoch(groupId);
        const payload = this.member.encrypt(groupId, framed(CONTENT_KIND, plaintext));
        await this.commitAndSend({
            op: "application",
            channelId,
            device: this.options.device,
            epoch: epoch.toString(),
            payload: toText(payload)
        });
    }

    /**
     * Seal a chat message's content under the group's current history key and
     * sign it with this device's key, then store it (`send-sealed`). The
     * message id is `clientKey`, made fresh for each message and reused only
     * to retry the same one. Returns the stored message's id.
     */
    async sendSealed(
        channelId: string,
        /** The content, or its promise: awaited only once the group is caught up (or known current), so what it waits on runs beside that. */
        plaintext: Uint8Array | PromiseLike<Uint8Array>,
        options: {
            clientKey?: string;
            parentId?: string | null;
            replyToId?: string | null;
            uploads?: readonly string[];
            /** Which of `uploads` are to be seen once, by position, with their timers (their keys stay in the seal). */
            viewOnce?: readonly ViewOnceChoice[];
            /** A sealed poll: how many answers it has (their words are in the seal) and its rules. */
            poll?: {
                options: number;
                multiple: boolean;
                hideResults: boolean;
                anonymous: boolean;
                hours: number;
            };
            /** A new forum post: its tags (its title is in the seal). */
            forum?: { tagIds: readonly string[] };
        } = {}
    ): Promise<string> {
        const clientKey = options.clientKey ?? crypto.randomUUID();
        const store = (seal: Seal, current?: CurrentRoster) =>
            this.send({
                op: "send-sealed",
                channelId,
                device: this.options.device,
                clientKey: seal.clientKey,
                parentId: options.parentId ?? null,
                replyToId: options.replyToId ?? null,
                ...(options.uploads?.length ? { uploads: [...options.uploads] } : {}),
                ...(options.viewOnce?.length
                    ? { viewOnce: options.viewOnce.map((one) => ({ ...one })) }
                    : {}),
                ...(options.poll ? { poll: options.poll } : {}),
                ...(options.forum ? { forum: { tagIds: [...options.forum.tagIds] } } : {}),
                epoch: seal.epoch,
                senderLeaf: seal.senderLeaf,
                ciphertext: seal.ciphertext,
                signature: seal.signature,
                ...(current ? { current } : {})
            });
        // In a conversation whose last catch-up found nothing to do, sealed at
        // once: the catch-up's round trip was most of what a sealed message
        // took longer than a plain one to arrive (BUG-0224). The server stores
        // it only over the group as it stands with nothing for the roster to
        // do; anything else is refused and it is sealed again the long way.
        const current = this.settled.has(channelId) ? this.currentRoster(channelId) : null;
        if (current) {
            try {
                return String(
                    (await store(await this.sealHeld(channelId, plaintext, clientKey), current)).id
                );
            } catch (caught) {
                if (!(
                    caught instanceof MlsRequestError &&
                    (caught.reason === "staleEpoch" || caught.reason === "rosterChanged")
                ))
                    throw caught;
                this.settled.delete(channelId);
            }
        }
        // The server takes a seal only under the group's current epoch: one that moved on between the catch-up and
        // the store is sealed again over the newer group, never stored under the key of an epoch the group has left.
        for (let attempt = 1; ; attempt++) {
            try {
                return String(
                    (await store(await this.sealCurrent(channelId, plaintext, clientKey))).id
                );
            } catch (caught) {
                if (attempt >= SEND_ATTEMPTS || !movedOn(caught)) throw caught;
            }
        }
    }

    /** This copy's roster as `send-sealed` checks it; null when it is past one `roster` page (asked the long way then). */
    private currentRoster(channelId: string): CurrentRoster | null {
        const groupId = this.groupOf(channelId);
        if (!groupId) return null;
        const accounts = this.rosterAccounts(groupId);
        const devices = this.leafAddresses(groupId).filter((address) => address !== this.address);
        if (!accounts.length || accounts.length > ROSTER_PAGE || devices.length > ROSTER_PAGE)
            return null;
        return { accounts, devices, ciphersuite: this.ciphersuite as 0x004f };
    }

    /**
     * Seal a chat message the way `sendSealed` does and store it to be sent at
     * `sendAt` (`schedule-sealed`). Answers the waiting row's id.
     */
    async scheduleSealed(
        channelId: string,
        plaintext: Uint8Array | PromiseLike<Uint8Array>,
        options: {
            clientKey?: string;
            parentId?: string | null;
            replyToId?: string | null;
            uploads?: readonly string[];
            sendAt: string;
        }
    ): Promise<string> {
        const clientKey = options.clientKey ?? crypto.randomUUID();
        const schedule = async () => {
            const seal = await this.sealCurrent(channelId, plaintext, clientKey);
            return this.send({
                op: "schedule-sealed",
                channelId,
                device: this.options.device,
                clientKey: seal.clientKey,
                parentId: options.parentId ?? null,
                replyToId: options.replyToId ?? null,
                ...(options.uploads?.length ? { uploads: [...options.uploads] } : {}),
                sendAt: options.sendAt,
                epoch: seal.epoch,
                senderLeaf: seal.senderLeaf,
                ciphertext: seal.ciphertext,
                signature: seal.signature
            });
        };
        for (let attempt = 1; ; attempt++) {
            try {
                return String((await schedule()).id);
            } catch (caught) {
                if (attempt >= SEND_ATTEMPTS || !movedOn(caught)) throw caught;
            }
        }
    }

    /**
     * Seal one of this account's scheduled messages again at the
     * conversation's current epoch (`reseal-scheduled`), bound to the same
     * message id; `stored` is what the server holds now. Answers false when it
     * does not open on this device, which leaves it waiting as it was.
     */
    async resealScheduled(
        channelId: string,
        scheduledId: string,
        stored: SealedStored
    ): Promise<boolean> {
        const plaintext = await this.openStored(channelId, stored);
        if (!plaintext) return false;
        const seal = await this.sealCurrent(channelId, plaintext, stored.clientKey);
        if (seal.epoch === stored.epoch) return true;
        await this.send({
            op: "reseal-scheduled",
            channelId,
            device: this.options.device,
            scheduledId,
            epoch: seal.epoch,
            senderLeaf: seal.senderLeaf,
            ciphertext: seal.ciphertext,
            signature: seal.signature
        });
        return true;
    }

    /** Open one of this account's sealed scheduled messages (null when it does not open here). */
    async openScheduled(channelId: string, stored: SealedStored): Promise<Uint8Array | null> {
        return this.openStored(channelId, stored);
    }

    /**
     * The group brought up to date, then `plaintext` sealed under its current
     * epoch's history key and signed by this device, bound to `clientKey`.
     */
    private async sealCurrent(
        channelId: string,
        plaintext: Uint8Array | PromiseLike<Uint8Array>,
        clientKey: string
    ): Promise<Seal> {
        const before = this.requireGroup(channelId);
        const epochBefore = this.member.epoch(before);
        // The roster is asked while the log is read, not after it: one round
        // trip instead of two. Its answer counts only when the catch-up left
        // the group as it was asked about (same group, same epoch); otherwise
        // it is asked again over the new copy.
        const ahead = this.askRoster(channelId, before);
        ahead.catch(() => undefined);
        await this.pull(channelId);
        const caughtUp = this.requireGroup(channelId);
        const unmoved =
            toText(caughtUp) === toText(before) && this.member.epoch(caughtUp) === epochBefore;
        if (await this.reconcileLeaves(channelId, unmoved ? ahead : undefined))
            this.settled.add(channelId);
        else this.settled.delete(channelId);
        return this.sealHeld(channelId, plaintext, clientKey);
    }

    /** `plaintext` sealed over the group as this copy holds it, with no catch-up first. */
    private async sealHeld(
        channelId: string,
        plaintext: Uint8Array | PromiseLike<Uint8Array>,
        clientKey: string
    ): Promise<Seal> {
        // Passed on beside the message, never ahead of it: best effort, and it touches no group state.
        void this.shareLegacyKey(channelId);
        void this.shareEpochKeys(channelId);
        // Never sent in the clear instead: without a key the caller shows the send as failed.
        const { groupId, epoch, key } = await this.writingKey(channelId);
        const binding = {
            conversationId: channelId,
            epoch,
            messageId: clientKey,
            senderLeaf: this.member.ownLeaf(groupId)
        };
        const ciphertext = await content.sealMessage(key, binding, await plaintext);
        const signature = this.member.signContent(
            await content.messageSignaturePayload(binding, ciphertext)
        );
        return {
            clientKey,
            epoch: epoch.toString(),
            senderLeaf: binding.senderLeaf,
            ciphertext: toText(ciphertext),
            signature: toText(signature)
        };
    }

    /**
     * Seal a poll ballot (`content.encodeBallot` picks) under the group's
     * current history key, the group brought up to date first as for a send,
     * so somebody who left cannot open it. `voter` is this account on a public
     * poll and null on an anonymous one. Answers what the server stores.
     */
    async sealBallot(
        channelId: string,
        pollId: string,
        voter: string | null,
        picks: readonly number[]
    ): Promise<{ ballotId: string; epoch: string; sealed: string }> {
        this.requireGroup(channelId);
        await this.pull(channelId);
        await this.reconcile(channelId);
        // Never voted in the clear instead: without a key the caller shows the vote as not counted.
        const { epoch, key } = await this.writingKey(channelId);
        const ballotId = crypto.randomUUID();
        const binding = { conversationId: channelId, epoch, pollId, ballotId, voter };
        const sealed = await content.sealBallot(key, binding, content.encodeBallot(picks));
        return { ballotId, epoch: epoch.toString(), sealed: toText(sealed) };
    }

    /**
     * Seal this account's whole set of reactions on a message under the
     * group's current history key, the group brought up to date first as for
     * a send. Answers what the server stores.
     */
    async sealReactions(
        channelId: string,
        messageId: string,
        reactor: string,
        emoji: readonly string[]
    ): Promise<{ setId: string; epoch: string; sealed: string }> {
        this.requireGroup(channelId);
        await this.pull(channelId);
        await this.reconcile(channelId);
        // Never reacted in the clear instead: without a key the caller shows the reaction as not taken.
        const { epoch, key } = await this.writingKey(channelId);
        const setId = crypto.randomUUID();
        const binding = { conversationId: channelId, epoch, messageId, setId, reactor };
        const sealed = await content.sealReactions(key, binding, content.encodeReactions(emoji));
        return { setId, epoch: epoch.toString(), sealed: toText(sealed) };
    }

    /** The emoji of a stored set, or null for one that does not open here (bound to its row's person and message). */
    async openReactions(
        channelId: string,
        row: { messageId: string; userId: string; setId: string; epoch: string; sealed: string }
    ): Promise<string[] | null> {
        const epoch = BigInt(row.epoch);
        const key = await this.historyKey(channelId, epoch).catch(() => null);
        if (!key) return null;
        const binding = {
            conversationId: channelId,
            epoch,
            messageId: row.messageId,
            setId: row.setId,
            reactor: row.userId
        };
        const opened = await content
            .openReactions(key, binding, fromText(row.sealed))
            .catch(() => null);
        return opened ? content.decodeReactions(opened) : null;
    }

    /** The picks of a stored ballot, or null for one that does not open here. */
    async openBallot(
        channelId: string,
        pollId: string,
        voter: string | null,
        row: { ballotId: string; epoch: string; sealed: string }
    ): Promise<number[] | null> {
        const epoch = BigInt(row.epoch);
        const key = await this.historyKey(channelId, epoch).catch(() => null);
        if (!key) return null;
        const binding = { conversationId: channelId, epoch, pollId, ballotId: row.ballotId, voter };
        const opened = await content
            .openBallot(key, binding, fromText(row.sealed))
            .catch(() => null);
        return opened ? content.decodeBallot(opened) : null;
    }

    /**
     * Read and open these sealed messages: each one's signature is checked
     * under the key the server held for its device, then its content opened
     * with the epoch's history key. A message that fails either comes back
     * without content (`opened: null`), never with what it claimed.
     */
    async readSealed(
        channelId: string,
        messageIds: string[],
        handed: readonly SealedWire[] = []
    ): Promise<MlsSealedMessage[]> {
        // Rows that came with the page of messages are checked exactly as fetched ones: only the rest are asked for.
        const have = new Map(handed.map((row) => [row.id, row]));
        const ask = messageIds.filter((id) => !have.has(id));
        const asked = ask.length
            ? ((await this.send({ op: "read-sealed", channelId, messageIds: ask }))
                  .messages as SealedWire[])
            : [];
        const rows = [...messageIds.flatMap((id) => have.get(id) ?? []), ...asked];
        const out: MlsSealedMessage[] = [];
        // Every row checked and opened at once (BUG-0104): one after another, a page of 100 waited on 100
        // signature checks in a row. The bookkeeping below still runs in the order the server answered.
        const states = await Promise.all(
            rows.map((row) => {
                const revision = row.revision ?? 0;
                // A version below one this device has seen is the server handing back an earlier one: not shown as the message.
                const current = revision >= this.revisionFloor(channelId, row.id);
                return current && this.firstRowFor(channelId, row)
                    ? this.openStoredState(channelId, row, true)
                    : Promise.resolve({ opened: null, waiting: false });
            })
        );
        for (const [at, row] of rows.entries()) {
            // A member the server runs stores no author; the account its device signs as comes beside it.
            const signer = row.authorId ?? row.signer ?? null;
            const revision = row.revision ?? 0;
            // Two rows of one message id in one page: only the first opens, as one after the other did.
            const { opened, waiting } = openedOnce(states[at]!, this.firstRowFor(channelId, row));
            if (opened) {
                this.raiseRevisionFloor(channelId, row.id, revision);
                this.rowOf.set(`${channelId}/${row.clientKey}`, row.id);
                const oldest =
                    this.rowOf.size > ROWS_REMEMBERED ? this.rowOf.keys().next().value : undefined;
                if (oldest !== undefined) this.rowOf.delete(oldest);
            }
            out.push({
                id: row.id,
                authorId: row.authorId,
                sender: signer ? `${signer}/${row.device}` : null,
                epoch: BigInt(row.epoch),
                revision,
                ...(typeof row.editedAt === "string" ? { editedAt: row.editedAt } : {}),
                opened,
                ...(waiting ? { waiting: true } : {})
            });
        }
        return out;
    }

    /**
     * Open the earlier versions of a sealed message its edit history holds,
     * checked as `readSealed` checks the message; null for one that does not
     * check out or that no key here opens.
     */
    async openVersions(
        channelId: string,
        messageId: string,
        versions: readonly SealedStored[]
    ): Promise<(Uint8Array | null)[]> {
        const out: (Uint8Array | null)[] = [];
        for (const version of versions) {
            const opened = await this.openStored(channelId, version, true);
            // A replaced version its device signed means the message is past it.
            if (opened) this.raiseRevisionFloor(channelId, messageId, (version.revision ?? 0) + 1);
            out.push(opened);
        }
        return out;
    }

    /**
     * The row each sealed message id (`clientKey`) opened as on this page. The
     * seal binds its id, conversation, epoch and sender, not the row the server
     * stores it in, so a server copying a sealed row under a second id would
     * show one message twice; the copy is refused like a row that does not
     * open. Bounded (`ROWS_REMEMBERED`, oldest first); kept for the page only.
     */
    private readonly rowOf = new Map<string, string>();

    private firstRowFor(channelId: string, row: SealedWire): boolean {
        const seen = this.rowOf.get(`${channelId}/${row.clientKey}`);
        return seen === undefined || seen === row.id;
    }

    /** The lowest revision this device still takes as the message's current one (0 when it has seen none). */
    private revisionFloor(channelId: string, messageId: string): number {
        const kept = Number(
            this.options.notes.getItem(this.note(`revision/${channelId}/${messageId}`)) ?? 0
        );
        return Number.isSafeInteger(kept) && kept > 0 ? kept : 0;
    }

    /**
     * Remember that this message is at `revision` or later, so the server can
     * never hand this device an earlier version as the latest. Only edited
     * messages leave a note (revision 0 is every message's floor anyway).
     */
    private raiseRevisionFloor(channelId: string, messageId: string, revision: number): void {
        if (revision <= this.revisionFloor(channelId, messageId)) return;
        try {
            this.options.notes.setItem(
                this.note(`revision/${channelId}/${messageId}`),
                String(revision)
            );
        } catch (caught) {
            // A full store only loses the floor for this message; the message still opens.
            console.warn("polaris: a sealed message's revision could not be kept:", caught);
        }
    }

    /**
     * This sealed message's own key and nonce, for a report (docs/chat-e2ee-mls.md,
     * "Sealed reports"): only once the stored row's signature checks and it opens
     * here, so a reader cannot hand over a disclosure for words they never saw.
     * It opens this one version and nothing else. Null when it does not open.
     */
    async discloseSealed(channelId: string, messageId: string): Promise<string | null> {
        const answer = await this.send({ op: "read-sealed", channelId, messageIds: [messageId] });
        const row = (answer.messages as SealedWire[]).find((entry) => entry.id === messageId);
        if (!row || !(await this.openStored(channelId, row))) return null;
        const binding = {
            conversationId: channelId,
            epoch: BigInt(row.epoch),
            messageId: row.clientKey,
            senderLeaf: row.senderLeaf,
            revision: row.revision ?? 0
        };
        const key = await this.historyKey(channelId, binding.epoch).catch(() => null);
        // The seal's own salt is part of its key and nonce: the disclosure opens this one seal.
        return key
            ? toText(await content.messageDisclosure(key, binding, fromText(row.ciphertext)))
            : null;
    }

    /** `unlocked`: called outside the cross-tab lock (`readSealed`, `openVersions`), so any catch-up goes through it. */
    private async openStored(
        channelId: string,
        row: SealedStored,
        unlocked = false
    ): Promise<Uint8Array | null> {
        return (await this.openStoredState(channelId, row, unlocked)).opened;
    }

    /** As `openStored`, and whether it failed only for want of its epoch's key (`MlsSealedMessage.waiting`). */
    private async openStoredState(
        channelId: string,
        row: SealedStored,
        unlocked = false
    ): Promise<{ opened: Uint8Array | null; waiting: boolean }> {
        const none = { opened: null, waiting: false };
        const epoch = BigInt(row.epoch);
        const revision = row.revision ?? 0;
        if (!Number.isSafeInteger(revision) || revision < 0 || revision > content.MAX_REVISION)
            return none;
        const binding = {
            conversationId: channelId,
            epoch,
            messageId: row.clientKey,
            senderLeaf: row.senderLeaf,
            revision
        };
        const ciphertext = fromText(row.ciphertext);
        // The key is fetched while the signature is checked: in a row, a new epoch's first message waited on both.
        const [signed, key] = await Promise.all([
            content.verifyMessageSignature(
                fromText(row.signatureKey),
                binding,
                ciphertext,
                fromText(row.signature)
            ),
            this.historyKey(channelId, epoch, unlocked).catch(() => null)
        ]);
        if (!signed) return none;
        if (!key) return { opened: null, waiting: true };
        return {
            opened: await content.openMessage(key, binding, ciphertext).catch(() => null),
            waiting: false
        };
    }

    /**
     * Seal a new version of one of this account's sealed messages under the
     * group's current history key, bound to the same message id (`clientKey`,
     * the one it was sent with) and signed by this device, and store it in
     * place of the old one (`edit-sealed`). The group is brought up to date
     * first, as for a send, so nobody who left can open the new words. The new
     * version is the next revision of the one stored; when another device's
     * edit lands first, it is sealed again over that one.
     * Answers when the server stored it (the row's new edit time).
     */
    async editSealed(channelId: string, messageId: string, plaintext: Uint8Array): Promise<string> {
        this.requireGroup(channelId);
        for (let attempt = 1; ; attempt++) {
            try {
                return await this.editSealedOnce(channelId, messageId, plaintext);
            } catch (caught) {
                if (
                    attempt >= EDIT_ATTEMPTS ||
                    !(
                        movedOn(caught) ||
                        (caught instanceof MlsRequestError && caught.reason === "staleRevision")
                    )
                )
                    throw caught;
            }
        }
    }

    private async editSealedOnce(
        channelId: string,
        messageId: string,
        plaintext: Uint8Array
    ): Promise<string> {
        const read = await this.send({ op: "read-sealed", channelId, messageIds: [messageId] });
        const stored = (read.messages as SealedWire[]).find((row) => row.id === messageId);
        if (!stored?.clientKey) throw new MlsRequestError(404, "notSealed");
        const { clientKey } = stored;
        const current = stored.revision ?? 0;
        // Never an edit over a version older than one this device has seen: the server would be hiding the latest.
        if (current < this.revisionFloor(channelId, messageId) || current >= content.MAX_REVISION)
            throw new MlsRequestError(409, "staleRevision");
        const revision = current + 1;
        await this.pull(channelId);
        await this.reconcile(channelId);
        // Never sent in the clear instead: without a key the caller puts the old text back.
        const { groupId, epoch, key } = await this.writingKey(channelId);
        const binding = {
            conversationId: channelId,
            epoch,
            messageId: clientKey,
            senderLeaf: this.member.ownLeaf(groupId),
            revision
        };
        const ciphertext = await content.sealMessage(key, binding, plaintext);
        const signature = this.member.signContent(
            await content.messageSignaturePayload(binding, ciphertext)
        );
        const answer = await this.send({
            op: "edit-sealed",
            channelId,
            device: this.options.device,
            messageId,
            epoch: epoch.toString(),
            senderLeaf: binding.senderLeaf,
            revision,
            ciphertext: toText(ciphertext),
            signature: toText(signature)
        });
        this.raiseRevisionFloor(channelId, messageId, revision);
        return String(answer.editedAt);
    }

    /** Read the group's log from where this device left off; returns the application messages, in order. */
    async sync(channelId: string): Promise<MlsApplication[]> {
        await this.pull(channelId);
        await this.fillPath(channelId).catch((caught: unknown) => {
            console.warn(
                "polaris: this device could not fill its path in a large sealed conversation:",
                caught
            );
        });
        const mine = this.inbox.filter((m) => m.channelId === channelId);
        this.inbox.splice(
            0,
            this.inbox.length,
            ...this.inbox.filter((m) => m.channelId !== channelId)
        );
        return mine;
    }

    /**
     * Commit this device's own path once its ancestors in a large group are
     * blank (`blankPath`): a joiner by Welcome, or any member of a group built
     * before this existed, so every later commit encrypts to a few nodes
     * instead of to every leaf under a blank (see `FILL_MIN_MEMBERS`). The
     * first look schedules it a random while ahead (`FILL_SPREAD_MS`); a sync
     * after that commits, at most once per `FILL_RETRY_MS`. A lost epoch race
     * drops the commit; one past the route's limit (`MlsCommitTooLarge`: the
     * tree is still sparse around it) waits for others' fills to shrink it.
     * Returns whether it committed. Only a device that is open fills: an
     * offline member costs a commit one ciphertext per blank it leaves, which
     * the members around it filling theirs keep to its own subtree.
     */
    async fillPath(channelId: string, now = Date.now()): Promise<boolean> {
        const groupId = this.groupOf(channelId);
        if (!groupId) return false;
        const members = this.member.members(groupId).length;
        if (
            members < (this.options.fill?.minMembers ?? FILL_MIN_MEMBERS) ||
            this.member.blankPath(groupId) === 0
        ) {
            this.fillDue.delete(channelId);
            return false;
        }
        let due = this.fillDue.get(channelId);
        if (due === undefined) {
            const spread = Math.min(this.options.fill?.spreadMs ?? FILL_SPREAD_MS, members * 100);
            const [a = 0, b = 0, c = 0, d = 0] = (
                this.options.random ?? ((n) => crypto.getRandomValues(new Uint8Array(n)))
            )(4);
            due =
                now +
                Math.floor(((((a << 24) | (b << 16) | (c << 8) | d) >>> 0) / 2 ** 32) * spread);
            this.fillDue.set(channelId, due);
        }
        if (now < due) return false;
        this.fillDue.set(channelId, now + FILL_RETRY_MS);
        const epoch = this.member.epoch(groupId);
        let out: MlsCommitOut;
        try {
            out = this.member.selfUpdate(groupId);
        } catch (caught) {
            if ((caught as { code?: unknown } | null)?.code === "MlsCommitTooLarge") return false;
            throw caught;
        }
        if (!out.groupInfo) throw new Error("an MLS update commit came back without its GroupInfo");
        const body: CommitBody = {
            op: "commit",
            channelId,
            device: this.options.device,
            epoch: epoch.toString(),
            commit: toText(out.commit),
            groupInfo: toText(out.groupInfo),
            welcomes: [],
            ...(out.ratchetTree ? { ratchetTree: toText(out.ratchetTree) } : {})
        };
        if (!(await this.settleCommit(body, groupId))) return false;
        this.fillDue.delete(channelId);
        await this.distributeHistoryKey(channelId, []);
        return true;
    }

    /**
     * The current epoch's history key, for something about to be sealed. A
     * device that moved the group on sends the epoch's key as its very next
     * message, so a writer that read the commit before that message finds no
     * key yet - another device joining mid-send (BUG-0232). The writer then
     * reads the log again, which normally brings the key; failing that, it
     * moves the group on itself with an update commit and seals under the key
     * it makes for that epoch. Never a second key for an epoch somebody else
     * made, and never a wait on a timer. Throws only when no key could be had.
     */
    private async writingKey(
        channelId: string
    ): Promise<{ groupId: Uint8Array; epoch: bigint; key: Uint8Array }> {
        for (let attempt = 0; attempt <= COMMIT_ATTEMPTS; attempt++) {
            const groupId = this.requireGroup(channelId);
            const epoch = this.member.epoch(groupId);
            const key = await this.historyKey(channelId, epoch);
            // Only a key checked against this device's own copy of the group seals anything new.
            if (key && this.writable(channelId, epoch, key)) return { groupId, epoch, key };
            if (attempt === 0) {
                await this.pull(channelId);
                continue;
            }
            // A lost race brings the winner's commit, and maybe its key, on the next read.
            if (!(await this.moveOn(channelId))) await this.pull(channelId);
        }
        throw new Error("this device holds no history key for the conversation's current epoch");
    }

    /**
     * Move the group to a new epoch with an update commit of this device's own
     * leaf, and give the new epoch its key. False when another commit won the
     * epoch (read on the next catch-up).
     */
    private async moveOn(channelId: string): Promise<boolean> {
        const groupId = this.requireGroup(channelId);
        const epoch = this.member.epoch(groupId);
        const out = this.member.selfUpdate(groupId);
        if (!out.groupInfo) throw new Error("an MLS update commit came back without its GroupInfo");
        const body: CommitBody = {
            op: "commit",
            channelId,
            device: this.options.device,
            epoch: epoch.toString(),
            commit: toText(out.commit),
            groupInfo: toText(out.groupInfo),
            welcomes: [],
            ...(out.ratchetTree ? { ratchetTree: toText(out.ratchetTree) } : {})
        };
        if (!(await this.settleCommit(body, groupId))) return false;
        await this.distributeHistoryKey(channelId, []);
        return true;
    }

    /** The read of each conversation's log under way, so two never apply the same events. */
    private readonly pulling = new Map<string, Promise<void>>();

    /**
     * Read the group's log from this device's cursor. One at a time per
     * conversation: a second caller waits for the read under way and then reads
     * on from where it left the cursor, never applying the same commit twice.
     */
    private pull(channelId: string): Promise<void> {
        const before = this.pulling.get(channelId) ?? Promise.resolve();
        const next = before.catch(() => undefined).then(() => this.pullOnce(channelId));
        const tracked = next
            .catch(() => undefined)
            .finally(() => {
                if (this.pulling.get(channelId) === tracked) this.pulling.delete(channelId);
            });
        this.pulling.set(channelId, tracked);
        // Outside the chain: the clean-up may have to catch up again, and a read
        // asked for from inside the read under way would wait for itself.
        return next.then(() => this.cleanStaleLeaves(channelId));
    }

    /** Conversations a read rejoined, whose old leaf of this address is still to be removed. */
    private readonly staleLeaves = new Set<string>();

    private async cleanStaleLeaves(channelId: string): Promise<void> {
        if (!this.staleLeaves.delete(channelId)) return;
        await this.removeOwnStaleLeaves(channelId);
    }

    /**
     * A leaf of this address under another key is this device before it lost its
     * store. Clean-up, not the join: a failure leaves the stale leaf (it reads
     * nothing new) instead of failing the rejoin.
     */
    private async removeOwnStaleLeaves(channelId: string): Promise<void> {
        await this.removeLeaves(channelId, (identity) => identity === this.address).catch(
            (caught: unknown) => {
                console.warn("polaris: this device's old MLS leaf could not be removed:", caught);
            }
        );
    }

    private async pullOnce(channelId: string): Promise<void> {
        const cursorKey = this.note(`cursor/${channelId}`);
        for (;;) {
            const after = this.options.notes.getItem(cursorKey) ?? "0";
            const answer = await this.send({
                op: "events",
                channelId,
                device: this.options.device,
                after
            });
            const events = answer.events as LogEvent[];
            for (const event of events) {
                const message = await this.apply(channelId, event);
                if (message) this.inbox.push(message);
                this.options.notes.setItem(cursorKey, event.seq);
            }
            if (events.length < EVENTS_PAGE) return;
        }
    }

    /** Leave the device's group state for this conversation behind and join it again from the latest GroupInfo. */
    async rejoin(channelId: string): Promise<Uint8Array> {
        return (await this.externalJoin(channelId)) as Uint8Array;
    }

    /**
     * `work` (an external join) for a conversation whose last join failed only
     * once its wait is over: doubling from `REJOIN_BACKOFF_MS.first` to `.last`,
     * kept across restarts, so a group this device cannot follow - a commit
     * nobody can apply, a GroupInfo that does not join - is not tried again on
     * every read and send. Until then it is refused at once (`groupUnavailable`).
     */
    private async afterRejoinWait<T>(channelId: string, work: () => Promise<T>): Promise<T> {
        const noted = this.note(`rejoin-wait/${channelId}`);
        const [failures = 0, until = 0] = (this.options.notes.getItem(noted) ?? "")
            .split(" ")
            .map(Number);
        const now = Date.now();
        if (Number.isFinite(until) && now < until)
            throw new MlsRequestError(503, "groupUnavailable");
        let done: T;
        try {
            done = await work();
        } catch (caught) {
            const failed = (Number.isFinite(failures) ? failures : 0) + 1;
            const wait = Math.min(
                REJOIN_BACKOFF_MS.first * 2 ** Math.min(failed - 1, 16),
                REJOIN_BACKOFF_MS.last
            );
            try {
                this.options.notes.setItem(noted, `${failed} ${now + wait}`);
            } catch {
                // A full store only loses the wait: the next read tries again.
            }
            throw caught;
        }
        if (failures) this.options.notes.setItem(noted, "");
        return done;
    }

    /**
     * `rejoin`'s external commit. With `wanted`, the join is checked against
     * the tree it would join before it is sent, and dropped (null) when the
     * check says no - nothing reaches the server then.
     */
    private async externalJoin(
        channelId: string,
        wanted?: (groupId: Uint8Array) => boolean,
        inRead = false
    ): Promise<Uint8Array | null> {
        return this.afterRejoinWait(channelId, () =>
            this.externalJoinNow(channelId, wanted, inRead)
        );
    }

    private async externalJoinNow(
        channelId: string,
        wanted?: (groupId: Uint8Array) => boolean,
        inRead = false
    ): Promise<Uint8Array | null> {
        for (let attempt = 0; attempt < COMMIT_ATTEMPTS; attempt++) {
            const answer = await this.send({ op: "group", channelId });
            const group = answer.group as {
                groupId: string;
                epoch: string;
                groupInfo: string | null;
                treeParts?: number | null;
            } | null;
            if (!group?.groupInfo) throw new MlsRequestError(404, "unknownGroup");
            // A large group's GroupInfo left the tree out: it is fetched beside it (and checked by the join).
            const tree = group.treeParts
                ? await this.fetchTree(channelId, BigInt(group.epoch))
                : null;
            // Pruned or replaced under us: the group moved on, so start again from its newer GroupInfo.
            if (group.treeParts && !tree) continue;
            // A copy of the group held from before (a fork, a device too far
            // behind, or the previous attempt's refused join) would refuse the join.
            const served = fromText(group.groupId);
            this.forget(served);
            // Forgotten by the member, so by the device too: a join that fails below leaves it out of the
            // group (rejoined on its next send or opening), never pointing at a copy it no longer holds.
            const known = this.groupOf(channelId);
            if (known && sameBytes(known, served)) this.setGroup(channelId, null);
            const joined = this.member.joinByExternalCommit(fromText(group.groupInfo), tree);
            if (wanted && !wanted(joined.groupId)) {
                this.forget(joined.groupId);
                return null;
            }
            const parts = this.member.groupInfoParts(joined.groupId);
            const body: CommitBody = {
                op: "commit",
                channelId,
                device: this.options.device,
                epoch: group.epoch,
                commit: toText(joined.commit),
                groupInfo: toText(parts.groupInfo),
                welcomes: [],
                ...(parts.ratchetTree ? { ratchetTree: toText(parts.ratchetTree) } : {})
            };
            try {
                await this.commitAndSend(body);
            } catch (caught) {
                if (caught instanceof MlsRequestError && caught.reason === "staleEpoch") continue;
                throw caught;
            }
            this.setGroup(channelId, joined.groupId);
            this.noteCommitter(channelId, BigInt(group.epoch) + 1n, this.address);
            // Everything up to this commit is behind the new state.
            await this.skipLogTo(channelId, BigInt(group.epoch));
            // Left for after the read under way (`pull`) when the join came from one.
            if (inRead) this.staleLeaves.add(channelId);
            else await this.removeOwnStaleLeaves(channelId);
            // A removal above moved the epoch again and already gave it a key.
            if (this.member.epoch(joined.groupId) === BigInt(group.epoch) + 1n)
                await this.distributeHistoryKey(channelId, []);
            return joined.groupId;
        }
        throw new MlsRequestError(409, "staleEpoch");
    }

    /**
     * A shared search segment op (docs/chat-e2ee-mls.md, "Shared search
     * segments"), with this device named where the op takes one.
     */
    searchSegments(
        body: DistributiveOmit<SearchSegmentBody, "device">
    ): Promise<Record<string, unknown>> {
        const named =
            body.op === "claim-index-build" || body.op === "put-index-segment"
                ? { ...body, device: this.options.device }
                : body;
        return this.send(named as MlsBody);
    }

    /**
     * The call secret once this device has read the group's log, so it is the
     * epoch the others in the call are at and not the one it last stopped at.
     * The log is only applied here: application messages stay for `sync`.
     */
    async currentCallSecret(
        channelId: string,
        room: string
    ): Promise<{ epoch: string; secret: Uint8Array } | null> {
        if (!this.hasGroup(channelId)) return null;
        await this.pull(channelId).catch(() => undefined);
        return this.callSecret(channelId, room);
    }

    /**
     * The secret one call in this conversation is bound to: the group's exporter
     * at its current epoch, labeled for calls and bound to the room. Every
     * member at that epoch derives the same bytes and the server never can.
     * Null without a group, or on a member that cannot export.
     */
    callSecret(channelId: string, room: string): { epoch: string; secret: Uint8Array } | null {
        try {
            const groupId = this.requireGroup(channelId);
            if (!this.member.exportSecret) return null;
            const secret = this.member.exportSecret(
                groupId,
                "polaris/call/v1",
                new TextEncoder().encode(room),
                32
            );
            return { epoch: String(this.member.epoch(groupId)), secret };
        } catch {
            return null;
        }
    }

    /** The epoch this device's copy of the conversation's group is at; null without a group. */
    currentEpoch(channelId: string): bigint | null {
        try {
            return this.member.epoch(this.requireGroup(channelId));
        } catch {
            return null;
        }
    }

    /**
     * The signature key the member at `address` (`${userId}/${device}`) holds
     * in this device's copy of the conversation's group: what MLS
     * authenticated, never what the server says. Null when that address holds
     * no leaf there; undefined when this device holds no copy of the group.
     */
    memberSignatureKey(channelId: string, address: string): Uint8Array | null | undefined {
        const groupId = this.groupOf(channelId);
        if (!groupId) return undefined;
        try {
            return (
                this.member.members(groupId).find((m) => decoder.decode(m.identity) === address)
                    ?.signatureKey ?? null
            );
        } catch {
            return undefined;
        }
    }

    /** This device's signature over a search segment's payload (`segmentSignaturePayload`). */
    signSearchSegment(payload: Uint8Array): Uint8Array {
        return this.member.signContent(payload);
    }

    /**
     * The conversation's history key for an epoch: the one this device read or
     * made (this run, or kept from an earlier one), else the envelope sealed to
     * this account, else - for an epoch past the one this device is at - the
     * group's log read up to it. Null when none of them exists.
     */
    async historyKey(
        channelId: string,
        epoch: bigint,
        unlocked = false
    ): Promise<Uint8Array | null> {
        const slot = `${channelId}/${epoch}`;
        const held = this.historyKeys.get(slot);
        if (held) {
            this.sealOwnCopy(channelId, epoch, held);
            return held;
        }
        const readOnly = this.readOnlyKeys.get(slot);
        if (readOnly) return readOnly;
        // A page of rows of one epoch asks for its key once, not once per row (BUG-0104). A lookup outside the
        // cross-tab lock never shares one made under it: the one outside may wait for the lock the other holds.
        const asking = `${slot}/${unlocked ? "unlocked" : "held"}`;
        const inFlight = this.askingKeys.get(asking);
        if (inFlight) return inFlight;
        const asked = this.findHistoryKey(channelId, epoch, unlocked).finally(() =>
            this.askingKeys.delete(asking)
        );
        this.askingKeys.set(asking, asked);
        return asked;
    }

    /** In-flight `historyKey` lookups, by `${channel}/${epoch}/${mode}`. */
    private readonly askingKeys = new Map<string, Promise<Uint8Array | null>>();

    /**
     * Have a read made outside the device's cross-tab lock (`readSealed`,
     * `openVersions`) catch the group up through `catchUp` instead of directly:
     * catching up applies commits and may rejoin, which only a holder of the
     * lock may do (`device-across-tabs.ts`).
     */
    useLockedCatchUp(
        catchUp: (channelId: string, epoch: bigint) => Promise<Uint8Array | null>
    ): void {
        this.lockedCatchUp = catchUp;
    }

    /**
     * The group caught up for the key of `epoch`, on this copy of the device
     * (the caller holds the cross-tab lock): the key the log brought, or null.
     */
    async keyFromLogHeld(channelId: string, epoch: bigint): Promise<Uint8Array | null> {
        return this.keyFromLog(channelId, epoch, false);
    }

    private async findHistoryKey(
        channelId: string,
        epoch: bigint,
        unlocked: boolean
    ): Promise<Uint8Array | null> {
        const slot = `${channelId}/${epoch}`;
        const kept = await this.options.historyKeys
            ?.get(channelId, epoch)
            .catch((caught: unknown) => {
                console.warn("polaris: the device's kept history keys could not be read:", caught);
                return null;
            });
        if (kept) {
            this.historyKeys.set(slot, kept);
            this.sealOwnCopy(channelId, epoch, kept);
            return kept;
        }
        const account = this.options.account;
        if (!account) {
            const fromLog = await this.keyFromLog(channelId, epoch, unlocked);
            // The account key arrived while the log was read (a hand-over answered as the chat
            // opened): every row waiting on this lookup opens with the account's envelope instead.
            return (
                fromLog ??
                (this.options.account ? this.findHistoryKey(channelId, epoch, unlocked) : null)
            );
        }
        const answer = await this.send({ op: "history-keys", channelId, from: epoch.toString() });
        const found = (answer.historyKeys as { epoch: string; envelope: string }[]).find(
            (k) => k.epoch === epoch.toString()
        );
        if (!found) return this.keyFromLog(channelId, epoch, unlocked);
        const binding = { recipient: this.options.userId, conversationId: channelId, epoch };
        const envelope = fromText(found.envelope);
        let opened: content.OpenedHistoryKey | null = null;
        // Sealed before a rotation of the account key (VULN-0058): the generation it was sealed to opens it.
        for (const privateKey of [account.hpkePrivateKey, ...(account.previousPrivateKeys ?? [])]) {
            opened = await content
                .openHistoryKeyEnvelope(privateKey, envelope, binding)
                .catch(() => null);
            if (opened) break;
        }
        if (!opened)
            throw new Error(
                "a history key sealed to this account opened with none of its key generations"
            );
        const { key } = opened;
        const exported = this.exportedKeyMatches(channelId, epoch, key);
        // Trusted when this device can check it: the epoch's exporter, or a signer holding a leaf in this device's
        // copy of the group under the key that signed it. The keys the server sealed (migrated history, sweeps) are
        // the server's own by design. Anything else opens what was sealed under it, and nothing more.
        const trusted =
            epoch >= SWEEP_EPOCH_FLOOR ||
            exported ||
            this.signerHoldsLeaf(channelId, opened.signer);
        if (!trusted) {
            // Read again through the log when the epoch is ahead of this copy: the committer's own copy is checked there.
            const fromLog = await this.keyFromLog(channelId, epoch, unlocked);
            if (fromLog) return fromLog;
            this.readOnlyKeys.set(slot, key);
            return key;
        }
        // Opened from the account's own envelope: there is nothing to seal back.
        this.ownChecked.add(slot);
        await this.keepHistoryKey(channelId, epoch, key, exported);
        return key;
    }

    /**
     * A key for an epoch this device's copy of the group has not reached yet,
     * read where the group sends it: the device that moved the group on sends
     * the epoch's key to the group as its next message. A row sealed in a later
     * epoch than this device is at means commits wait in the log - another
     * device joining after this one did (BUG-0232) - and nothing else reads the
     * log here before the row is opened. A device without the account key had
     * no other way to the key, and waited for good. Null for an epoch this
     * device is already at or past, or a group it is not in: the log holds no
     * key for those that it has not read already. `unlocked`: the caller does
     * not hold the cross-tab lock, so the catch-up goes through it.
     */
    private async keyFromLog(
        channelId: string,
        epoch: bigint,
        unlocked: boolean
    ): Promise<Uint8Array | null> {
        const groupId = this.groupOf(channelId);
        if (!groupId || epoch <= this.member.epoch(groupId)) return null;
        const slot = `${channelId}/${epoch}`;
        try {
            if (unlocked && this.lockedCatchUp) {
                const key = await this.lockedCatchUp(channelId, epoch);
                // Caught up by the copy holding the lock (maybe another one): this copy only reads with it.
                if (key && !this.historyKeys.has(slot)) this.historyKeys.set(slot, key);
                return this.historyKeys.get(slot) ?? null;
            }
            await this.pull(channelId);
        } catch (caught) {
            console.warn(
                "polaris: the conversation's log could not be read for a history key:",
                caught
            );
            return null;
        }
        return this.historyKeys.get(slot) ?? null;
    }

    /** The epoch's exporter-derived history key, while this device's copy of the group is at that epoch; null otherwise. */
    private exportedKey(channelId: string, epoch: bigint): Uint8Array | null {
        const groupId = this.groupOf(channelId);
        if (!groupId || !this.member.exportSecret) return null;
        try {
            if (this.member.epoch(groupId) !== epoch) return null;
            return this.member.exportSecret(
                groupId,
                HISTORY_KEY_EXPORT_LABEL,
                encoder.encode(channelId),
                content.HISTORY_KEY_BYTES
            );
        } catch {
            return null;
        }
    }

    /** Whether `key` is the epoch's exporter-derived key, as this device's copy of the group derives it now. */
    private exportedKeyMatches(channelId: string, epoch: bigint, key: Uint8Array): boolean {
        const exported = this.exportedKey(channelId, epoch);
        return exported !== null && sameBytes(exported, key);
    }

    /** Whether an envelope's signer holds a leaf in this device's copy of the group, under the key that signed it. */
    private signerHoldsLeaf(channelId: string, signer: content.HistoryKeySigner | null): boolean {
        if (!signer) return false;
        const known = this.memberSignatureKey(channelId, signer.address);
        return known instanceof Uint8Array && sameBytes(known, signer.signatureKey);
    }

    /**
     * Whether `key` may seal something new in this epoch: checked against this
     * device's own MLS state - verified this run, or the epoch's exporter-derived
     * key. A member that cannot export (a test double) takes the keys it holds
     * outside the read-only ones, as before exporting existed.
     */
    private writable(channelId: string, epoch: bigint, key: Uint8Array): boolean {
        const slot = `${channelId}/${epoch}`;
        const held = this.historyKeys.get(slot);
        if (!held || !sameBytes(held, key)) return false;
        if (this.verifiedKeys.has(slot) || this.exportedKeyMatches(channelId, epoch, key))
            return true;
        return !this.member.exportSecret;
    }

    /** The committer of an epoch, as this device saw it commit; null when it did not see that commit. */
    private committerOf(channelId: string, epoch: bigint): string | null {
        const seen = this.committers.get(`${channelId}/${epoch}`);
        if (seen) return seen;
        const noted = this.options.notes.getItem(this.note(`committer/${channelId}`));
        const space = noted?.indexOf(" ") ?? -1;
        return noted && space > 0 && noted.slice(0, space) === epoch.toString()
            ? noted.slice(space + 1)
            : null;
    }

    /** Remember who moved the group into `epoch` (the latest one is kept across restarts). */
    private noteCommitter(channelId: string, epoch: bigint, address: string): void {
        this.committers.set(`${channelId}/${epoch}`, address);
        try {
            this.options.notes.setItem(this.note(`committer/${channelId}`), `${epoch} ${address}`);
        } catch {
            // A full store only forgets it across a restart; the epoch's exporter still checks its key.
        }
    }

    /** This device as the signer of the history-key envelopes it seals. */
    private envelopeSigner(): content.HistoryKeySigning {
        return {
            address: this.address,
            signatureKey: this.member.signaturePublicKey(),
            sign: (payload) => this.member.signContent(payload)
        };
    }

    /**
     * Make sure the account has its own envelope of a key this device holds
     * (BUG-0232). A device that made or read a key before its account key
     * reached it sealed it to nobody of its own, so the account's other
     * devices found nothing, and the server, which names a key's holders by
     * their envelopes, never asked it to pass the key on. Checked once per key
     * and run, in the background, once the account key is here; the first
     * envelope written wins, so a race with another device changes nothing.
     */
    private sealOwnCopy(channelId: string, epoch: bigint, key: Uint8Array): void {
        const slot = `${channelId}/${epoch}`;
        if (!this.options.account || this.ownChecked.has(slot)) return;
        this.ownChecked.add(slot);
        void (async () => {
            const answer = await this.send({
                op: "history-keys",
                channelId,
                from: epoch.toString()
            });
            const found = (answer.historyKeys as { epoch: string }[]).some(
                (entry) => entry.epoch === epoch.toString()
            );
            if (!found) await this.sealHistoryKey(channelId, epoch, key, []);
        })().catch((caught: unknown) => {
            // Asked again on the next run: nothing is lost but the copy, and only until then.
            this.ownChecked.delete(slot);
            console.warn("polaris: a history key could not be sealed to this account:", caught);
        });
    }

    /**
     * Hold a history key for this run and keep it for the next. `verified`:
     * checked against this device's own MLS state, so it may seal new content.
     * The first verified key of an epoch stays: a later one is dropped.
     */
    private async keepHistoryKey(
        channelId: string,
        epoch: bigint,
        key: Uint8Array,
        verified = true
    ): Promise<void> {
        const slot = `${channelId}/${epoch}`;
        if (this.verifiedKeys.has(slot) && this.historyKeys.has(slot)) return;
        this.historyKeys.set(slot, key);
        this.readOnlyKeys.delete(slot);
        if (verified) this.verifiedKeys.add(slot);
        await this.options.historyKeys?.put(channelId, epoch, key).catch((caught: unknown) => {
            // The account envelopes still hold it for a device whose account key is unlocked.
            console.warn("polaris: a history key could not be kept on this device:", caught);
        });
    }

    /**
     * Give the epoch this device just committed its history key: to the group
     * as an application message, and sealed to this account and `accounts`.
     * Best effort - the commit stands either way, and a member that misses the
     * message still opens the key from its account's envelope.
     */
    private async distributeHistoryKey(channelId: string, accounts: string[]): Promise<void> {
        try {
            const groupId = this.requireGroup(channelId);
            const epoch = this.member.epoch(groupId);
            // The epoch's exporter-derived key, which every member of the epoch checks it against; a member that
            // cannot export makes a random one.
            const key = this.exportedKey(channelId, epoch) ?? content.newHistoryKey();
            // Kept before it is sent: a restart after the send still holds it.
            await this.keepHistoryKey(channelId, epoch, key);
            const payload = this.member.encrypt(groupId, framed(HISTORY_KEY_KIND, key));
            await this.commitAndSend({
                op: "application",
                channelId,
                device: this.options.device,
                epoch: epoch.toString(),
                payload: toText(payload)
            });
            await this.sealHistoryKey(channelId, epoch, key, accounts, true);
        } catch (caught) {
            console.warn("polaris: a history key could not be distributed:", caught);
        }
    }

    /**
     * Seal `key` to this account and to `others` that have an account key, and
     * store the envelopes. `everyMember` (the committer) also seals it to every
     * member of the conversation with an account key - the dormant ones too,
     * with no device in the group, so their first device reads this epoch.
     */
    private async sealHistoryKey(
        channelId: string,
        epoch: bigint,
        key: Uint8Array,
        others: string[],
        everyMember = false
    ): Promise<void> {
        const envelopes: { recipient: string; envelope: string }[] = [];
        const sealed = new Set<string>();
        const seal = async (recipient: string, publicKey: Uint8Array) => {
            if (sealed.has(recipient)) return;
            sealed.add(recipient);
            const binding = { recipient, conversationId: channelId, epoch };
            envelopes.push({
                recipient,
                envelope: toText(
                    await content.sealSignedHistoryKey(
                        publicKey,
                        key,
                        binding,
                        this.envelopeSigner()
                    )
                )
            });
        };
        const own = this.options.userId;
        if (this.options.account) {
            await seal(own, this.options.account.hpkePublicKey);
            this.ownChecked.add(`${channelId}/${epoch}`);
        }
        const recipients = others.filter((id) => id !== own && !sealed.has(id));
        // Only to keys the key log vouches for, when this device has the log's word to ask.
        const sealVouched = async (found: { userId: string; hpkePublicKey: string }[]) => {
            const served = found.map((f) => ({
                userId: f.userId,
                hpkePublicKey: fromText(f.hpkePublicKey)
            }));
            const vouched = this.options.vouch ? await this.options.vouch(channelId, served) : null;
            if (this.options.vouch && !vouched) throw new Error("the key log could not be asked");
            for (const key of served) {
                // This account under a key the server handed out only when the key log vouches for it, and only
                // on a device without the account key (its own is `account`). A device signed in before the key
                // existed moves the group on when it joins, and sealed the new epoch to every member but its own
                // account: the account's other devices outside the group never found that epoch's key (BUG-0259).
                if (key.userId === own && (this.options.account || !vouched)) continue;
                if (!vouched || vouched.has(key.userId)) await seal(key.userId, key.hpkePublicKey);
            }
        };
        if (recipients.length) {
            const answer = await this.send({ op: "account-keys", channelId, userIds: recipients });
            await sealVouched(answer.accountKeys as { userId: string; hpkePublicKey: string }[]);
        }
        for (
            let after: string | undefined, pages = 0;
            everyMember && pages < MEMBER_PAGES;
            pages++
        ) {
            const answer = await this.send({
                op: "member-account-keys",
                channelId,
                ...(after ? { after } : {})
            });
            await sealVouched(answer.accountKeys as { userId: string; hpkePublicKey: string }[]);
            if (typeof answer.next !== "string") break;
            after = answer.next;
        }
        for (let at = 0; at < envelopes.length; at += ENVELOPES_PER_PUT)
            await this.send({
                op: "put-history-keys",
                channelId,
                epoch: epoch.toString(),
                envelopes: envelopes.slice(at, at + ENVELOPES_PER_PUT)
            });
    }

    /**
     * Pass on the keys the server sealed and then forgot: the conversation's
     * migrated history (`legacy-migration.ts`) and each sweep of its clear
     * reactions and votes (`annotation-sweep.ts`). The server sealed each to the
     * members who had an account key at the time, so a member whose account key
     * came later has nothing to open that history, or those reactions and votes,
     * with until a member who holds the key seals it to them. The server lists
     * who is still missing which, a page of epochs at a time and only to a
     * holder. Best effort, at most `GAP_PAGES` pages and every `LEGACY_SHARE_MS`
     * per conversation: the next send goes on. Envelopes already there are
     * kept, so sealing one twice changes nothing.
     */
    async shareLegacyKey(channelId: string, now = Date.now()): Promise<number> {
        const last = this.legacyShared.get(channelId);
        if (last !== undefined && now - last < LEGACY_SHARE_MS) return 0;
        this.legacyShared.set(channelId, now);
        let shared = 0;
        try {
            let upTo: string | undefined;
            for (let page = 0; page < GAP_PAGES; page++) {
                const answer = await this.send({
                    op: "legacy-key-gaps",
                    channelId,
                    ...(upTo === undefined ? {} : { upTo })
                });
                // An older server answers the migrated history's gaps alone.
                const epochs = Array.isArray(answer.epochs)
                    ? (answer.epochs as { epoch: string; accountKeys: KeyGap[] }[])
                    : [
                          {
                              epoch: LEGACY_EPOCH.toString(),
                              accountKeys: (answer.accountKeys ?? []) as KeyGap[]
                          }
                      ];
                for (const entry of epochs)
                    shared += await this.sealKeyGaps(
                        channelId,
                        BigInt(entry.epoch),
                        entry.accountKeys
                    );
                if (typeof answer.next !== "string" || answer.next === upTo) break;
                upTo = answer.next;
            }
            return shared;
        } catch (caught) {
            console.warn(
                "polaris: a conversation's migrated history could not be passed on:",
                caught
            );
            return shared;
        }
    }

    /** Seal the key of one server-sealed epoch to the members missing it; 0 when this device cannot open it. */
    private async sealKeyGaps(
        channelId: string,
        epoch: bigint,
        gaps: readonly KeyGap[]
    ): Promise<number> {
        const others = gaps.filter((gap) => gap.userId !== this.options.userId);
        if (!others.length) return 0;
        const key = await this.historyKey(channelId, epoch);
        // Only a key this device trusts is passed on: one it could not check opens for it alone.
        if (!key || this.historyKeys.get(`${channelId}/${epoch}`) !== key) return 0;
        const envelopes: { recipient: string; envelope: string }[] = [];
        for (const gap of others) {
            const binding = { recipient: gap.userId, conversationId: channelId, epoch };
            envelopes.push({
                recipient: gap.userId,
                envelope: toText(
                    await content.sealSignedHistoryKey(
                        fromText(gap.hpkePublicKey),
                        key,
                        binding,
                        this.envelopeSigner()
                    )
                )
            });
        }
        for (let at = 0; at < envelopes.length; at += ENVELOPES_PER_PUT)
            await this.send({
                op: "put-history-keys",
                channelId,
                epoch: epoch.toString(),
                envelopes: envelopes.slice(at, at + ENVELOPES_PER_PUT)
            });
        return envelopes.length;
    }

    /**
     * WhatsApp's retry receipt, for keys (BUG-0103): seal the history key of each
     * recent epoch this device holds to the members whose account key came after
     * it was sealed - somebody who had never opened encrypted chat when these
     * messages were sent, and so saw "Waiting for this message". The server
     * names only members who were already in the conversation when the epoch's
     * messages were sent and who have no envelope of it; each is sealed to only
     * when the key log vouches for their key, as every epoch's envelope is.
     * Throttled per conversation (`EPOCH_SHARE_MS`) unless `asked` - a member's
     * device saying it is waiting. Best effort: answers how many were sealed.
     */
    async shareEpochKeys(channelId: string, asked = false, now = Date.now()): Promise<number> {
        const last = this.epochShared.get(channelId);
        if (!asked && last !== undefined && now - last < EPOCH_SHARE_MS) return 0;
        this.epochShared.set(channelId, now);
        let shared = 0;
        try {
            const answer = await this.send({ op: "history-key-gaps", channelId });
            for (const entry of (answer.epochs ?? []) as {
                epoch: string;
                accountKeys: KeyGap[];
            }[]) {
                const served = entry.accountKeys.map((gap) => ({
                    userId: gap.userId,
                    hpkePublicKey: fromText(gap.hpkePublicKey)
                }));
                const vouched = this.options.vouch
                    ? await this.options.vouch(channelId, served)
                    : null;
                // No word from the key log: nothing sealed this turn, rather than to a key it may not vouch for.
                if (this.options.vouch && !vouched) continue;
                shared += await this.sealKeyGaps(
                    channelId,
                    BigInt(entry.epoch),
                    entry.accountKeys.filter((gap) => !vouched || vouched.has(gap.userId))
                );
            }
            return shared;
        } catch (caught) {
            console.warn(
                "polaris: earlier messages could not be passed on to a newer device:",
                caught
            );
            return shared;
        }
    }

    /** When each conversation last had its epoch keys passed on (`shareEpochKeys`). */
    private readonly epochShared = new Map<string, number>();

    /**
     * Say that this account is waiting for the keys of these epochs: the members
     * holding them are told at once (a live frame), and their devices seal them
     * over (`shareEpochKeys`). Best effort.
     */
    async askForEpochKeys(channelId: string, epochs: readonly bigint[]): Promise<void> {
        const distinct = [...new Set(epochs.map((epoch) => epoch.toString()))].slice(
            0,
            MAX_ASKED_EPOCHS
        );
        if (!distinct.length) return;
        await this.send({ op: "request-history-keys", channelId, epochs: distinct }).catch(
            (caught: unknown) => {
                console.warn(
                    "polaris: the keys of waiting messages could not be asked for:",
                    caught
                );
            }
        );
    }

    /**
     * Tell the server that `rows` sealed messages of this conversation have
     * waited on this device past the bound (`STUCK_AFTER_MS`, BUG-0232), and
     * whether it holds the account key, so a device that never opens what it
     * is sent shows in the server's log. Nothing a message says, and no key.
     * Best effort.
     */
    async reportStuck(channelId: string, rows: number): Promise<void> {
        await this.send({
            op: "report-stuck",
            channelId,
            device: this.options.device,
            rows: Math.min(Math.max(1, Math.floor(rows)), MAX_STUCK_ROWS),
            holdsAccountKey: this.holdsAccountKey
        }).catch((caught: unknown) => {
            console.warn("polaris: messages stuck on this device could not be reported:", caught);
        });
    }

    /** Drop the member's copy of a group, if it holds one. */
    private forget(groupId: Uint8Array): void {
        try {
            this.member.forgetGroup(groupId);
        } catch {
            // Not held: nothing to forget.
        }
    }

    groupOf(channelId: string): Uint8Array | null {
        const known = this.options.notes.getItem(this.note(`group/${channelId}`));
        return known ? fromText(known) : null;
    }

    private note(name: string): string {
        return noteKey(this.scope, name);
    }

    private setGroup(channelId: string, groupId: Uint8Array | null): void {
        this.options.notes.setItem(this.note(`group/${channelId}`), groupId ? toText(groupId) : "");
    }

    private requireGroup(channelId: string): Uint8Array {
        const groupId = this.groupOf(channelId);
        if (!groupId) throw new Error("this device is not in the conversation's MLS group yet");
        return groupId;
    }

    private async apply(channelId: string, event: LogEvent): Promise<MlsApplication | null> {
        const payload = fromText(event.payload);
        const epoch = BigInt(event.epoch);
        let groupId = this.groupOf(channelId);
        if (event.kind === "welcome") {
            if (groupId) return null;
            try {
                groupId = await this.joinByWelcome(channelId, payload, epoch);
            } catch (caught) {
                // A Welcome to this address under a key the device no longer holds (it lost its store).
                console.warn(
                    "polaris: an MLS Welcome could not be opened and was skipped:",
                    caught
                );
                return null;
            }
            await this.options.store.commit(this.member.storeChanges());
            this.setGroup(channelId, groupId);
            // The device that added this one moved the group into this epoch, and sends its key next.
            this.noteCommitter(channelId, this.member.epoch(groupId), event.sender);
            return null;
        }
        // Before its Welcome a device cannot read the group; after a commit it already applied (its own) there is nothing to do.
        if (!groupId) return null;
        const local = this.member.epoch(groupId);
        if (epoch < local) return null;
        if (epoch > local) {
            await this.externalJoin(channelId, undefined, true);
            return null;
        }
        // Its own messages come back in the log too; a member cannot (and need
        // not) read those. Its own commits never get here (merged, so their
        // epoch is behind): a commit from this address at this epoch is from
        // an earlier copy of this device, such as its removal by the copy that
        // replaced it, and is applied.
        if (event.sender === this.address && event.kind !== "commit") return null;
        let processed: MlsProcessedOut;
        try {
            processed = this.member.process(groupId, payload);
        } catch (caught) {
            // A commit at our own epoch that does not apply leaves us on a fork of one; anything else is skipped.
            if (event.kind === "commit") {
                await this.externalJoin(channelId, undefined, true);
                return null;
            }
            console.warn("polaris: an MLS message could not be read and was skipped:", caught);
            return null;
        }
        await this.options.store.commit(this.member.storeChanges());
        // Removed: the member already dropped the group's state; so does the device.
        if (!processed.active) {
            this.setGroup(channelId, null);
            return null;
        }
        if (processed.kind === "commit") {
            const committer = decoder.decode(processed.senderIdentity);
            this.noteCommitter(
                channelId,
                processed.epoch,
                DEVICE_ADDRESS.test(committer) ? committer : event.sender
            );
            return null;
        }
        if (processed.kind !== "application") return null;
        const [kind, body] = [processed.plaintext[0], processed.plaintext.subarray(1)];
        if (kind === HISTORY_KEY_KIND) {
            if (body.length !== content.HISTORY_KEY_BYTES) return null;
            const key = new Uint8Array(body);
            const sender = decoder.decode(processed.senderIdentity);
            // An epoch's key is taken from the member that moved the group into it, or when it is the epoch's
            // exporter-derived key; from any other member it is dropped. The first one taken stays.
            if (
                !this.exportedKeyMatches(channelId, processed.epoch, key) &&
                sender !== this.committerOf(channelId, processed.epoch)
            ) {
                console.warn(
                    "polaris: an epoch key from a member that did not move the group into that epoch was dropped"
                );
                return null;
            }
            const slot = `${channelId}/${processed.epoch}`;
            if (this.verifiedKeys.has(slot) && this.historyKeys.has(slot)) return null;
            await this.keepHistoryKey(channelId, processed.epoch, key);
            await this.sealHistoryKey(channelId, processed.epoch, key, []).catch(
                (caught: unknown) => {
                    console.warn(
                        "polaris: a history key could not be sealed to this account:",
                        caught
                    );
                }
            );
            return null;
        }
        if (kind !== CONTENT_KIND) return null;
        return {
            channelId,
            sender: decoder.decode(processed.senderIdentity),
            epoch: processed.epoch,
            plaintext: new Uint8Array(body)
        };
    }

    /** Move the log cursor past every event before `epoch` (after a rejoin). */
    private async skipLogTo(channelId: string, epoch: bigint): Promise<void> {
        const cursorKey = this.note(`cursor/${channelId}`);
        for (;;) {
            const after = this.options.notes.getItem(cursorKey) ?? "0";
            const events = (
                await this.send({ op: "events", channelId, device: this.options.device, after })
            ).events as LogEvent[];
            for (const event of events) {
                if (BigInt(event.epoch) > epoch) return;
                this.options.notes.setItem(cursorKey, event.seq);
            }
            if (events.length < EVENTS_PAGE) return;
        }
    }

    /**
     * Join by a Welcome. A large group's Welcome left the tree out: the join
     * says so (`MlsMissingTree`), and the tree of the Welcome's epoch comes
     * from the server - checked by the join against the tree hash the Welcome
     * commits to, so the server cannot swap it. A tree pruned by then (the
     * Welcome waited too long) leaves the refusal standing; the device joins
     * by external commit when the conversation is opened.
     */
    private async joinByWelcome(
        channelId: string,
        welcome: Uint8Array,
        epoch: bigint
    ): Promise<Uint8Array> {
        try {
            return this.member.joinByWelcome(welcome);
        } catch (caught) {
            if ((caught as { code?: unknown } | null)?.code !== "MlsMissingTree") throw caught;
            const tree = await this.fetchTree(channelId, epoch);
            if (!tree) throw caught;
            return this.member.joinByWelcome(welcome, tree);
        }
    }

    /** The tree the server keeps for `epoch`, its parts put together; null when it holds none for that epoch. */
    private async fetchTree(channelId: string, epoch: bigint): Promise<Uint8Array | null> {
        const read = (part: number) =>
            this.send({ op: "ratchet-tree", channelId, epoch: epoch.toString(), part }).then(
                (answer) => answer as { parts: number; bytes: string },
                (caught: unknown) => {
                    if (caught instanceof MlsRequestError && caught.status === 404) return null;
                    throw caught;
                }
            );
        const first = await read(0);
        if (!first) return null;
        const chunks = [fromText(first.bytes)];
        for (let part = 1; part < first.parts; part++) {
            const next = await read(part);
            // Replaced by a later epoch's tree while it was read: nothing to put together.
            if (!next || next.parts !== first.parts) return null;
            chunks.push(fromText(next.bytes));
        }
        const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
        let at = 0;
        for (const chunk of chunks) {
            out.set(chunk, at);
            at += chunk.length;
        }
        return out;
    }

    /**
     * Send a request the outbox kept. A commit carrying the tree its Welcome
     * and GroupInfo left out sends the tree first, in parts staged for the
     * epoch the commit moves into, then the commit naming how many there are.
     */
    private async sendKept(body: MlsBody | CommitBody): Promise<Record<string, unknown>> {
        if (body.op !== "commit" || !("ratchetTree" in body) || !body.ratchetTree)
            return this.send(body);
        const { ratchetTree, ...commit } = body;
        const tree = fromText(ratchetTree);
        const parts = Math.ceil(tree.length / TREE_PART_BYTES);
        if (parts > MAX_TREE_PARTS)
            throw new Error("this conversation's group is past the largest tree the server keeps");
        const epoch = (BigInt(body.epoch) + 1n).toString();
        for (let part = 0; part < parts; part++) {
            const bytes = toText(
                tree.subarray(part * TREE_PART_BYTES, (part + 1) * TREE_PART_BYTES)
            );
            await this.send({
                op: "put-tree-part",
                channelId: body.channelId,
                device: body.device,
                epoch,
                part,
                parts,
                bytes
            });
        }
        return this.send({ ...commit, treeParts: parts });
    }

    /** Persist the member's changes with the request, then send it and mark it sent. */
    private async commitAndSend(body: MlsBody | CommitBody): Promise<Record<string, unknown>> {
        const [id] = await this.options.store.commit(this.member.storeChanges(), [
            encoder.encode(JSON.stringify(body))
        ]);
        const answer = await this.sendKept(body).catch(async (caught: unknown) => {
            // A refusal is final for this request; a network failure leaves it in the outbox for the next start.
            if (caught instanceof MlsRequestError && id !== undefined)
                await this.options.store.sent(id);
            throw caught;
        });
        if (id !== undefined) await this.options.store.sent(id);
        return answer;
    }

    /**
     * Send a commit made in `body.epoch` and settle the pending commit: merged
     * when the server took it, dropped when another commit won the epoch.
     */
    private async settleCommit(body: CommitBody, groupId: Uint8Array): Promise<boolean> {
        try {
            await this.commitAndSend(body);
        } catch (caught) {
            if (!(caught instanceof MlsRequestError) || caught.reason !== "staleEpoch")
                throw caught;
            this.member.clearPendingCommit(groupId);
            await this.options.store.commit(this.member.storeChanges());
            return false;
        }
        this.member.mergePendingCommit(groupId);
        await this.options.store.commit(this.member.storeChanges());
        this.noteCommitter(body.channelId, this.member.epoch(groupId), this.address);
        return true;
    }

    /**
     * Send again what an earlier run committed. A commit the server already
     * took (the run died before it heard) comes back `staleEpoch`; the log then
     * says whether the commit at that epoch is ours, and it is merged if so.
     */
    private async resend(body: MlsBody): Promise<void> {
        if (body.op !== "commit") {
            await this.send(body).catch((caught: unknown) => {
                if (!(caught instanceof MlsRequestError)) throw caught;
                // Another device's group won: `ensureGroup` joins that one.
                if (body.op === "create-group") this.setGroup(body.channelId, null);
            });
            return;
        }
        const groupId = this.groupOf(body.channelId);
        // An external join records the group only once the server takes it.
        if (!groupId) return void (await this.sendKept(body).catch(() => undefined));
        try {
            await this.sendKept(body);
        } catch (caught) {
            if (!(caught instanceof MlsRequestError) || caught.reason !== "staleEpoch")
                throw caught;
            if (!(await this.logHasCommit(body))) {
                this.member.clearPendingCommit(groupId);
                await this.options.store.commit(this.member.storeChanges());
                return;
            }
        }
        this.member.mergePendingCommit(groupId);
        await this.options.store.commit(this.member.storeChanges());
    }

    private async logHasCommit(body: Extract<MlsBody, { op: "commit" }>): Promise<boolean> {
        const want = fromText(body.commit);
        let after = "0";
        for (;;) {
            const events = (
                await this.send({
                    op: "events",
                    channelId: body.channelId,
                    device: this.options.device,
                    after
                })
            ).events as LogEvent[];
            for (const event of events) {
                if (event.kind === "commit" && event.epoch === body.epoch)
                    return (
                        event.sender === this.address && sameBytes(fromText(event.payload), want)
                    );
                after = event.seq;
            }
            if (events.length < EVENTS_PAGE) return false;
        }
    }

    private send(body: MlsBody): Promise<Record<string, unknown>> {
        return this.options.transport(body);
    }
}

/** Whether a refusal says the group moved on between sealing and storing: sealed again over the newer group. */
function movedOn(caught: unknown): boolean {
    return (
        caught instanceof MlsRequestError &&
        (caught.reason === "olderEpoch" || caught.reason === "staleEpoch")
    );
}

/** A row's open, kept only while it is still the first row of its message id this device has drawn. */
function openedOnce(
    state: { opened: Uint8Array | null; waiting: boolean },
    first: boolean
): { opened: Uint8Array | null; waiting: boolean } {
    return first ? state : { opened: null, waiting: false };
}

function framed(kind: number, body: Uint8Array): Uint8Array {
    const out = new Uint8Array(body.length + 1);
    out[0] = kind;
    out.set(body, 1);
    return out;
}

/** The note `MlsDevice.open` needs to restore a device's member: without it the device starts over. */
export function signatureNoteKey(device: string): string {
    return noteKey(device, "signature-key");
}

function noteKey(device: string, name: string): string {
    return `polaris-mls/${device}/${name}`;
}
