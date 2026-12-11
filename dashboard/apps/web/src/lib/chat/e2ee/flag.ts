/**
 * What sealed chat is with `POLARIS_INTERNAL_CHAT_E2EE` unset - which is every
 * install, since existing ones never receive a new `.env` key (repo CLAUDE.md).
 * Phase 14 of docs/chat-e2ee-proposal.md turns it on by changing this one
 * constant in a release; nothing else has to move, and nobody sets a variable.
 * Before that, an admin can test it in chosen chats (`pilot`, below).
 *
 * `POLARIS_INTERNAL_CHAT_E2EE` is an internal flag, not a setting: `1` turns it
 * on and `0` holds it whatever the default or the stored choice, so once the
 * default is on, `0` is the kill switch for an incident, as
 * `POLARIS_INTERNAL_PASSWORD_LOCK=0` is - never a lockout: `0` holds sealed
 * chat, it does not switch it off.
 */
export const CHAT_E2EE_DEFAULT_ON = false;

/**
 * Where an instance's own rollout choice is kept (Polaris apps > Chat >
 * Settings, "End-to-end encrypted chat"): `pilot` to test sealed chat in the conversations listed
 * under `CHAT_E2EE_PILOT_SETTING`, `held` once a pilot is switched off with
 * something already sealed, unset for off. A setting, so an install that never
 * received a new `.env` key still turns it on from a screen.
 */
export const CHAT_E2EE_ROLLOUT_SETTING = "chat.e2ee.rollout";
/** The conversations under test while the rollout is `pilot`: a JSON array of channel ids. */
export const CHAT_E2EE_PILOT_SETTING = "chat.e2ee.pilotChannels";
/** The most conversations a pilot holds: a test, not a release. */
export const CHAT_E2EE_PILOT_MAX = 50;

/**
 * Sealed chat's four states (docs/chat-e2ee-mls.md, "The kill switch" and
 * "Pilot"): `on`; `held`, the kill switch - nothing new becomes sealed, and
 * every conversation already sealed keeps opening and sending sealed, since it
 * has no plain copy to fall back to; `pilot`, every per-account piece served
 * (account keys, locks, devices, the QR hand-over) but only the conversations
 * an admin chose sealed or migrated; `off`, where nothing was ever sealed and
 * nothing behind the flag answers.
 */
export type ChatE2eeState = "on" | "held" | "pilot" | "off";

/**
 * The state's rule, apart from the environment and the database, so every
 * shape is tested before it ships. `POLARIS_INTERNAL_CHAT_E2EE` comes first,
 * as it always did: `1` on, `0` held, whatever was chosen on a screen. Then
 * the release default: once phase 14 turns `CHAT_E2EE_DEFAULT_ON` on, the
 * pilot has become the release and nothing stored holds it back. Then the
 * stored choice. Any other value is the default, so a typo never flips it.
 */
export function chatE2eeStateFrom(value: string | undefined, defaultOn: boolean, stored: string | null = null): ChatE2eeState {
    const set = value?.trim();
    if (set === "1") return "on";
    if (set === "0") return "held";
    if (defaultOn) return "on";
    if (stored === "pilot") return "pilot";
    if (stored === "held") return "held";
    return "off";
}

/** The environment flag alone, as on/off, for the default-on shape's tests. */
export function chatE2eeFrom(value: string | undefined, defaultOn: boolean): boolean {
    return chatE2eeStateFrom(value, defaultOn) === "on";
}

/** The conversations a stored pilot list names; anything not a list of ids is no list. */
export function pilotChannelsFrom(stored: string | null): ReadonlySet<string> {
    if (!stored) return new Set();
    try {
        const parsed: unknown = JSON.parse(stored);
        if (!Array.isArray(parsed)) return new Set();
        const ids = parsed.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 64);
        return new Set(ids.slice(0, CHAT_E2EE_PILOT_MAX));
    } catch {
        return new Set();
    }
}

export interface ChatE2eeRollout {
    readonly state: ChatE2eeState;
    /** The conversations under test; empty unless the state is `pilot`. */
    readonly pilot: ReadonlySet<string>;
}

type StoredRollout = { readonly rollout: string | null; readonly pilot: string | null };

/** How long a read of the stored choice is kept: the gates below ask it on every request. */
const ROLLOUT_TTL_MS = 5_000;

/**
 * The kept read, held on globalThis rather than in a module binding: the
 * production build gives a server action and a route handler each their own
 * copy of this module, so `forgetChatE2eeRollout` run by the pilot switch (an
 * action) left `/api/e2ee/mls` and `/api/chat/send` answering the old pilot
 * list for up to five seconds - a chat just chosen was told "not sealed" and
 * took its next message in the clear (two-browser run 46756740651, scenario 5).
 */
const KEPT = Symbol.for("polaris.chat.e2ee.rollout");
type Kept = { readonly at: number; readonly stored: StoredRollout } | null;
const holder = globalThis as { [KEPT]?: Kept };

async function storedRollout(): Promise<StoredRollout> {
    const kept = holder[KEPT] ?? null;
    if (kept && Date.now() - kept.at < ROLLOUT_TTL_MS) return kept.stored;
    try {
        // Imported here, so a caller with the environment flag set never reaches the database.
        const { getSettings } = await import("@/lib/setting-store");
        const rows = await getSettings([CHAT_E2EE_ROLLOUT_SETTING, CHAT_E2EE_PILOT_SETTING]);
        const stored = { rollout: rows.get(CHAT_E2EE_ROLLOUT_SETTING) ?? null, pilot: rows.get(CHAT_E2EE_PILOT_SETTING) ?? null };
        holder[KEPT] = { at: Date.now(), stored };
        return stored;
    } catch (caught) {
        // A read that fails keeps the last answer: a pilot never flickers off for one slow query.
        const last = holder[KEPT];
        if (last) return last.stored;
        console.error("polaris: the chat encryption rollout could not be read:", caught);
        return { rollout: null, pilot: null };
    }
}

/** Drop the kept read after the rollout is written, so this process answers the new choice at once. */
export function forgetChatE2eeRollout(): void {
    holder[KEPT] = null;
}

/**
 * The rollout as it stands. The environment flag is read on every call, so a
 * test can switch it per case; set, the database is not asked at all.
 */
export async function chatE2eeRollout(): Promise<ChatE2eeRollout> {
    const env = process.env.POLARIS_INTERNAL_CHAT_E2EE;
    const fromEnv = chatE2eeStateFrom(env, CHAT_E2EE_DEFAULT_ON);
    if (fromEnv !== "off") return { state: fromEnv, pilot: new Set() };
    const stored = await storedRollout();
    const state = chatE2eeStateFrom(env, CHAT_E2EE_DEFAULT_ON, stored.rollout);
    return { state, pilot: state === "pilot" ? pilotChannelsFrom(stored.pilot) : new Set() };
}

export async function chatE2eeState(): Promise<ChatE2eeState> {
    return (await chatE2eeRollout()).state;
}

/**
 * Whether sealed chat is on for every conversation: what starts anything new
 * instance-wide. A pilot is not this: it starts only what `sealingAllowed`
 * allows, one chosen conversation at a time.
 */
export async function chatE2eeEnabled(): Promise<boolean> {
    return (await chatE2eeState()) === "on";
}

/**
 * Whether the per-account pieces start: the key log, device enrollment and
 * key packages, the migration and sweep passes (which then take only what
 * `sealingAllowed` allows). On, and in a pilot, since the people in a chat
 * under test need them before it can seal.
 */
export async function chatE2eeAccounts(): Promise<boolean> {
    const state = await chatE2eeState();
    return state === "on" || state === "pilot";
}

/**
 * Whether `channelId` may start sealing - get its MLS group, have its history
 * migrated, its reactions swept: every conversation while on, only a chosen
 * one in a pilot, none while held or off. What is sealed already keeps
 * sealing whatever this says (`conversationSealed`).
 */
export async function sealingAllowed(channelId: string): Promise<boolean> {
    const rollout = await chatE2eeRollout();
    return rollout.state === "on" || (rollout.state === "pilot" && rollout.pilot.has(channelId));
}

/**
 * Whether what is already sealed is served: on, held or a pilot. Reading
 * history, sending into a sealed conversation, refusing plain writes into one,
 * account keys, passkey locks and the QR hand-over all sit behind this;
 * starting something new sits behind `chatE2eeEnabled()` or, per
 * conversation, `sealingAllowed()`. With it off, every route behind it
 * answers 404 and the password sign-in is exactly what it was.
 */
export async function sealedChatServed(): Promise<boolean> {
    return (await chatE2eeState()) !== "off";
}

/**
 * `sealedChatServed()` from a rollout choice the caller already read with its
 * own settings (`CHAT_E2EE_ROLLOUT_SETTING`), so a screen that reads several
 * settings keeps to one query.
 */
export function sealedChatServedWith(storedRollout: string | null): boolean {
    return chatE2eeStateFrom(process.env.POLARIS_INTERNAL_CHAT_E2EE, CHAT_E2EE_DEFAULT_ON, storedRollout) !== "off";
}

/**
 * The password lock: OPAQUE password sign-in, moving an account onto it at its
 * next password sign-in, and the account key it seals (docs/chat-e2ee-phase1.md,
 * "Switched on"). On by default, with nothing to configure: an install that never
 * received a new `.env` key has it on too. `POLARIS_INTERNAL_PASSWORD_LOCK=0` is a
 * kill switch for an incident, not a setting, and it never locks anybody out:
 * it stops moving accounts onto OPAQUE (no adoption, no OPAQUE flows for an
 * account not on it yet, the sign-in form runs the old password route first),
 * but an account already on OPAQUE keeps signing in and proving or setting its
 * password over it - one whose password was set over OPAQUE has no usable hash
 * (docs/chat-e2ee-phase1.md, "Password flows over OPAQUE"). Every other OPAQUE
 * route answers 404.
 *
 * Passkey PRF locks and the QR key hand-over stay behind `sealedChatServed()`.
 * Read on every call rather than once, so a test can switch it per case.
 */
export function passwordLockEnabled(): boolean {
    return process.env.POLARIS_INTERNAL_PASSWORD_LOCK !== "0";
}
