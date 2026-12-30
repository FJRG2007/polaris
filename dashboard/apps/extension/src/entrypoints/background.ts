import { POLAR_BROWSER_ALARM, PolarBrowser, type BrowserApi } from "@/lib/polar-browser";
import { storage } from "#imports";
import * as link from "@/lib/link";
import { onShelf } from "@/lib/shelf";
import { createServerCheck } from "@/lib/server-identity";
import * as protocol from "@/lib/protocol";
import * as messages from "@/lib/messages";
import * as accounts from "@/lib/accounts";
import { breachCount } from "@/lib/breach";
import type { WordKey } from "@/lib/words";
import { searchLogins } from "@/lib/search";
import * as identity from "@/lib/identity";
import { withTotp, withNewPassword, type SyncedItem } from "@/lib/item";
import { readIntendedLogin } from "@/lib/save";
import { injectableOrigins } from "@/lib/injection";
import { chromiumBrowser } from "@/lib/browser-name";
import * as polar from "@/lib/polar-panel";
import * as polarOffline from "@/lib/polar-offline";
import { decryptBytes } from "@polaris/vault-crypto";
import type { SymmetricKey } from "@polaris/vault-crypto";
import { ACCOUNT_LOCALE, words } from "@/lib/locale-store";
import { offerFor, type CaptureOffer } from "@/lib/capture";
import { qrReaders } from "@/lib/qr-decode";
import { targetFor } from "@/lib/totp-target";
import { readQr } from "@polaris/ui/qr-input";
import { PICTURES_MOST } from "@/lib/totp-page";
import { parseOtpauth, uriFor, cleanSecret, type Otpauth } from "@/lib/otpauth";
import { generatePassword } from "@polaris/core/password-generator";
import { EMAIL_FIELD } from "@polaris/core/vault-items";
import { hostOf, readUriMatch, type UriMatch } from "@polaris/core/vault-uris";
import { mergeHostLists, readHostList } from "@polaris/core/host-list";
import { z } from "zod";
import {
    ADDRESS_FIELDS,
    isContactField,
    PERSON_FIELDS,
    readAddress,
    readContacts,
    readPerson,
    streetParts
} from "@polaris/core/identity-person";
import { totpCode, totpRemaining } from "@polaris/vault-crypto/totp";
import { GENERATOR_KEY, readGeneratorOptions } from "@/lib/generator";
import { openVault, unlockRefusal, type UnlockOutcome } from "@/lib/unlock";
import * as update from "@/lib/update";
import * as devicePairing from "@/lib/device-pairing";
import { displayHost, isBlockedHost, matchesPage, rankForPage } from "@/lib/matching";
import { responseDigest, servedPath } from "@polaris/core/integrity";
import { checkPage, originPattern, readFiles } from "@/lib/integrity";
import {
    INTEGRITY_CHECK,
    SESSION_ATTEST,
    type IntegrityReply,
    type SessionAttestReply
} from "@/lib/integrity-messages";
import { BLOCKED_HOSTS_KEY, PAGE_FILLING_KEY } from "@/lib/page-filling";
import * as launcherStore from "@/lib/launcher-settings";
import { DEFAULT_TIMEOUT_MS, deadlineFrom, hasExpired, readTimeout } from "@/lib/lock";
import {
    MENU,
    MENU_ENTRIES,
    menuEntries,
    visibleEntries,
    type MenuTarget,
    menuPlan,
    isPolarEntry,
    polarAskFor,
    polarMenuEntries,
    type MenuClick
} from "@/lib/context-menu";
import { SECOND_STEP_FOR_MS, sameSite, stepFor, type SecondStep } from "@/lib/second-step";
import {
    decrypt,
    decryptRsa,
    encrypt,
    fromBase64,
    generateRsaKeyPair,
    symmetricKeyFromBytes
} from "@polaris/vault-crypto";
import * as servers from "@/lib/servers";
import * as seasonIcon from "@/lib/season-icon";
import * as siteLogos from "@/lib/site-logo";
import * as selfUpdate from "@/lib/self-update";
import {
    currentOrigin,
    polarisOrigins,
    watchPolarisOrigins,
    forgetOrigin,
    holdsOrigin,
    readOrigin,
    rememberOrigin,
    saveServers,
    savedServers,
    settleSavedServers,
    vaultBase
} from "@/lib/server";
import { learnOver, reachOrigin, reachStatus } from "@/lib/reach";
import { installIpAccessFetch, parseAccessLink } from "@/lib/access-link";
import { BrowserVpn, type VpnApi, type VpnLogin, type VpnRoute } from "@/lib/vpn";

/**
 * Everything that touches a key, a token or the network.
 *
 * The split is the whole security design of this extension, so it is stated here
 * rather than left to be inferred: **the vault key never leaves this worker.**
 * The popup asks for a list and gets names and usernames; a page asks to be
 * filled and gets the two strings it was about to have typed into it, for the
 * item somebody chose, on the site that was already in front of them. Neither
 * ever holds the key, the token, or an item it did not ask for - because anything
 * running inside a page can be read by that page.
 *
 * Nothing is declared into pages by the manifest, which still asks for access to
 * no site at all. Two things nevertheless end up running inside one, and they are
 * different in a way worth keeping straight:
 *
 * - The function that types into a form is injected on the tab in front of
 *   somebody at the moment they ask for it, and only then - see `typeIntoPage`.
 * - The inline login mark is a file with no manifest entry, registered at runtime
 *   for the origins somebody has granted by hand and no others - see
 *   `syncAutofill`, and `lib/injection` for the rule that a broad grant is never
 *   registered on.
 *
 * Neither is a standing reach over every page: the first outlives one call, the
 * second outlives only the grant it was made for.
 *
 * What is kept where:
 *
 * - The **user key** and the private half of the pair: memory only, in this
 *   worker. Locking drops them; so does the worker being recycled, which under
 *   manifest v3 happens whenever the browser feels like it. That is a lock that
 *   happens on its own, and it is the correct behavior rather than a bug to work
 *   around - the alternative is key material at rest. It is not something to
 *   RELY on, though, and this comment used to imply it was: a manifest v2
 *   background page is persistent, so on Firefox nothing recycles this and an
 *   unlocked vault stayed unlocked until the browser closed. The deadline in
 *   `lib/lock.ts` is what makes the two behave alike, and an alarm enforces it
 *   whether or not anybody opens the popup.
 * - The **refresh token**: `storage.session`, which the browser clears when it
 *   closes. It is a credential, so it does not go to disk.
 * - The **ciphers**: `storage.session` as they arrived, still encrypted. They are
 *   unreadable without the key above, which is not stored anywhere, so a worker
 *   that comes back needs the master password again to read them - and until then
 *   it can still say how many there are and when they came down.
 * - The **server address and the email**: `storage.local`, because they are not
 *   secrets and asking for them on every browser start would be theater.
 *
 * There is deliberately no "never lock" setting. It would mean keeping the key
 * where a restart cannot take it, which is the one thing this design is for - so
 * the longest the setting offers is the browser session.
 */

/** The account's own vault, held only while it is open. */
interface OpenVault {
    readonly key: SymmetricKey;
    /** Each other vault's key, by the id its items carry. */
    readonly organizations: ReadonlyMap<string, SymmetricKey>;
}

let open: OpenVault | null = null;

/** What came down last sync, still encrypted, so a recycled worker keeps it. */
/** One sentence in the reader's words, looked up when it is said: the language
 *  can change between two answers, when the account's does. */
async function say(key: WordKey, params?: Record<string, string | number>): Promise<string> {
    return (await words())(key, params);
}

/** A list of hosts as the popup or the scan page sends it: text, and never more
 *  than a full list could take. */
const HOST_LIST_TEXT = z.string().max(64 * 1024);

const serverCheck = createServerCheck();

/**
 * Null when `origin` answers as a Polaris, otherwise why not, in words. The
 * popup asks the same question while the address is typed; this is the answer
 * that decides, asked with the host permission already held, so the older
 * signals an install that predates the identity route serves can be read too.
 */
async function notPolaris(origin: string): Promise<string | null> {
    const verdict = await serverCheck.check(origin);
    if (verdict.kind === "polaris") return null;
    const host = new URL(origin).host;
    if (verdict.kind === "not-polaris") return say("servers.check.notPolaris", { host });
    if (verdict.kind === "redirects") return say("servers.check.redirects", { host });
    if (verdict.kind === "starting") return say("servers.check.starting", { host });
    return say("servers.check.unreachable", { host });
}

const CIPHERS = storage.defineItem<protocol.SyncResponse | null>("session:vault.ciphers", {
    fallback: null
});
const SYNCED_AT = storage.defineItem<number | null>("session:vault.syncedAt", { fallback: null });
const REVISION = storage.defineItem<number | null>("session:vault.revision", { fallback: null });
const REFRESH = storage.defineItem<string | null>("session:vault.refresh", { fallback: null });
const ACCESS = storage.defineItem<{ token: string; expiresAt: number } | null>(
    "session:vault.access",
    { fallback: null }
);
const EMAIL = storage.defineItem<string | null>("local:vault.email", { fallback: null });
/**
 * The credential for the account, as opposed to for the vault.
 *
 * Session storage, beside the refresh token and for the same reason: it is a
 * credential, so it does not go to disk and the browser closing takes it. What
 * it buys is the extension being able to say whose account this is without
 * asking anybody to sign in a second time - it reaches no further than the
 * vault permission it was minted with.
 */
const ACCOUNT_KEY = storage.defineItem<string | null>("session:vault.accountKey", {
    fallback: null
});
/**
 * Who the credential above says this is, once it has been asked.
 *
 * Cached because the popup reads the status on every open and after every
 * action, and the answer changes when somebody signs out rather than minute to
 * minute - asking the server each time would be a request per keystroke in the
 * search box. Session storage, next to the credential it came from: it is not a
 * secret, but it is meaningless without one, and keeping them together means
 * one thing to clear rather than two to remember.
 */
const ACCOUNT = storage.defineItem<messages.ExtensionAccount | null>("session:vault.account", {
    fallback: null
});
/**
 * The other accounts this browser is signed in to, waiting to be switched back to.
 *
 * Session storage, because each one carries a refresh token and that is the rule
 * every credential here follows: the browser closing takes them, exactly as it
 * takes the active account's own. So a restart signs out of all of them rather
 * than of one, which is the same promise made the same number of times.
 *
 * What is NOT in here is any vault key. Those stay in memory, in `parkedVaults`
 * below, for the same reason the active one does.
 *
 * Each row also carries that account's connection to Polaris, which the account
 * in front holds in `LINK_TOKEN`. A restart takes those with the rest of the row
 * - the connection itself lives on, listed on its account's Sessions screen, and
 * is picked up again the next time this browser is connected for that account.
 */
const PARKED = storage.defineItem<accounts.ParkedAccount[]>("session:vault.parked", {
    fallback: []
});

/**
 * Each parked account's open vault, and the deadline it was parked with.
 *
 * Memory only, beside `open`, and holding several is the same posture as holding
 * one: nothing is at rest, and a recycled worker drops all of them together. The
 * deadline travels with the key so that being set aside does not exempt a vault
 * from its own timeout - sitting in this map is the purest disuse there is, and a
 * vault that aged out while parked comes back locked rather than open.
 */
const parkedVaults = new Map<string, { vault: OpenVault; lockAt: number | null }>();
/**
 * Sites this extension is to keep out of.
 *
 * Local rather than session, because it is an instruction rather than a
 * credential and somebody who said "never here" means it after a restart too.
 */
/**
 * The connection to the Polaris account: the token this browser holds, and who
 * it is connected as.
 *
 * `local:` rather than `session:`, unlike the vault's own credentials, and the
 * difference is deliberate. A vault token opens somebody's passwords and is
 * meant to die with the browser; this one says which account this extension acts
 * for, is listed on that account's Sessions screen, and can be ended there at any
 * moment - so a connection that vanished on every restart would be a row nobody
 * could trust and a reconnection every morning.
 *
 * These hold the connection of the account IN FRONT, the same way the vault's own
 * items do. A browser signed in to two accounts holds two connections - Polaris
 * issues and ends them per account - so the parked ones travel with the accounts
 * they belong to, in `PARKED`, and are moved in and out of here by `makeActive`
 * and `activeAccount`.
 */
const LINK_TOKEN = storage.defineItem<string | null>("local:link.token", { fallback: null });
const LINK_ACCOUNT = storage.defineItem<messages.ExtensionAccount | null>("local:link.account", {
    fallback: null
});
/** What the connection reaches, as the server last answered. */
const LINK_VAULT = storage.defineItem<boolean>("local:link.vault", { fallback: true });
/** Whether the connected account may use Polar - yes until the server says no,
 *  and yes from a server too old to say (`checkLink`). */
const LINK_POLAR = storage.defineItem<boolean>("local:link.polar", { fallback: true });
/** The organizations the connected account belongs to, as the server last
 *  answered, with the vault each one holds. */
const LINK_ORGS = storage.defineItem<link.LinkOrganization[]>("local:link.orgs", {
    fallback: []
});
/** The faces drawn in the popup, fetched with the connection's token because the
 *  popup has no session to fetch them with. */
const LINK_FACES = storage.defineItem<{ self: string | null; orgs: Record<string, string | null> }>(
    "local:link.faces",
    { fallback: { self: null, orgs: {} } }
);
/** The organization whose shelf is open in the popup, or null for the account's
 *  own. Per account: switching accounts goes back to the personal shelf. */
const LINK_SHELF = storage.defineItem<string | null>("local:link.shelf", { fallback: null });
/** When the server was last asked about it, so opening the popup twenty times
 *  does not ask twenty times. */
const LINK_CHECKED = storage.defineItem<number | null>("session:link.checkedAt", {
    fallback: null
});
/** The last attempt to pair this connection with Polaris Desktop on the same
 *  computer (`lib/device-pairing`). */
const DEVICE_PAIRING = storage.defineItem<devicePairing.PairingMemory | null>(
    "local:link.devicePairing",
    {
        fallback: null
    }
);

const BLOCKED = storage.defineItem<string[]>(BLOCKED_HOSTS_KEY, { fallback: [] });
const DEVICE = storage.defineItem<string | null>("local:vault.device", { fallback: null });
/**
 * A published build newer than this one, once a check has found it.
 *
 * Local rather than session, and deliberately: it is a fact about what has been
 * released rather than a credential, and somebody who has not got round to
 * reloading the extension should still be told tomorrow.
 */
const UPDATE = storage.defineItem<update.UpdateNotice | null>("local:update.notice", {
    fallback: null
});
/** The newest version this Polaris last said is out, newer or not: what lets the
 *  popup say "up to date" only once somebody has actually answered. */
const LATEST = storage.defineItem<string | null>("local:update.latest", { fallback: null });
/** The version whose popup notice was dismissed: it is said once per version. */
const DISMISSED = storage.defineItem<string | null>("local:update.dismissed", { fallback: null });
/** When the last check nobody asked for went out, so a worker started many times
 *  an hour does not ask every time (`update.checkDue`). */
const CHECKED_AT = storage.defineItem<number | null>("local:update.checkedAt", { fallback: null });
/** When this running version first heard of a newer one (`update.effectiveKind`). */
const BEHIND = storage.defineItem<update.BehindSince | null>("local:update.behindSince", {
    fallback: null
});
/** A version as a dismissal names it: what the popup was shown, nothing longer. */
const VERSION_TEXT = z.string().min(1).max(64);
/**
 * A login somebody has just submitted on a page, waiting to be offered.
 *
 * Session storage rather than memory, for the reason the whole feature turns on:
 * submitting the form is usually a navigation, so the page that asked for this to
 * be held is gone by the time there is anything to show, and a manifest v3 worker
 * can be recycled in the gap. Both would take a plain variable with them, and the
 * offer would be one that appears on a fast site and not on a slow one.
 *
 * It holds a password in the clear, which is the honest cost of offering to save
 * one at all: it was typed into a page a moment ago and it is about to be
 * encrypted into the vault. So it is tied to the tab that produced it, it expires
 * on its own, and it goes when the vault locks - a locked vault cannot save it
 * anyway, and holding somebody's password past the lock they asked for is the one
 * thing this worker must not do.
 */
const CAPTURE = storage.defineItem<HeldCapture | null>("session:vault.capture", {
    fallback: null
});
/**
 * The login just filled into a tab whose code the next step will ask for - see
 * `lib/second-step.ts`. Session storage for the same reason as the capture: the
 * worker is recycled between the sign-in and the page that asks for the code.
 * An item id, never a secret.
 */
const SECOND_STEP = storage.defineItem<SecondStep | null>("session:vault.secondStep", {
    fallback: null
});
/**
 * The username typed on the first page of a sign-in that asks for it alone and
 * the password on the next. Without it, the login offered for saving on the
 * second page has no name. A username, never a password; tied to the tab - not
 * the site, since the password page is often on the account provider's own
 * domain - and gone after the same few minutes as a capture.
 */
const FIRST_STEP = storage.defineItem<{
    tabId: number;
    url: string;
    username: string;
    until: number;
} | null>("session:vault.firstStep", { fallback: null });
/**
 * A login submitted while the vault could not take it - locked, or this browser
 * not connected to one. Without it the sign-in passes in silence and the new
 * password is never saved, which is how a changed password goes missing. Held in
 * session memory for the tab and site it was typed on, for the same few minutes
 * as a capture, and dropped on an explicit lock, a sign-out or "Not now"; once
 * the vault opens it is weighed like any capture and offered as save or update.
 */
const LOCKED_CAPTURE = storage.defineItem<{
    tabId: number;
    url: string;
    username: string;
    password: string;
    newAccount: boolean;
    until: number;
} | null>("session:vault.captureWaiting", { fallback: null });
/**
 * A two-factor setup found on a page and not yet saved. It holds the key, so it
 * lives like a captured password: session memory, the tab and site it was found
 * on, a few minutes, gone on a lock or a sign-out.
 */
const TOTP_SETUP = storage.defineItem<{
    tabId: number;
    url: string;
    uri: string;
    until: number;
    dismissed: boolean;
} | null>("session:vault.totpSetup", { fallback: null });
/** The wrapped keys, kept so unlocking does not need the network. */
const WRAPPED = storage.defineItem<{ key: string; privateKey: string | null; kdf: unknown } | null>(
    "session:vault.wrapped",
    { fallback: null }
);
/**
 * A request waiting for somebody to approve it in the dashboard.
 *
 * Session storage, because it is a credential: whoever holds the code can collect
 * the approval. It lives there rather than in memory because a manifest v3 worker
 * is recycled whenever the browser feels like it, and a request that somebody has
 * gone to approve must survive that - otherwise the approval lands on a code
 * nothing is waiting on any more.
 *
 * The private half of the pair is the opposite: memory only, and losing it to a
 * recycle means the request simply cannot be collected. That is the correct
 * direction to fail in - key material at rest is the one thing this design will not
 * have - and the popup says so rather than leaving somebody waiting on a code that
 * can no longer be used.
 *
 * What became of it is kept here too, because the popup is not around to be told.
 * Opening the tab that approves a request is what closes the popup, so the answer
 * has to be waiting for whoever opens it next rather than delivered to whoever
 * asked.
 */
const WAITING = storage.defineItem<WaitingRequest | null>("session:vault.waiting", {
    fallback: null
});

/** Where the collection of an approval stands, as the worker's own loop left it. */
type AuthorizationState =
    | "pending"
    | "approved"
    | "denied"
    | "expired"
    | "lost"
    | "unreadable"
    /** Approved, and without the account credential this extension is now only
     *  useful with. Which of the reasons it was is not knowable from here: a
     *  Polaris too old to mint one, an account no longer allowed to use the
     *  vault, and a mint that simply failed all arrive as the same absent
     *  field - so what is said about it names the possibilities rather than
     *  picking one. */
    | "accountless";

/**
 * The tab an approval was opened in, and the one somebody was on before it.
 *
 * Kept with the request so the worker can close it once the answer is in: the
 * approval is a detour, and leaving somebody on a "you can close this page"
 * screen with the page they were signing in to one tab over is a step that
 * exists for nobody. Optional on the requests because one opened by an older
 * build of this worker carries neither.
 */
interface ApprovalTab {
    readonly tabId: number | null;
    readonly returnTo: number | null;
}

/** A request in flight, and what has become of it. */
interface WaitingRequest {
    readonly deviceCode: string;
    readonly userCode: string;
    /** How often to ask, as the server asked and `protocol` held it to a period
     *  this client will actually wait. */
    readonly pollMs: number;
    /** When the server stops answering for this code, as a moment. */
    readonly until: number;
    readonly state: AuthorizationState;
    readonly tab?: ApprovalTab;
}

/** The pair this extension generated for a request in flight. Memory only. */
let asking: { publicKey: string; privateKey: Uint8Array } | null = null;

/**
 * When the open vault locks itself, and how long it is given.
 *
 * The deadline is session storage beside the keys it guards, because it means
 * nothing once there is no open vault. The length is local: it is a preference
 * rather than a credential, and somebody who chose one minute still means it
 * tomorrow.
 */
/** A connection request in flight, and what became of it. Same shape as the
 *  vault's own, for the same reason: the popup does not outlive the tab. */
interface LinkWaiting {
    readonly deviceCode: string;
    readonly userCode: string;
    readonly pollMs: number;
    readonly until: number;
    readonly state: "pending" | "approved" | "denied" | "expired";
    readonly tab?: ApprovalTab;
}

const LINK_WAITING = storage.defineItem<LinkWaiting | null>("session:link.waiting", {
    fallback: null
});

/** The popup opened in a tab to unlock, and the tab somebody was on when it opened. */
const UNLOCK_TAB = storage.defineItem<ApprovalTab | null>("session:vault.unlockTab", {
    fallback: null
});

const LOCK_AT = storage.defineItem<number | null>("session:vault.lockAt", { fallback: null });
const TIMEOUT = storage.defineItem<number>("local:vault.timeoutMs", {
    fallback: DEFAULT_TIMEOUT_MS
});

/**
 * The open vault, or null - locking it here when its deadline has passed.
 *
 * Every path that reads a key goes through this rather than through the variable,
 * so there is one place that answers "is it open" and no route can forget to ask.
 * Checked here as well as on the alarm because the alarm is a period: between two
 * ticks the deadline can pass, and the answer to a request has to be the current
 * one rather than the one the last tick left behind.
 */
async function vault(): Promise<OpenVault | null> {
    if (!open) return null;
    // A vault is something a connected extension is let into, never the way in.
    // A browser still holding one from before connections existed keeps it in
    // memory, untouched, and gets it back the moment it connects - but nothing
    // is filled, listed or copied out of it until then.
    if ((await LINK_TOKEN.getValue()) === null) return null;
    // Nor for an account Polaris says may not use one. Every fill, list, copy,
    // save offer and badge count asks here, so this is the one line that keeps
    // a vault whose access was taken away from being used in the meantime.
    if (!(await LINK_VAULT.getValue())) return null;
    if (hasExpired(Date.now(), await LOCK_AT.getValue())) {
        open = null;
        // The submitted login goes with it. It is a password in the clear, held
        // only to be offered, and a vault that has locked itself cannot save it -
        // keeping it would be this worker holding a credential past the deadline
        // somebody set for exactly that.
        //
        // And the deadline goes too. It has done its job, and one left behind is
        // a lock waiting for the next key to arrive: it stays in session storage,
        // already past, and whatever opens the vault next is locked again by the
        // first question anybody asks.
        await Promise.all([
            TOTP_SETUP.setValue(null),
            CAPTURE.setValue(null),
            SECOND_STEP.setValue(null),
            FIRST_STEP.setValue(null),
            LOCK_AT.setValue(null)
        ]);
        return null;
    }
    return open;
}

/**
 * Push the deadline forward, because the vault has just been used.
 *
 * This is what makes it a timeout of disuse: somebody working through a list of
 * logins keeps moving it and is never interrupted, and a browser left alone on a
 * page stops moving it.
 */
async function touch(): Promise<void> {
    if (!open) return;
    await LOCK_AT.setValue(deadlineFrom(Date.now(), await TIMEOUT.getValue()));
}

/**
 * Drop the parked keys whose deadline has passed.
 *
 * `vault()` above does this for the account in front, on every use. A parked one
 * is used by nothing, so without a sweep its key sits in memory until somebody
 * happens to switch back to it. The switch already refuses a vault that aged out,
 * which makes this about retention rather than access - and retention is the half
 * that matters for a key nobody is going to be handed anyway.
 */
function sweepParkedVaults(now: number): void {
    for (const [id, held] of parkedVaults) {
        if (hasExpired(now, held.lockAt)) parkedVaults.delete(id);
    }
}

/**
 * The work that decides whose account this is, taken one piece at a time.
 *
 * Installing an account and replacing one are each several writes long with an
 * await between every pair, and they write the same small set of items - one
 * refresh token, one email, one set of ciphers, one key in memory. A message
 * handler is a task of its own, so left alone they interleave, and interleaved
 * they cross: an approval collected while somebody switches puts the approving
 * account's token in front of the account they switched to, and its items under
 * that account's name.
 *
 * Checking again on the way out cannot undo that - by then the token has been
 * written - so the check that an approval is still wanted has to hold for the
 * whole install rather than for the instant it was made. A turn is what makes it
 * hold: nothing that moves the account in front can land in the middle of one.
 *
 * Nothing queued here waits forever. Every request in `lib/protocol` carries its
 * own timeout, so the longest a switch sits behind a network call is that.
 */
let turn: Promise<unknown> = Promise.resolve();

function inTurn<T>(work: () => Promise<T>): Promise<T> {
    // Taken whether the piece before it kept or broke: one failure ends its own
    // work rather than wedging everything queued behind it.
    const mine = turn.then(work, work);
    turn = mine.catch(() => undefined);
    return mine;
}

/**
 * The two runtime hints below, neither of which the standard types know about.
 *
 * `brave` is Brave's own way of being asked, and it is the only way: Brave
 * deliberately reports itself as Chrome everywhere else, so a session list built
 * from the user agent cannot tell the two apart and is not supposed to be able to.
 */
interface BrowserHints {
    readonly brave?: { readonly isBrave?: () => Promise<boolean> };
    readonly userAgentData?: {
        readonly brands?: readonly { readonly brand: string }[];
        readonly platform?: string;
    };
}

/**
 * Which browser this actually is, spelled the way the dashboard spells it.
 *
 * The build target answers for three of them, because a Firefox build only ever
 * runs in Firefox. It does NOT answer for the rest: one chrome-target build runs
 * in Chrome, Brave, Vivaldi, Edge and Opera alike, which is why somebody running
 * Brave was shown "Chrome extension" in their own session list - the name was the
 * build, not the browser.
 *
 * Every check degrades to Chrome rather than failing. A browser that will not say
 * what it is still has a vault to sign in to, and the name is a label on a row.
 */
async function browserName(): Promise<string> {
    const target = import.meta.env.BROWSER;
    if (target === "firefox") return "Firefox";
    if (target === "safari") return "Safari";
    if (target === "opera") return "Opera";
    if (target === "edge") return "Edge";

    const hints = navigator as unknown as BrowserHints;
    try {
        if (await hints.brave?.isBrave?.()) return "Brave";
    } catch {
        // Brave's own check refusing to answer is not worth failing a sign-in for.
    }

    return chromiumBrowser(hints.userAgentData?.brands ?? [], navigator.userAgent);
}

/** Which system this is on, in the spelling the dashboard's marks match. */
function systemName(): string | null {
    const hints = navigator as unknown as BrowserHints;
    const stated: Record<string, string> = {
        windows: "Windows",
        macos: "macOS",
        linux: "Linux",
        android: "Android",
        ios: "iOS"
    };
    const platform = hints.userAgentData?.platform?.trim().toLowerCase();
    if (platform && stated[platform]) return stated[platform];

    // Android before Linux and the phones before macOS: each of those user agents
    // contains the other's word, so the looser test has to come second.
    const agent = navigator.userAgent;
    if (/windows/i.test(agent)) return "Windows";
    if (/iphone|ipad|ipod/i.test(agent)) return "iOS";
    if (/android/i.test(agent)) return "Android";
    if (/mac os x|macintosh/i.test(agent)) return "macOS";
    if (/linux|x11/i.test(agent)) return "Linux";
    return null;
}

/**
 * This browser, named so a session list is readable by the person who owns it.
 *
 * "Brave on Windows" rather than "Chrome extension". The word "extension" is
 * gone from the name on purpose: the dashboard already has a column saying what
 * kind of client a row is, and repeating it here left no room for the one thing
 * the name could say that nothing else knew - which browser it is.
 */
async function device(): Promise<{ identifier: string; name: string }> {
    let identifier = await DEVICE.getValue();
    if (!identifier) {
        identifier = crypto.randomUUID();
        await DEVICE.setValue(identifier);
    }
    const browser = await browserName();
    const system = systemName();
    return { identifier, name: system === null ? browser : `${browser} on ${system}` };
}

/**
 * When a refresh last could not reach Polaris, for the session in front - null
 * once one has. Session storage, beside the token it is about.
 */
const UNREACHABLE = storage.defineItem<number | null>("session:vault.unreachableSince", {
    fallback: null
});

/**
 * A live access token, refreshed when it is close to expiring.
 *
 * Null when there is none to be had. Only the server refusing the refresh
 * token ends the session; a refresh that never got an answer keeps it, marks
 * the vault unreachable, and is tried again on the next request and by the
 * minute alarm.
 */
async function token(base: string): Promise<string | null> {
    const held = await ACCESS.getValue();
    if (held && held.expiresAt > Date.now()) return held.token;

    const refreshToken = await REFRESH.getValue();
    if (!refreshToken) return null;
    if (refreshing?.spends !== refreshToken) {
        const answer = renew(base, refreshToken);
        refreshing = { spends: refreshToken, answer };
        answer.catch(() => {
            if (refreshing?.answer === answer) refreshing = null;
        });
    }
    return refreshing.answer;
}

/**
 * The last refresh asked for, and the refresh token it spends. The server
 * rotates refresh tokens, so every caller that read the same one shares this
 * answer, even one that arrives after it: asking again would present a token
 * already spent and be refused, which ends the session.
 */
let refreshing: { readonly spends: string; readonly answer: Promise<string | null> } | null = null;

async function renew(base: string, refreshToken: string): Promise<string | null> {
    const outcome = await protocol.refresh(base, refreshToken, (await device()).name);
    if (outcome.kind === "rejected") {
        // The server rotates refresh tokens, so a refusal is the end of this
        // session rather than something to retry: whatever we hold is spent.
        await Promise.all([
            REFRESH.setValue(null),
            ACCESS.setValue(null),
            UNREACHABLE.setValue(null)
        ]);
        return null;
    }
    if (outcome.kind === "unreachable") {
        // Kept: the server did not say the session is over, only that it could
        // not be asked. The time of the first failure is kept, not the latest.
        if (refreshing?.spends === refreshToken) refreshing = null;
        if ((await UNREACHABLE.getValue()) === null) await UNREACHABLE.setValue(Date.now());
        return null;
    }
    await Promise.all([remember(outcome.token), UNREACHABLE.setValue(null)]);
    return outcome.token.accessToken;
}

/** The refusal for a write that found no live token: signed out, or only out of
 *  reach - which the vault survives, so it is not told to sign in again. */
async function noToken(): Promise<messages.Reply> {
    return {
        ok: false,
        error: await say(
            (await REFRESH.getValue()) ? "errors.vaultUnreachable" : "errors.serverSilentSignIn"
        )
    };
}

async function remember(issued: protocol.VaultToken): Promise<void> {
    await Promise.all([
        REFRESH.setValue(issued.refreshToken),
        ACCESS.setValue({ token: issued.accessToken, expiresAt: issued.expiresAt }),
        WRAPPED.setValue({ key: issued.key, privateKey: issued.privateKey, kdf: issued.kdf })
    ]);
}

/**
 * Every other vault's key, unwrapped with this account's private half.
 *
 * Read from whatever the last sync left, and so worked out again whenever that
 * changes rather than once while unlocking. A vault opened before any sync has
 * landed - signing in against a server that was briefly unreachable, which
 * unlocks anyway because the password is in hand - has no profile to read, and
 * held once it would stay empty for the session: every shared item silently
 * undecryptable, with nothing on screen saying why.
 *
 * A vault whose key will not open is skipped rather than fatal: it means
 * somebody has not been let in yet.
 */
async function organizationKeys(key: SymmetricKey): Promise<Map<string, SymmetricKey>> {
    const organizations = new Map<string, SymmetricKey>();
    const [wrapped, held] = await Promise.all([WRAPPED.getValue(), CIPHERS.getValue()]);
    if (!wrapped?.privateKey || !held) return organizations;

    const pkcs8 = await decryptBytes(wrapped.privateKey, key);
    if (!pkcs8) return organizations;
    const profile = held.profile as { organizations?: { id?: unknown; key?: unknown }[] };
    for (const organization of profile.organizations ?? []) {
        if (typeof organization.id !== "string" || typeof organization.key !== "string") continue;
        const orgKey = await decryptRsa(organization.key, pkcs8);
        if (orgKey && orgKey.length === 64) {
            organizations.set(organization.id, symmetricKeyFromBytes(orgKey));
        }
    }
    return organizations;
}

/**
 * Open the vault with the master password.
 *
 * The password is turned into a key here and dropped; what is kept is what it
 * unwrapped. Nothing derived from it is written anywhere, which is why this has
 * to be asked again after the browser - or the worker - has been away.
 *
 * What it answers with is why, not whether: see `lib/unlock`. A refusal that
 * cannot tell a wrong password from an extension that will not run the
 * derivation is one the reader can only read as their own mistake.
 */
async function unlock(password: string): Promise<UnlockOutcome> {
    const [held, wrapped] = await Promise.all([EMAIL.getValue(), WRAPPED.getValue()]);
    // A vault this browser was let into by approval typed no address, and the master
    // password cannot be stretched without one - it is the salt. Fetched from the
    // profile rather than refused, because what a refusal looks like on screen is a
    // locked vault telling somebody their correct password is wrong, with no way
    // back but signing out.
    let email = held;
    if (!email && wrapped) {
        await sync(true);
        email = await EMAIL.getValue();
    }

    const outcome = await openVault(password, email, wrapped);
    if (!outcome.ok) return outcome;
    await hold(outcome.key);
    return outcome;
}

/**
 * Hold an opened vault, with a deadline of its own.
 *
 * The one way a key becomes the open vault, for the password and the approval
 * alike. There were two, and only the approval's armed a deadline: the password's
 * set the key and kept whatever `LOCK_AT` held - which, for a vault that had locked
 * itself, was the deadline that locked it, already past. The same answer then
 * asked `vault()` whether it was open, and `vault()` found that deadline and locked
 * it again. The popup was told the unlock worked and drew the locked screen, with
 * no error: a correct master password, taken and silently thrown away, while
 * "Let me in from Polaris" worked every time.
 */
async function hold(key: SymmetricKey): Promise<void> {
    open = { key, organizations: await organizationKeys(key) };
    await LOCK_AT.setValue(deadlineFrom(Date.now(), await TIMEOUT.getValue()));
}

/**
 * Open the vault with the key itself, rather than with a password.
 *
 * For the approval flow: a browser that is already inside the vault sealed the key
 * to this extension's public half, so what arrives here is the 64 bytes rather than
 * something to derive them from. Nothing else differs - the same key, the same
 * other-vault keys read off the same sync, the same deadline - which is why this
 * ends in `hold`, as `unlock` does, rather than being a second way of being open.
 */
async function openWithKey(raw: Uint8Array): Promise<boolean> {
    if (raw.length !== 64) return false;
    await hold(symmetricKeyFromBytes(raw));
    return true;
}

/**
 * How long a request is given when the server did not say when it runs out.
 *
 * A bound rather than a copy of the server's own limit: what this is for is making
 * sure a loop polling an address that has stopped answering ends by itself.
 */
const AUTHORIZATION_FALLBACK_MS = 5 * 60 * 1000;

/** When a request stops being answerable, from what the server said about it. */
function readExpiry(expiresAt: string): number {
    const moment = Date.parse(expiresAt);
    return Number.isFinite(moment) ? moment : Date.now() + AUTHORIZATION_FALLBACK_MS;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The collection running right now, so one request is never polled twice over. */
let collecting: Promise<void> | null = null;

/**
 * Start collecting the approval, if nothing is collecting it already.
 *
 * Started from the request that opens one, and again from the alarm, which is what
 * makes a worker that came back mid-wait finish the request instead of leaving a
 * code somebody is approving with nothing on this side listening for it.
 */
function startCollecting(): void {
    if (collecting) return;
    collecting = collect().finally(() => {
        collecting = null;
    });
}

/** Leave the request where the popup will find out what happened to it. */
async function settle(waiting: WaitingRequest, state: AuthorizationState): Promise<void> {
    await WAITING.setValue({ ...waiting, state });
    // Yes and no were both said in that tab, so it has nothing left to show. The
    // other endings are this browser's to explain, and the tab stays for them.
    if (state === "approved" || state === "denied") await closeApproval(waiting.tab);
}

/**
 * Open the page that decides on a request, remembering where somebody was.
 *
 * `reuse` is a tab already showing an approval - the connection's, which goes
 * straight on to the vault's - so one detour is one tab rather than two.
 */
async function openApproval(url: string, reuse: ApprovalTab | null = null): Promise<ApprovalTab> {
    if (reuse?.tabId != null) {
        const moved = await browser.tabs.update(reuse.tabId, { url }).catch(() => null);
        if (moved) return reuse;
    }
    // Where somebody was is a nicety: not knowing it must not stop the approval.
    const [from] = await browser.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    const opened = await browser.tabs.create({
        url,
        ...(from?.id !== undefined ? { openerTabId: from.id } : {})
    });
    return { tabId: opened.id ?? null, returnTo: from?.id ?? null };
}

/**
 * Close an approval's tab and put somebody back where they were.
 *
 * Only while that tab is still on this Polaris: one somebody has since taken
 * somewhere else is theirs now, and closing it would lose whatever they went to.
 * The tab they came from is brought back only when the closed one was in front,
 * so an approval answered in the background does not pull focus.
 */
async function closeApproval(held: ApprovalTab | undefined): Promise<void> {
    if (held?.tabId == null) return;
    const [tab, origin] = await Promise.all([
        browser.tabs.get(held.tabId).catch(() => null),
        currentOrigin()
    ]);
    if (!tab?.url || !origin || originOfPage(tab.url) !== origin) return;
    await browser.tabs.remove(held.tabId).catch(() => undefined);
    if (tab.active && held.returnTo !== null) {
        await browser.tabs.update(held.returnTo, { active: true }).catch(() => undefined);
    }
}

/**
 * Give up on the request in flight, key material included.
 *
 * Every way of walking away from an approval ends here, because the two halves of
 * abandoning one are easy to do singly and wrong apart. Forgetting the request
 * without zeroing the private half leaves live key bytes with nothing referring to
 * them; zeroing without forgetting leaves the loop polling a code it could no
 * longer open the answer to.
 *
 * What makes this more than tidiness is that the request is tied to whichever
 * account was in front when it was opened, and nothing in the answer says so. An
 * approval collected after the account changed is spent on the wrong one: the token
 * that comes back is written over the incoming account's, and the key that comes
 * back is opened as though it were theirs. So leaving an account is abandoning its
 * pending request, in the same breath, every time.
 */
async function abandonRequest(): Promise<void> {
    asking?.privateKey.fill(0);
    asking = null;
    await WAITING.setValue(null);
}

/**
 * Wait for somebody to approve the request, here in the worker.
 *
 * Here rather than in the popup, and that is the whole point of this function: the
 * request is opened by pressing a button in the popup, and the last thing that
 * handler does is open a tab on the dashboard - which moves the focus, which tears
 * the popup down, along with any timer it was holding. A poll that lived there
 * stopped at the exact moment somebody went off to say yes, so the approval was
 * never collected and pressing the button again only orphaned the first request.
 *
 * It ends in every direction. Approved opens the vault; denied and expired are the
 * server's own answers; a recycled worker has no private half left and so reports
 * the request lost; and an address that has stopped answering runs out with the
 * request rather than polling forever.
 */
async function collect(): Promise<void> {
    for (;;) {
        const waiting = await WAITING.getValue();
        if (!waiting || waiting.state !== "pending") return;
        // The private half is memory only, so a worker that was recycled cannot
        // open what an approval would carry. Said plainly rather than waited on.
        if (!asking) return settle(waiting, "lost");
        if (Date.now() >= waiting.until) return settle(waiting, "expired");

        await sleep(waiting.pollMs);

        // Read again after the wait: the popup may have canceled it, or asked for
        // another, and this must not answer for a code nothing is waiting on.
        const still = await WAITING.getValue();
        if (!still || still.state !== "pending" || still.deviceCode !== waiting.deviceCode) return;

        const origin = await currentOrigin();
        if (!origin) return settle(still, "expired");
        const claim = await protocol.claimAuthorization(vaultBase(origin), still.deviceCode);
        // Nothing at all is a server that could not be reached, or would not answer
        // this poll: the request is still alive server-side, so this keeps waiting.
        if (!claim || claim.status === "pending") continue;
        if (claim.status !== "approved") return settle(still, claim.status);

        if (!asking) return settle(still, "lost");
        const privateKey = asking.privateKey;
        asking = null;
        const raw = await decryptRsa(claim.wrappedKey, privateKey);
        privateKey.fill(0);

        /*
         * Still wanted? Asked here, after the decrypt and before anything at all
         * is written - and asked inside a turn, so that the answer is still true
         * by the time the last of these writes lands.
         *
         * `asking` was nulled three lines up, which is what abandoning a request
         * looks for - so an account switch landing anywhere in that decrypt finds
         * nothing to abandon and this loop would carry on regardless. What it
         * would then do is the damage: `openWithKey` puts the approving account's
         * vault key in front of whoever is there now, and `remember` writes that
         * account's token over theirs. The same gap let `settle` below resurrect
         * a request record that had already been cleared, so the account somebody
         * switched INTO reported losing a request it never made.
         *
         * Reading the record is what says whether this is still wanted, but a
         * read alone only answers for the instant it was made: the install that
         * follows is four more awaits long, and a switch landing in any of them
         * lands on an account half replaced. So the read and everything it
         * licenses happen in one turn, which a switch cannot interleave with.
         *
         * Settling is inside it for the same reason. Written after the turn, a
         * state here would put back a record the switch had just cleared, which
         * is the resurrection above by another route.
         */
        await inTurn(async () => {
            const wanted = await WAITING.getValue();
            if (!wanted || wanted.deviceCode !== still.deviceCode) return;

            // First, because it is the one refusal that costs nothing: signing in
            // to the account is the way in here and the vault is what is behind
            // it, so an approval carrying only the vault is one this extension
            // cannot use. Kept, it would be a session the popup refuses to go
            // anywhere from and that asking again cannot mend, since the same
            // half of a sign-in comes back every time. Refused before the vault
            // is opened or a token written, it leaves whatever was already here
            // untouched.
            if (!claim.accountKey) {
                await settle(still, "accountless");
                return;
            }

            if (!raw || !(await openWithKey(raw))) {
                // Approved, and unreadable. Nothing is kept: a session that cannot
                // decrypt anything is worse than none, because it looks signed in.
                await settle(still, "unreadable");
                return;
            }

            await remember(claim.token);
            await ACCOUNT_KEY.setValue(claim.accountKey);
            // The address this vault belongs to arrives with the profile, and the sync
            // below is what records it. Nothing was typed on this way in, and `unlock`
            // cannot stretch a master password without it.
            await sync(true);
            // The sync is what names this account, so only now can it be told from the
            // rows in the list - one of which may be this same account, parked before
            // the approval and holding a token this one has just replaced.
            await dropParked(accounts.accountId(origin, await EMAIL.getValue()));
            await badge();
            await settle(still, "approved");
        });
        return;
    }
}

/**
 * How often the server is asked whether this connection still stands.
 *
 * It is the only way a browser finds out that somebody ended it - there is no
 * push - so it has to be often enough that "disconnect" means something in
 * minutes rather than whenever the extension next happened to sync, and slow
 * enough that a browser left open all day is not a poll every few seconds.
 */
const LINK_CHECK_MINUTES = 15;

/** And the shortest gap between two checks made because somebody opened the
 *  popup, which is a thing people do far more often than that. */
const LINK_CHECK_FLOOR_MS = 60_000;

/** The gap a popup's own check keeps, so a popup opened again and again does
 *  not ask each time while still finding out about access taken away. */
const LINK_RECHECK_FLOOR_MS = 5_000;

/**
 * Forget the connection in front, without touching the vault it was for.
 *
 * On its own this is only used where the account in front is changing hands -
 * the connection belongs to the account, so a slot being emptied for another one
 * must not leave the previous account's token in it to be sent as the next
 * account's proof. Ending a connection is `dropLink`, which takes the vault too.
 */
async function forgetLink(): Promise<void> {
    await Promise.all([
        LINK_TOKEN.setValue(null),
        LINK_ACCOUNT.setValue(null),
        LINK_VAULT.setValue(true),
        LINK_POLAR.setValue(true),
        LINK_CHECKED.setValue(null),
        LINK_WAITING.setValue(null),
        LINK_ORGS.setValue([]),
        LINK_FACES.setValue({ self: null, orgs: {} }),
        LINK_SHELF.setValue(null),
        // No account, so the browser's own language until another connects.
        ACCOUNT_LOCALE.setValue(null),
        forgetPolarCopies()
    ]);
    await retitleMenus();
}

/** Polar's offline copies of the chats and its drafts, which are the account's. */
async function forgetPolarCopies(): Promise<void> {
    const held = await browser.storage.local.get(null);
    const keys = Object.keys(held).filter(polarOffline.isOfflineKey);
    if (keys.length) await browser.storage.local.remove(keys);
}

/** Throw away everything this browser holds for the connection in front.
 *
 * The vault goes with it. A connection that has been ended must not leave an
 * open vault behind it in a browser somebody thought they had cut off, and the
 * server has already revoked that vault's tokens by the time this runs. The
 * other accounts are left alone, and that is not an omission: each holds a
 * connection of its own, listed and ended separately on Polaris, and ending one
 * account's is not a statement about anybody else's. The address stays, so the
 * popup lands on "connect this browser" rather than asking which Polaris this is
 * all over again. */
async function dropLink(): Promise<void> {
    await inTurn(async () => {
        const leaving = await activeAccount();
        if (leaving) parkedVaults.delete(leaving.id);
        await clearActive();
        await forgetLink();
        await badge();
    });
}

/**
 * Lock the vault of an account Polaris has just said may not use one.
 *
 * The connection stays - the account is still signed in to this browser, and
 * Polar, the VPN and the rest are still its - but the keys go, and so does any
 * login held to be offered for saving: neither has anywhere to go any more. A
 * vault given back is unlocked again the usual way.
 */
async function closeForbiddenVault(): Promise<void> {
    await inTurn(async () => {
        if (await LINK_VAULT.getValue()) return;
        open = null;
        await Promise.all([
            TOTP_SETUP.setValue(null),
            CAPTURE.setValue(null),
            SECOND_STEP.setValue(null),
            FIRST_STEP.setValue(null),
            LOCK_AT.setValue(null)
        ]);
    });
    await badge();
}

/**
 * Ask the server where this connection stands, and act on the answer.
 *
 * Only three answers are possible and each is acted on differently: still
 * connected updates what the popup says about the account, `ended` drops
 * everything, and an unreachable server changes nothing at all - a Polaris
 * somebody is behind a tunnel from is not a connection that was revoked.
 */
/**
 * Pair this connection with Polaris Desktop when it is due - once it pairs,
 * never again for this connection. Quiet whatever happens: no desktop app, an
 * old server or a refusal just leaves the sessions screen as it was.
 */
async function pairWithDesktopIfDue(
    origin: string,
    token: string,
    accountId: string
): Promise<void> {
    const connection = `${origin} ${accountId}`;
    const now = Date.now();
    if (!devicePairing.pairingDue(await DEVICE_PAIRING.getValue(), connection, now)) return;
    const runtime = browser.runtime as typeof browser.runtime & {
        sendNativeMessage?: (host: string, message: unknown) => Promise<unknown>;
    };
    const outcome = await devicePairing
        .pairWithDesktop(origin, token, {
            fetch: (input, init) => fetch(input, init),
            sendNative:
                typeof runtime.sendNativeMessage === "function"
                    ? (host, message) => runtime.sendNativeMessage!(host, message)
                    : null,
            runtimeId: browser.runtime.id ?? null
        })
        .catch((): devicePairing.PairingOutcome => "failed");
    await DEVICE_PAIRING.setValue(devicePairing.rememberPairing(connection, outcome, now));
}

async function refreshLink(force = false, floorMs = LINK_CHECK_FLOOR_MS): Promise<void> {
    const [origin, token, checkedAt] = await Promise.all([
        reachOrigin(),
        LINK_TOKEN.getValue(),
        LINK_CHECKED.getValue()
    ]);
    if (!origin || !token) return;
    const age = checkedAt === null ? Infinity : Date.now() - checkedAt;
    if (!force && age < floorMs) return;
    const faces = force || age >= LINK_CHECK_FLOOR_MS;
    const state = await link.checkLink(origin, token);
    if (state === null) return;
    if (state === "ended") {
        await dropLink();
        return;
    }
    void pairWithDesktopIfDue(origin, token, state.account.id);
    const [held, shelf, spoken] = await Promise.all([
        LINK_FACES.getValue(),
        LINK_SHELF.getValue(),
        ACCOUNT_LOCALE.getValue()
    ]);
    // Every face at once, and each one kept as it was when its answer is "could
    // not find out" - a slow server should not turn a photo back into initials.
    // A popup's quick check reads only the access and leaves the faces held.
    const [self, ...orgFaces] = faces
        ? await Promise.all([
              link.fetchFace(origin, token, null),
              ...state.organizations.map((org) => link.fetchFace(origin, token, org.id))
          ])
        : [undefined, ...state.organizations.map(() => undefined)];
    const orgs: Record<string, string | null> = {};
    state.organizations.forEach((org, index) => {
        const found = orgFaces[index];
        orgs[org.id] = found === undefined ? (held.orgs[org.id] ?? null) : found;
    });
    await Promise.all([
        LINK_ACCOUNT.setValue({
            id: state.account.id,
            name: state.account.name || null,
            email: state.account.email
        }),
        LINK_VAULT.setValue(state.vault),
        LINK_POLAR.setValue(state.polar),
        LINK_ORGS.setValue([...state.organizations]),
        LINK_FACES.setValue({ self: self === undefined ? held.self : self, orgs }),
        // A shelf the account has since left goes back to its own.
        shelf !== null && !state.organizations.some((org) => org.id === shelf)
            ? LINK_SHELF.setValue(null)
            : Promise.resolve(),
        LINK_CHECKED.setValue(Date.now()),
        // The account's language, which every screen of the extension speaks.
        ACCOUNT_LOCALE.setValue(state.locale)
    ]);
    if (state.locale !== spoken) await retitleMenus();
}

/** The check a popup asked for, while it runs, and the floor it was asked with:
 *  a popup opening twice in a row, or its plain status and its checked one, ask
 *  the server once. */
let checkingLink: { readonly floorMs: number; readonly done: Promise<void> } | null = null;

/** Ask the server unless it was asked within `floorMs`, sharing a check in flight.
 *  A check in flight under a looser floor may have asked nothing, so a stricter
 *  one waits for it and then decides for itself. */
function checkLinkNow(floorMs = LINK_RECHECK_FLOOR_MS): Promise<void> {
    if (checkingLink && checkingLink.floorMs <= floorMs) return checkingLink.done;
    const before = checkingLink?.done ?? Promise.resolve();
    const done: Promise<void> = before
        .then(() => refreshLink(false, floorMs))
        .catch(() => undefined)
        .finally(() => {
            if (checkingLink?.done === done) checkingLink = null;
        });
    checkingLink = { floorMs, done };
    return done;
}

/** The collection running right now, so one request is never polled twice over. */
let linking: Promise<void> | null = null;

function startLinking(): void {
    if (linking) return;
    linking = collectLink().finally(() => {
        linking = null;
    });
}

/**
 * Wait for somebody to approve the connection, here in the worker.
 *
 * Here rather than in the popup, for the reason the vault's own collection is:
 * the last thing the button does is open a tab, which tears the popup down along
 * with any timer it was holding.
 */
async function collectLink(): Promise<void> {
    for (;;) {
        const waiting = await LINK_WAITING.getValue();
        if (!waiting || waiting.state !== "pending") return;
        if (Date.now() >= waiting.until) {
            await LINK_WAITING.setValue({ ...waiting, state: "expired" });
            return;
        }

        await sleep(waiting.pollMs);

        const still = await LINK_WAITING.getValue();
        if (!still || still.state !== "pending" || still.deviceCode !== waiting.deviceCode) return;

        const origin = await currentOrigin();
        if (!origin) {
            await LINK_WAITING.setValue({ ...still, state: "expired" });
            return;
        }
        const claim = await link.claimLink(origin, still.deviceCode);
        // Nothing at all is a server that could not be reached: the request is
        // still alive on its side, so this keeps waiting.
        if (!claim || claim.status === "pending") continue;
        if (claim.status !== "approved") {
            await LINK_WAITING.setValue({ ...still, state: claim.status });
            if (claim.status === "denied") await closeApproval(still.tab);
            return;
        }

        await Promise.all([
            LINK_TOKEN.setValue(claim.token),
            LINK_ACCOUNT.setValue({
                id: claim.account.id,
                name: claim.account.name || null,
                email: claim.account.email
            }),
            LINK_CHECKED.setValue(Date.now())
        ]);
        // What the connection reaches, asked once now so the popup knows whether
        // to offer a vault at all rather than finding out on the refusal.
        await refreshLink(true);
        // Polaris keeps one connection per account and install, so approving this
        // replaced whatever token a parked row for the same account was holding.
        // That row is dropped rather than left to be switched back to: its token
        // is spent, and the first check after the switch would read the refusal as
        // a disconnection and close its vault.
        await inTurn(() => dropParked(accounts.accountId(origin, claim.account.email)));
        // Connecting is the first half of what somebody came for, and the vault
        // is the second. Where the account may use one and this browser is not
        // in it yet, its approval opens in the same tab straight away - one
        // detour, rather than a tab, a trip back to the popup and a second tab.
        // Otherwise the tab has done its job.
        const [canVault, inVault] = await Promise.all([LINK_VAULT.getValue(), REFRESH.getValue()]);
        const chained =
            canVault && inVault === null && still.tab?.tabId != null
                ? await requestVault(origin, claim.token, still.tab).catch(() => null)
                : null;
        await LINK_WAITING.setValue({ ...still, state: "approved" });
        if (!chained?.ok) await closeApproval(still.tab);
        return;
    }
}

/**
 * Ask Polaris to let this browser into the vault, and open the page that decides.
 *
 * `reuse` is the connection's approval tab when this follows straight on from
 * it, so the vault's page opens there rather than in a second tab.
 */
async function requestVault(
    origin: string,
    connection: string,
    reuse: ApprovalTab | null = null
): Promise<messages.Reply> {
    // A pair for this one exchange. The public half goes to the server; the
    // private half stays here and is the only thing that can open what comes
    // back.
    const pair = await generateRsaKeyPair();
    const opened = await protocol.openAuthorization(vaultBase(origin), {
        publicKey: pair.publicKey,
        device: await device(),
        extensionToken: connection
    });
    if (!opened) return { ok: false, error: await say("errors.serverSilent") };

    // Whatever pair this replaces is unreachable the moment it is overwritten, so
    // its private half is zeroed first rather than left in memory with nothing
    // referring to it - which is the care the collecting takes on both of its own
    // paths.
    asking?.privateKey.fill(0);
    asking = { publicKey: pair.publicKey, privateKey: pair.privateKey };
    await WAITING.setValue({
        deviceCode: opened.deviceCode,
        userCode: opened.userCode,
        pollMs: opened.pollMs,
        until: readExpiry(opened.expiresAt),
        state: "pending"
    });
    // Waited on here, before the tab exists. Opening it is what closes the popup,
    // so this worker is the only thing that can still be listening by the time
    // somebody presses yes.
    startCollecting();
    // Opened here rather than left to the popup: a popup is torn down the moment
    // it loses focus, which is exactly what opening a tab does to it.
    const tab = await openApproval(
        `${origin}/vault/authorize?code=${encodeURIComponent(opened.userCode)}`,
        reuse
    );
    // Written back only onto the same request: somebody canceling in the
    // meantime has already moved it on.
    const held = await WAITING.getValue();
    if (held?.deviceCode === opened.deviceCode) await WAITING.setValue({ ...held, tab });
    return { ok: true, waiting: "pending", userCode: opened.userCode, pollMs: opened.pollMs };
}

/** Which key opens this item: its vault's, or the account's own. */
function keyFor(cipher: Record<string, unknown>): SymmetricKey | null {
    if (!open) return null;
    const organizationId = cipher["organizationId"];
    if (typeof organizationId === "string") return open.organizations.get(organizationId) ?? null;
    return open.key;
}

/** One login, decrypted only as far as a caller asked for. */
interface Login {
    readonly id: string;
    readonly name: string;
    readonly username: string | null;
    /** The login's email, apart from its username: the custom field Polaris
     *  keeps it in (`EMAIL_FIELD`), or null. */
    readonly email: string | null;
    readonly password: string | null;
    readonly totp: string | null;
    readonly uris: readonly { uri: string; match: UriMatch | null }[];
    /** Which vault it belongs to, or null for this account's own. Carried so the
     *  list can say which of two identical logins is which - see `vaultNames`. */
    readonly organizationId: string | null;
}

/**
 * What each vault is called, by the id its items carry.
 *
 * Read straight off the last sync's profile and never decrypted, because a
 * vault's name is not a secret and does not arrive as one: the server sends it
 * in plain text so a client can name a vault before it can open it.
 *
 * Separate from `organizationKeys` on purpose. That one needs the account's
 * private key and runs on unlock; this needs nothing and is wanted on every
 * listing, including for a vault whose key would not unwrap - which is somebody
 * who has been invited and not yet let in, and whose rows should still say where
 * they came from.
 */
async function vaultNames(): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const held = await CIPHERS.getValue();
    if (!held) return names;
    const profile = held.profile as { organizations?: { id?: unknown; name?: unknown }[] };
    for (const organization of profile.organizations ?? []) {
        if (typeof organization.id !== "string") continue;
        if (typeof organization.name !== "string" || organization.name === "") continue;
        names.set(organization.id, organization.name);
    }
    return names;
}

/** The login type, as the wire numbers it. */
const CIPHER_LOGIN = 1;

async function readLogin(cipher: Record<string, unknown>): Promise<Login | null> {
    if (Number(cipher["type"]) !== CIPHER_LOGIN) return null;
    const key = keyFor(cipher);
    if (!key) return null;
    const id = cipher["id"];
    if (typeof id !== "string") return null;

    const login = (cipher["login"] ?? {}) as Record<string, unknown>;
    const say = async (value: unknown): Promise<string | null> =>
        typeof value === "string" && value !== "" ? await decrypt(value, key) : null;

    const uris: { uri: string; match: UriMatch | null }[] = [];
    for (const entry of (login["uris"] as Record<string, unknown>[] | undefined) ?? []) {
        const uri = await say(entry["uri"]);
        if (uri) uris.push({ uri, match: readUriMatch(entry["match"]) });
    }

    // The email is a custom field, and every field name is encrypted: the one
    // that opens to `EMAIL_FIELD` is it.
    let email: string | null = null;
    for (const field of (cipher["fields"] as Record<string, unknown>[] | null | undefined) ?? []) {
        if ((await say(field["name"])) !== EMAIL_FIELD) continue;
        email = await say(field["value"]);
        break;
    }

    return {
        id,
        name: (await say(cipher["name"])) ?? "Untitled",
        username: await say(login["username"]),
        email,
        password: await say(login["password"]),
        totp: await say(login["totp"]),
        uris,
        // Already read a few lines up to choose the key this was decrypted with;
        // kept here so the list can say which vault a row came out of.
        organizationId:
            typeof cipher["organizationId"] === "string" ? cipher["organizationId"] : null
    };
}

/** The custom fields an identity's personal details are kept in. */
const PERSON_FIELD_NAMES = new Set<string>([
    ...Object.values(PERSON_FIELDS),
    ...Object.values(ADDRESS_FIELDS)
]);

/** The identity type, as the wire numbers it. */
const CIPHER_IDENTITY = 4;

/** One identity, opened whole. Only ever for the sign-up menu, which shows a
 *  name and a line of each and hands the rest to a page only once picked. */
async function readIdentity(
    cipher: Record<string, unknown>
): Promise<identity.OpenIdentity | null> {
    if (Number(cipher["type"]) !== CIPHER_IDENTITY || cipher["deletedDate"]) return null;
    const key = keyFor(cipher);
    const id = cipher["id"];
    if (!key || typeof id !== "string") return null;
    const held = (cipher["identity"] ?? {}) as Record<string, unknown>;
    const say = async (value: unknown): Promise<string> =>
        typeof value === "string" && value !== "" ? ((await decrypt(value, key)) ?? "") : "";
    const values = identity.blankIdentity();
    for (const field of identity.IDENTITY_KEYS) values[field] = (await say(held[field])).trim();
    // The personal details live in custom fields with agreed names.
    const custom: Array<{ name: string; value: string }> = [];
    for (const field of Array.isArray(cipher["fields"]) ? (cipher["fields"] as unknown[]) : []) {
        const one = (field ?? {}) as Record<string, unknown>;
        const name = await say(one["name"]);
        if (PERSON_FIELD_NAMES.has(name) || isContactField(name)) {
            custom.push({ name, value: await say(one["value"]) });
        }
    }
    Object.assign(values, readPerson(custom));
    // The street in its parts, read off the line where they were never stored.
    Object.assign(values, streetParts(readAddress(custom), values.address1, values.country));
    const extras = readContacts(custom);
    return {
        id,
        name: (await say(cipher["name"])) || "Untitled",
        organizationId:
            typeof cipher["organizationId"] === "string" ? cipher["organizationId"] : null,
        isDefault: cipher["defaultIdentity"] === true,
        values: { ...values, otherEmails: extras.emails, otherPhones: extras.phones }
    };
}

/** The identities the open shelf shows, decrypted, best first. */
async function shelfIdentities(): Promise<identity.OpenIdentity[]> {
    const [held, opened, shelf, orgs] = await Promise.all([
        CIPHERS.getValue(),
        vault(),
        LINK_SHELF.getValue(),
        LINK_ORGS.getValue()
    ]);
    if (!held || !opened) return [];
    const found: identity.OpenIdentity[] = [];
    for (const cipher of held.ciphers) {
        const one = await readIdentity(cipher);
        if (one) found.push(one);
    }
    return identity.shelfIdentities(found, shelf, orgs);
}

/** The account this extension is signed in as, as an identity to fill with. */
async function ownIdentity(): Promise<messages.IdentityValues | null> {
    const account = await readAccount();
    const email = account?.email ?? (await EMAIL.getValue());
    return identity.accountIdentity({
        name: account?.name ?? null,
        email: email ?? null,
        firstName: account?.firstName ?? null,
        lastName: account?.lastName ?? null
    });
}

/** Every login this account can open, decrypted. */
async function logins(): Promise<Login[]> {
    const [held, opened] = await Promise.all([CIPHERS.getValue(), vault()]);
    if (!held || !opened) return [];
    const found: Login[] = [];
    for (const cipher of held.ciphers) {
        if (cipher["deletedDate"]) continue;
        const login = await readLogin(cipher);
        if (login) found.push(login);
    }
    return found;
}

/**
 * The logins saved for a page, best first.
 *
 * Matching is `@polaris/core`'s, the same function the Polaris screens use, so a
 * URI that matches in the dashboard matches here. `never` is honored and the two
 * dangerous strategies are not offered by this client at all - a stored regular
 * expression that matches more than its author expected hands a password to a
 * site that only had to put the right word in its query string.
 */
async function forUrl(url: string): Promise<Login[]> {
    // Before anything is matched or counted: a site somebody has shut this out of
    // produces no suggestions, no badge and nothing to fill, which is the whole
    // point of having said so.
    if (isBlockedHost(await BLOCKED.getValue(), url)) return [];
    return rankForPage(await logins(), url);
}

/**
 * The site in front of somebody, and whether they have shut this out of it.
 *
 * `where` is the page that asked, when a page is what asked. The popup has no
 * address of its own and means the tab in front of it; the inline script means
 * the page it is running inside, which is not always that tab - a background tab
 * finishing a sign-in is still entitled to a true answer about itself.
 */
async function blockedHere(where?: string): Promise<{ host: string | null; blocked: boolean }> {
    const url =
        where ?? (await browser.tabs.query({ active: true, currentWindow: true }))[0]?.url ?? "";
    if (!/^https?:/i.test(url)) return { host: null, blocked: false };
    return { host: hostOf(url), blocked: isBlockedHost(await BLOCKED.getValue(), url) };
}

/**
 * The page a request came from, when it came from one at all.
 *
 * Built from what the browser says about the sender rather than from anything
 * the caller sent, which is the point: every request a page may make is answered
 * about THIS address. A page that could name another one would be a page reading
 * the vault's index for a site it has nothing to do with.
 */
interface PageContext {
    readonly tabId: number;
    readonly url: string;
}

/** The tab in front of somebody, as the same shape a page arrives as. Null when
 *  there is nothing fillable there - a settings screen, a new tab, a PDF. */
async function activeTab(): Promise<PageContext | null> {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined || !tab.url || !/^https?:/i.test(tab.url)) return null;
    return { tabId: tab.id, url: tab.url };
}

/** A submitted login, held for the tab that produced it. */
interface HeldCapture {
    readonly tabId: number;
    /** The address it was typed on, so a tab that has moved on somewhere else is
     *  not offered somebody else's login to save. */
    readonly url: string;
    /** When it stops being offered, whatever happens. */
    readonly until: number;
    readonly offer: CaptureOffer;
}

/** Long enough to survive the sign-in and the page that lands after it, short
 *  enough that a password is not sitting here an hour later. */
const CAPTURE_FOR_MS = 5 * 60 * 1000;

/** What crosses to a page about what is held for it: a sentence, never a value. */
function describeOffer(offer: CaptureOffer, host: string | null): messages.OfferedCapture {
    if (offer.kind === "none") return { kind: "none", name: null, username: null };
    return {
        kind: offer.kind,
        name: offer.kind === "update" ? offer.name : host,
        username: offer.username,
        passwordLength: [...offer.password].length
    };
}

/**
 * Take in a login that has just been submitted, and decide what it is worth.
 *
 * The decision is `offerFor`'s and is tested there. What is here is everything
 * that needs the vault: the items this page already has, and the holding of the
 * result for the tab until somebody answers it.
 *
 * A locked vault produces nothing. It could not save the item anyway, and the
 * alternative - holding the password until somebody happens to unlock - is a
 * password kept past the lock that was asked for.
 */
async function capture(
    page: PageContext,
    submitted: Extract<messages.Request, { kind: "captured" }>
): Promise<messages.Reply> {
    const quiet: messages.Reply = { ok: true, offer: { kind: "none", name: null, username: null } };
    if (isBlockedHost(await BLOCKED.getValue(), page.url)) return quiet;

    // A username with no password is the first page of a two-page sign-in: kept
    // for the page that asks for the password, and nothing offered yet. Kept
    // while the vault is locked too - it is a name, not a secret, and the
    // password page is where the vault gets unlocked.
    if (submitted.password === "") {
        const typed = submitted.username.trim();
        if (typed !== "") {
            await FIRST_STEP.setValue({
                tabId: page.tabId,
                url: page.url,
                username: typed,
                until: Date.now() + CAPTURE_FOR_MS
            });
        }
        return quiet;
    }
    // The name typed on the step before, in this tab. Not held to the same site:
    // an identifier-first sign-in often takes the email on the brand's own
    // address and the password on its account provider's, two different
    // registrable domains. The bar shows the name before anything is saved, and
    // it can be corrected there.
    const first = await FIRST_STEP.getValue();
    const earlier =
        first && first.tabId === page.tabId && first.until > Date.now() ? first.username : "";
    const username = submitted.username.trim() || earlier;

    if (!(await vault())) {
        // Not weighed yet - that needs the vault's items - but not dropped either:
        // the page is told why it cannot be saved and how to fix it, and the login
        // waits for the vault to open.
        await LOCKED_CAPTURE.setValue({
            tabId: page.tabId,
            url: page.url,
            username,
            password: submitted.password,
            newAccount: submitted.newAccount === true,
            until: Date.now() + CAPTURE_FOR_MS
        });
        return { ok: true, offer: await waitingOffer(page.url, username) };
    }

    // Every vault this account can open, and deliberately not only the shelf that
    // happens to be in front of somebody: the question here is whether this login
    // is already saved anywhere, and a shelf-filtered answer would offer to save a
    // second copy of an item that is sitting in an organization's vault.
    // What this browser holds may be older than an edit made on Polaris a moment
    // ago - the login somebody just corrected by hand - and weighing against that
    // is what offered to save a second copy of it.
    await freshBeforeListing();
    const offer = offerFor(
        {
            username,
            password: submitted.password,
            // Strictly a yes: this arrives from a page.
            newAccount: submitted.newAccount === true
        },
        await forUrl(page.url)
    );
    if (earlier !== "") await FIRST_STEP.setValue(null);
    if (offer.kind === "none") {
        await CAPTURE.setValue(null);
        return quiet;
    }

    await CAPTURE.setValue({
        tabId: page.tabId,
        url: page.url,
        until: Date.now() + CAPTURE_FOR_MS,
        offer
    });
    return { ok: true, offer: describeOffer(offer, hostOf(page.url)) };
}

/** Why a login cannot be offered yet: no connection at all, or a locked vault. */
async function waitingOffer(url: string, username: string): Promise<messages.OfferedCapture> {
    const linked = (await LINK_TOKEN.getValue()) !== null && (await LINK_VAULT.getValue());
    return { kind: linked ? "locked" : "unlinked", name: hostOf(url), username: username || null };
}

/**
 * The page asking what it has to show: a capture already weighed, or one that
 * waited for the vault and is weighed now that it is open, or still waiting.
 */
async function pendingOffer(page: PageContext): Promise<messages.OfferedCapture> {
    const held = await heldFor(page);
    if (held) return describeOffer(held.offer, hostOf(held.url));
    const waiting = await LOCKED_CAPTURE.getValue();
    if (!waiting) return { kind: "none", name: null, username: null };
    if (waiting.until <= Date.now()) {
        await LOCKED_CAPTURE.setValue(null);
        return { kind: "none", name: null, username: null };
    }
    if (waiting.tabId !== page.tabId || !sameSite(waiting.url, page.url)) {
        return { kind: "none", name: null, username: null };
    }
    if (!(await vault())) return waitingOffer(waiting.url, waiting.username);
    // Weighed against the address it was typed on, as it would have been then.
    const reply = await capture(
        { ...page, url: waiting.url },
        {
            kind: "captured",
            username: waiting.username,
            password: waiting.password,
            newAccount: waiting.newAccount
        }
    );
    // Dropped once weighed, so a failure on the way leaves it to be tried again.
    // A vault that closed meanwhile has put it back.
    if (await vault()) await LOCKED_CAPTURE.setValue(null);
    return reply.ok && "offer" in reply
        ? reply.offer
        : { kind: "none", name: null, username: null };
}

/**
 * Weigh what waited for the vault as soon as it opens, rather than when its page
 * next asks: the offer then stands for its full time on whatever page the sign-in
 * has moved on to.
 */
async function weighWaiting(): Promise<void> {
    const setup = await TOTP_SETUP.getValue();
    if (setup && setup.until > Date.now()) {
        await TOTP_SETUP.setValue({ ...setup, until: Date.now() + CAPTURE_FOR_MS });
    }
    const waiting = await LOCKED_CAPTURE.getValue();
    if (waiting) await pendingOffer({ tabId: waiting.tabId, url: waiting.url });
}

/** Whether a page is Polaris itself, whose own second factor is not offered. */
async function isPolarisPage(url: string): Promise<boolean> {
    const origin = await reachOrigin();
    if (origin && originOfPage(url) === originOfPage(origin)) return true;
    return polar.isPolarisTab(url, knownPolaris);
}

async function setupFor(page: PageContext) {
    const held = await TOTP_SETUP.getValue();
    if (!held) return null;
    if (held.until <= Date.now()) {
        await TOTP_SETUP.setValue(null);
        return null;
    }
    return held.tabId === page.tabId && sameSite(held.url, page.url) ? held : null;
}

/** The login typed on this tab and not saved yet, when a new item can take it. */
async function loginWaiting(
    page: PageContext
): Promise<{ username: string; password: string } | null> {
    const held = await heldFor(page);
    if (!held || held.offer.kind !== "save") return null;
    return { username: held.offer.username ?? "", password: held.offer.password };
}

/** The saved logins for this page, and the one a key would join. */
async function setupTarget(page: PageContext, parsed: Otpauth) {
    const saved = await forUrl(page.url);
    const typed = await heldFor(page);
    const username = typed && typed.offer.kind !== "none" ? (typed.offer.username ?? "") : "";
    return { saved, target: targetFor(saved, [parsed.account, username]) };
}

/** Whether a stored value, a link or a bare key, is this key. */
function sameKey(stored: string, secret: string): boolean {
    return (parseOtpauth(stored)?.secret ?? cleanSecret(stored)) === secret;
}

async function describeSetup(page: PageContext): Promise<messages.TotpSetupOffer | null> {
    const held = await setupFor(page);
    const parsed = held && !held.dismissed ? parseOtpauth(held.uri) : null;
    if (!parsed) return null;
    const shown = {
        issuer: parsed.issuer || (hostOf(page.url) ?? ""),
        account: parsed.account,
        target: null,
        replaces: false,
        withLogin: false
    };
    if (!(await vault())) {
        const { kind } = await waitingOffer(page.url, "");
        return { ...shown, state: kind === "locked" ? "locked" : "unlinked" };
    }
    await freshBeforeListing();
    const { saved, target } = await setupTarget(page, parsed);
    // Already in the vault: nothing to say.
    if (saved.some((one) => one.totp && sameKey(one.totp, parsed.secret))) return null;
    return {
        ...shown,
        state: "ready",
        target: target?.name ?? null,
        replaces: Boolean(target?.totp),
        withLogin: target === null && (await loginWaiting(page)) !== null
    };
}

/** Take in what a page found. Only something that reads as a setup is held. */
async function totpSeen(
    page: PageContext,
    seen: Extract<messages.Request, { kind: "totpSeen" }>
): Promise<messages.Reply> {
    const none: messages.Reply = { ok: true, setup: null };
    if (isBlockedHost(await BLOCKED.getValue(), page.url)) return none;
    if (await isPolarisPage(page.url)) return none;
    // It arrives from a page, so nothing about its shape is taken on trust.
    const pictures = (Array.isArray(seen.pictures) ? seen.pictures : [])
        .filter((one): one is string => typeof one === "string")
        .filter((one) => /^(data:image\/|https?:)/i.test(one))
        .slice(0, PICTURES_MOST);
    const read = await readQr(
        { files: [], urls: pictures, text: "" },
        (value) => parseOtpauth(value) !== null,
        qrReaders
    );
    let uri = read.ok ? read.value : null;
    if (!uri && typeof seen.secret === "string") {
        const key = cleanSecret(seen.secret);
        if (parseOtpauth(seen.secret)) uri = seen.secret.trim();
        else if (key) uri = uriFor(key, hostOf(page.url) ?? "");
    }
    const parsed = uri ? parseOtpauth(uri) : null;
    if (!uri || !parsed) return none;
    // Only now in turn: fetching a picture must not hold an unlock or a save back.
    const found = uri;
    return inTurn(() => holdSetup(page, found, read.ok));
}

/** Keep a setup found on a page, and say what to offer for it. */
async function holdSetup(
    page: PageContext,
    uri: string,
    pictured: boolean
): Promise<messages.Reply> {
    const parsed = parseOtpauth(uri)!;
    const held = await setupFor(page);
    const same = held !== null && parseOtpauth(held.uri)?.secret === parsed.secret;
    await TOTP_SETUP.setValue({
        tabId: page.tabId,
        url: page.url,
        // The written key is often read after the picture is gone; the picture's
        // link says more, so it is kept.
        uri: same && !pictured ? held.uri : uri,
        until: Date.now() + CAPTURE_FOR_MS,
        dismissed: same ? held.dismissed : false
    });
    return { ok: true, setup: await describeSetup(page) };
}

/** Save the key held for this page, after a click on the offer. */
async function totpSave(page: PageContext, create: boolean): Promise<messages.Reply> {
    const held = await setupFor(page);
    const parsed = held && !held.dismissed ? parseOtpauth(held.uri) : null;
    if (!parsed) return { ok: false, error: await say("errors.nothingToSave") };
    if (!(await vault())) return { ok: false, error: await say("errors.vaultLocked") };
    const { target } = await setupTarget(page, parsed);
    const into = create ? null : target;
    const login = into ? null : await loginWaiting(page);
    const done = into
        ? await setTotp(into.id, parsed.uri)
        : await save({
              name: parsed.issuer || (hostOf(page.url) ?? "Login"),
              username: login?.username || parsed.account,
              password: login?.password ?? "",
              uri: originOfPage(page.url) ?? "",
              totp: parsed.uri
          });
    if (!done.ok) return done;
    await TOTP_SETUP.setValue(null);
    if (login) await CAPTURE.setValue(null);
    return {
        ok: true,
        saved: true,
        withLogin: login !== null,
        code: await totpCode(parsed.uri).catch(() => null)
    };
}

/**
 * What is still waiting to be offered on this page, if anything.
 *
 * Asked by the inline script on every load, because the load is usually the
 * navigation the submitted form caused - so this, rather than the message that
 * created it, is what actually puts the bar on the screen.
 *
 * Tied to the tab and to the host it was typed on: a tab that has gone somewhere
 * else entirely is not asked to save a login for where it has been.
 */
async function heldFor(page: PageContext): Promise<HeldCapture | null> {
    const held = await CAPTURE.getValue();
    if (!held) return null;
    if (held.until <= Date.now()) {
        await CAPTURE.setValue(null);
        return null;
    }
    if (held.tabId !== page.tabId) return null;
    // The domain rather than the host, because a sign-in that lands somewhere
    // else is the ordinary shape of one: the form is on `accounts.example.com`
    // and what comes back is `example.com`, and an exact comparison would drop
    // the offer on exactly the sites that redirect. What is saved is still the
    // address the form was on, so a wider comparison widens where the bar can
    // appear and nothing else.
    if (sameSite(held.url, page.url)) return held;
    return null;
}

/**
 * Save what was captured, as the worker decided it.
 *
 * Nothing about the item crosses from the page to do this: the page says "yes",
 * and the values are the ones this worker has been holding since the form went.
 * A save goes into the account's own vault for the same reason every other save
 * here does - see `save` - and an update replaces one password and nothing else.
 */
async function saveCaptured(
    page: PageContext,
    edits: Extract<messages.Request, { kind: "saveCaptured" }>
): Promise<messages.Reply> {
    const held = await heldFor(page);
    if (!held || held.offer.kind === "none") {
        return { ok: false, error: await say("errors.nothingToSave") };
    }
    const { offer } = held;
    const corrected = correctedCapture(edits);
    if (!corrected) return { ok: false, error: await say("errors.notSaved") };
    const username = (corrected.username ?? offer.username ?? "").trim();
    const password = corrected.password ?? offer.password;
    // A new login with no name is one that is never offered by name again, and
    // is exactly what a capture that missed the username used to save. The bar
    // asks for it; this refuses to go ahead without it.
    if (offer.kind === "save" && username === "") {
        return { ok: false, error: await say("errors.typeUsername") };
    }
    await CAPTURE.setValue(null);

    // An update names the item only when it had no name, or somebody corrected
    // the one shown - never a quiet rename of a login that already has one.
    const renamed =
        offer.kind === "update" &&
        (offer.setUsername === true || corrected.username !== undefined) &&
        username !== ""
            ? username
            : undefined;
    const done =
        offer.kind === "update"
            ? await changePassword(offer.id, password, renamed)
            : await save({
                  name: hostOf(held.url) ?? "Login",
                  username,
                  password,
                  // The origin, never the address the form was submitted to: a
                  // sign-in URL carries a query string often enough, and a token
                  // in one would be saved into the vault and shown on every screen
                  // that lists the item.
                  uri: originOfPage(held.url) ?? ""
              });

    // Reduced to yes or why not, because this answer crosses into a page. Both of
    // those functions answer with the whole vault status - which server, which
    // account, which addresses are signed in here - and none of that is a page's.
    return done.ok ? { ok: true } : done;
}

/** The longest username or password the bar may hand back. */
const CORRECTION_MOST = 1024;

/** A character no box on a page can hold, which a correction never carries. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * What somebody corrected on the bar, read as untrusted: it arrives from a page.
 * Null for something that is not a correction at all - a value that is not text,
 * is longer than any login, or carries a control character no box can hold.
 */
function correctedCapture(
    edits: Extract<messages.Request, { kind: "saveCaptured" }>
): { username?: string; password?: string } | null {
    const read = (value: unknown): string | undefined | null => {
        if (value === undefined) return undefined;
        if (typeof value !== "string" || value.length > CORRECTION_MOST) return null;
        return CONTROL.test(value) ? null : value;
    };
    const username = read(edits.username);
    const password = read(edits.password);
    if (username === null || password === null) return null;
    return {
        ...(username === undefined ? {} : { username: username.trim() }),
        ...(password === undefined || password === "" ? {} : { password })
    };
}

/** The scheme and host of a page, as an address an item can be saved for. */
function originOfPage(url: string): string | null {
    try {
        return new URL(url).origin;
    } catch {
        return null;
    }
}

function summarize(login: Login, vaults: ReadonlyMap<string, string>): messages.ItemSummary {
    return {
        id: login.id,
        name: login.name,
        username: login.username || login.email || null,
        host: displayHost(login.uris),
        totp: login.totp !== null,
        // Null for this account's own vault, and null too for a shared one whose
        // name did not arrive - an unnamed row is honest where "Shared" would be
        // a label nobody chose.
        vault: login.organizationId === null ? null : (vaults.get(login.organizationId) ?? null)
    };
}

/** Long enough for a server on the other side of a tunnel, short enough that a
 *  switch queued behind this one is not left sitting on it. */
const ACCOUNT_TIMEOUT_MS = 10_000;

/**
 * Whose account this is, from the credential the approval left behind.
 *
 * Asked once and kept. A failure is not cached, so a server that was briefly
 * unreachable is asked again next time rather than leaving the popup permanently
 * unable to name its own account - and a success is, so opening the popup
 * twenty times is one request rather than twenty.
 *
 * `/api/v1/me` needs no scope: holding a usable credential is already the proof
 * of the identity it reports. Nothing here can fail loudly - an extension that
 * cannot say who it is still fills logins perfectly well.
 */
async function readAccount(): Promise<messages.ExtensionAccount | null> {
    const held = await ACCOUNT.getValue();
    if (held) return held;
    const [key, origin] = await Promise.all([ACCOUNT_KEY.getValue(), reachOrigin()]);
    if (!key || !origin) return null;
    try {
        const reply = await fetch(`${origin}/api/v1/me`, {
            signal: AbortSignal.timeout(ACCOUNT_TIMEOUT_MS),
            headers: { authorization: `Bearer ${key}` },
            credentials: "omit"
        });
        if (!reply.ok) return null;
        const body = (await reply.json()) as {
            user?: { name?: unknown; email?: unknown; firstName?: unknown; lastName?: unknown };
        };
        const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
        const name = text(body.user?.name);
        const email = text(body.user?.email);
        const firstName = text(body.user?.firstName);
        const lastName = text(body.user?.lastName);
        // Neither half is worth keeping on its own account of nothing: a record
        // with two nulls in it says the same as no record and costs a read.
        if (name === null && email === null) return null;
        const account: messages.ExtensionAccount = { name, email, firstName, lastName };
        await ACCOUNT.setValue(account);
        return account;
    } catch {
        return null;
    }
}

/**
 * What identifies the account in front. The vault's email once there is one; the
 * connection's before that, so an account that is only connected so far is
 * still one row, and the same row once it signs in to the vault.
 */
function activeIdOf(
    origin: string,
    email: string | null,
    linked: messages.ExtensionAccount | null
): string {
    return accounts.accountId(origin, email ?? linked?.email ?? null);
}

/**
 * The account in front, as a record that can be set aside.
 *
 * Null when there is no session to park - no address, or no token - which is the
 * state right after signing out and while somebody is adding their second account.
 */
async function activeAccount(): Promise<accounts.ParkedAccount | null> {
    const [
        origin,
        email,
        refresh,
        wrapped,
        accountKey,
        who,
        linkToken,
        linkAccount,
        linkVault,
        linkPolar
    ] = await Promise.all([
        currentOrigin(),
        EMAIL.getValue(),
        REFRESH.getValue(),
        WRAPPED.getValue(),
        ACCOUNT_KEY.getValue(),
        ACCOUNT.getValue(),
        LINK_TOKEN.getValue(),
        LINK_ACCOUNT.getValue(),
        LINK_VAULT.getValue(),
        LINK_POLAR.getValue()
    ]);
    // A connection with no vault session yet is still an account to set aside:
    // it is what switching to another server and back has to find again.
    if (!origin || (!refresh && !linkToken)) return null;
    return {
        id: activeIdOf(origin, email, linkAccount),
        origin,
        email,
        name: who?.name ?? linkAccount?.name ?? null,
        refresh,
        wrapped,
        accountKey,
        // The connection travels with the account, because that is whose it is.
        // Left behind, it would be the token this browser sends to have another
        // account's vault approved - which the server refuses as somebody else's
        // extension, and rightly.
        link: linkToken
            ? {
                  token: linkToken,
                  name: linkAccount?.name ?? null,
                  email: linkAccount?.email ?? null,
                  vault: linkVault,
                  polar: linkPolar
              }
            : null
    };
}

/**
 * Set the account in front aside, keys included, leaving `rest` parked beside it.
 *
 * The vault key moves to `parkedVaults` and `open` is dropped in the same breath,
 * because the one thing that must never happen here is the outgoing account's key
 * still being live when the incoming account's items are read - that is one
 * person's master key opening another person's vault.
 */
async function parkActive(rest: readonly accounts.ParkedAccount[]): Promise<void> {
    // Before anything moves: a request opened by the account being set aside is
    // answered into whichever account is in front when the approval lands, and
    // that is about to stop being this one.
    await abandonRequest();
    const active = await activeAccount();
    if (!active) {
        await PARKED.setValue([...rest]);
        return;
    }
    if (open) parkedVaults.set(active.id, { vault: open, lockAt: await LOCK_AT.getValue() });
    open = null;
    await PARKED.setValue(accounts.parkAccount(rest, active));
}

/**
 * Forget the parked record for an account, and any key held with it.
 *
 * An account is in front or it is set aside, never both. The two ways it can end
 * up as both are signing into an account that is already parked - which keeps the
 * address, so it is one press away - and being switched to. Either leaves a row
 * nothing on screen can distinguish from the active one, holding a refresh token
 * that has been superseded, and sign-out promotes exactly that row: the account
 * somebody just left comes straight back, with the older token.
 */
async function dropParked(id: string): Promise<void> {
    parkedVaults.delete(id);
    const move = accounts.takeAccount(await PARKED.getValue(), id);
    if (move) await PARKED.setValue(move.rest);
}

/**
 * Leave no session behind: every place the worker keeps one, emptied together.
 *
 * One list rather than two. There were two - signing out and adding an account
 * clear the same things and differ only over the address - and the pair had
 * already drifted apart on what they did with a request still in flight. A way out
 * of an account that forgets one item is a browser still holding part of a session
 * nobody is in.
 *
 * The address is deliberately not here, because it is the one thing the two ways
 * out disagree about: signing out forgets it, adding an account keeps it so the
 * second sign-in lands on the button rather than back at the address.
 */
async function clearActive(): Promise<void> {
    open = null;
    await abandonRequest();
    await Promise.all([
        TOTP_SETUP.setValue(null),
        CAPTURE.setValue(null),
        LOCKED_CAPTURE.setValue(null),
        SECOND_STEP.setValue(null),
        FIRST_STEP.setValue(null),
        LOCK_AT.setValue(null),
        REFRESH.setValue(null),
        ACCESS.setValue(null),
        UNREACHABLE.setValue(null),
        WRAPPED.setValue(null),
        CIPHERS.setValue(null),
        SYNCED_AT.setValue(null),
        REVISION.setValue(null),
        EMAIL.setValue(null),
        ACCOUNT_KEY.setValue(null),
        ACCOUNT.setValue(null),
        // Not the connection, which outlives a vault sign-out - only the memory
        // of when it was last checked. The account in front is changing, so the
        // next draw asks the server where the connection stands instead of
        // trusting an answer given about the way things were before.
        LINK_CHECKED.setValue(null)
    ]);
}

/**
 * Put a parked account in front, in every place the worker reads one from.
 *
 * This is the whole switch. Nothing else in this file knows there is more than
 * one account: every read goes on asking the same storage items it always has,
 * and this is what changes what they answer.
 */
async function makeActive(account: accounts.ParkedAccount): Promise<void> {
    const held = parkedVaults.get(account.id);
    parkedVaults.delete(account.id);
    // A vault that ran out of time while it was parked comes back locked. Being
    // set aside is disuse, and the timeout is not suspended by looking away.
    const alive = held !== undefined && !hasExpired(Date.now(), held.lockAt);
    open = alive ? (held?.vault ?? null) : null;

    await Promise.all([
        rememberOrigin(account.origin),
        EMAIL.setValue(account.email),
        REFRESH.setValue(account.refresh),
        // Dropped rather than carried: an access token belongs to the stretch of
        // session it was minted for, and a fresh one is one refresh away.
        ACCESS.setValue(null),
        WRAPPED.setValue(account.wrapped),
        ACCOUNT_KEY.setValue(account.accountKey),
        // Only a record that carries a name is worth keeping. `readAccount` hands
        // back whatever is held without asking the server again, so caching a
        // half-record here - a parked account whose name never resolved, because
        // it was set aside before any popup opened or while the server was briefly
        // unreachable - would suppress that fetch for the rest of the session. The
        // switcher would then show an email address forever and never correct
        // itself, which is precisely the thing this change exists to fix. Null
        // sends it back to the server instead.
        ACCOUNT.setValue(
            account.name === null ? null : { name: account.name, email: account.email }
        ),
        // The outgoing account's items are cleared rather than left to be
        // overwritten by the next sync: between the two, a list drawn from them
        // would be one account's logins shown under another's name.
        CIPHERS.setValue(null),
        SYNCED_AT.setValue(null),
        REVISION.setValue(null),
        LOCK_AT.setValue(alive ? (held?.lockAt ?? null) : null),
        // Whether Polaris could be reached is learned again for this account.
        UNREACHABLE.setValue(null),
        // And its connection, which is the credential that says whose extension
        // this is while that account is in front. Null where it has none, so the
        // popup asks an account signed in before connections existed to connect
        // rather than showing it somebody else's.
        LINK_TOKEN.setValue(account.link?.token ?? null),
        LINK_ACCOUNT.setValue(
            account.link ? { name: account.link.name, email: account.link.email } : null
        ),
        LINK_VAULT.setValue(account.link?.vault ?? true),
        LINK_POLAR.setValue(account.link?.polar ?? true),
        // Another account's organizations, faces and open shelf are not this
        // one's. Emptied here and asked for again on the next check.
        LINK_ORGS.setValue([]),
        LINK_FACES.setValue({ self: null, orgs: {} }),
        LINK_SHELF.setValue(null),
        // Asked again on the next draw rather than trusted from before it was set
        // aside: a connection somebody ended while this account was parked is one
        // this browser has to find out about on the way back to it.
        LINK_CHECKED.setValue(null)
    ]);
    // Whatever else named this account in the list goes with the switch. The
    // caller has usually taken it out already; what this catches is a row left
    // over from a sign-in that never went past here.
    await dropParked(account.id);
}

/**
 * Put a server in front: the account on it that was set aside last, or - when
 * nobody is signed in there yet - that server's "connect this browser", with
 * the account that was in front set aside to come back to.
 *
 * Called in a turn, like every other change of whose vault this is.
 */
async function bringServer(origin: string): Promise<void> {
    if ((await currentOrigin()) === origin) {
        // Already in front. Remembered anyway, so an address typed again is on
        // the list even for an install from before there was one.
        await rememberOrigin(origin);
        return;
    }
    // A connection being asked for belongs to the server it was asked of: left
    // running, its approval would be collected into whichever is in front.
    await LINK_WAITING.setValue(null);
    const parked = await PARKED.getValue();
    const waiting = servers.accountOn(parked, origin);
    if (waiting) {
        await parkActive(parked.filter((one) => one.id !== waiting.id));
        await makeActive(waiting);
        await sync(true);
    } else {
        await parkActive(parked);
        await clearActive();
        // The connection was parked with the account a line above; emptying the
        // slot is what makes this server connect as itself rather than being
        // sent another server's token.
        await forgetLink();
        await rememberOrigin(origin);
    }
    await badge();
    // Polaris's own pages are kept out of the inline script, and which pages
    // those are has just changed.
    void syncAutofill();
    void syncLauncher();
}

/**
 * Forget a server: every account on it signed out of here, its connections
 * ended on the server as Disconnect ends one, and the address off the list.
 *
 * Removing the server in front leaves the account set aside most recently in
 * front, as signing out does - or, with none, the next server on the list at
 * its "connect this browser", or the address screen when there is no other.
 */
async function removeServer(origin: string): Promise<void> {
    const parked = await PARKED.getValue();
    for (const one of parked.filter((account) => account.origin === origin)) {
        if (one.link) await link.endLink(origin, one.link.token);
        parkedVaults.delete(one.id);
    }
    const rest = parked.filter((account) => account.origin !== origin);
    await PARKED.setValue(rest);
    await saveServers(servers.withoutServer(await savedServers(), origin));

    if ((await currentOrigin()) !== origin) return;
    const token = await LINK_TOKEN.getValue();
    if (token) await link.endLink(origin, token);
    const leaving = await activeAccount();
    if (leaving) parkedVaults.delete(leaving.id);
    await clearActive();
    await forgetLink();
    await forgetOrigin();

    const next = rest[rest.length - 1];
    if (next) {
        await PARKED.setValue(rest.slice(0, -1));
        await makeActive(next);
        await sync(true);
    } else {
        const other = (await savedServers())[0];
        if (other && (await holdsOrigin(other.origin))) await rememberOrigin(other.origin);
    }
    void syncAutofill();
    void syncLauncher();
}

async function status(): Promise<messages.VaultStatus> {
    const [
        server,
        email,
        refreshToken,
        syncedAt,
        timeout,
        opened,
        parked,
        accountKey,
        linkToken,
        linkAccount,
        canVault,
        linkOrgs,
        faces,
        shelf,
        waiting,
        unreachableSince
    ] = await Promise.all([
        currentOrigin(),
        EMAIL.getValue(),
        REFRESH.getValue(),
        SYNCED_AT.getValue(),
        TIMEOUT.getValue(),
        vault(),
        PARKED.getValue(),
        ACCOUNT_KEY.getValue(),
        LINK_TOKEN.getValue(),
        LINK_ACCOUNT.getValue(),
        LINK_VAULT.getValue(),
        LINK_ORGS.getValue(),
        LINK_FACES.getValue(),
        LINK_SHELF.getValue(),
        WAITING.getValue(),
        UNREACHABLE.getValue()
    ]);
    // Only worth asking for once there is a session to ask about: a browser that
    // has not been let in yet would spend a request on every poll of a screen
    // that is showing it the sign-in button.
    const account = refreshToken === null ? null : await readAccount();
    const activeId =
        server !== null && (refreshToken !== null || linkToken !== null)
            ? activeIdOf(server, email, linkAccount)
            : null;

    // The parked ones first and the active one last, so the list keeps the order
    // accounts were set aside in rather than reshuffling under somebody's cursor
    // every time they switch.
    const known: messages.AccountRef[] = parked.map((one) => ({
        id: one.id,
        name: one.name,
        email: one.email,
        origin: one.origin
    }));
    if (server !== null && activeId !== null) {
        known.push({
            id: activeId,
            name: account?.name ?? linkAccount?.name ?? null,
            email: email ?? linkAccount?.email ?? null,
            origin: server
        });
    }

    return {
        server,
        email,
        linked: linkToken !== null,
        linkedAccount: linkAccount,
        canVault,
        canPolar: await LINK_POLAR.getValue(),
        connected: refreshToken !== null,
        unreachable: refreshToken !== null && unreachableSince !== null,
        // Only ever left behind by an approval on the dashboard. A vault opened
        // with the master password alone has a token and no account, which is the
        // state the popup now refuses to go any further from.
        polarisSession: accountKey !== null,
        unlocked: opened !== null,
        syncedAt,
        timeoutMs: readTimeout(timeout),
        accounts: known,
        activeId,
        organizations: linkOrgs.map((org) => ({
            id: org.id,
            name: org.name,
            face: faces.orgs[org.id] ?? null
        })),
        shelf,
        face: faces.self,
        // Read, never consumed: what became of a request that has ended is the
        // sign-in screen's to report, and reading it here would take the answer
        // away from the screen that says it out loud.
        awaitingApproval: waiting?.state === "pending",
        reach: await reachStatus(),
        servers: servers.listServers(
            await savedServers(),
            server,
            known.map((one) => one.origin)
        )
    };
}

/** Whether an origin is one the hosts screen lists, read without the network. */
async function listedServer(origin: string): Promise<boolean> {
    const [saved, parked, active] = await Promise.all([
        savedServers(),
        PARKED.getValue(),
        currentOrigin()
    ]);
    return (
        origin === active ||
        saved.some((one) => one.origin === origin) ||
        parked.some((one) => one.origin === origin)
    );
}

/** The logins the open shelf shows. What fills a page is not narrowed - a
 *  shelf decides what is listed, not what a site may be signed in with. */
async function onOpenShelf(found: readonly Login[]): Promise<Login[]> {
    const [shelf, orgs] = await Promise.all([LINK_SHELF.getValue(), LINK_ORGS.getValue()]);
    return found.filter((login) => onShelf(login.organizationId, shelf, orgs));
}

/**
 * The address this vault belongs to, from the profile that just came down.
 *
 * Recorded on every sync rather than only where somebody typed it, because it is
 * what the master password is stretched with: a session that began with an approval
 * never typed one, and without this the first time the vault locks itself is the
 * last time it can be opened. Kept lowercased, which is the form the derivation
 * salts with and the form the password grant already writes - so both ways in
 * produce the same key from the same password.
 */
async function rememberEmail(profile: Record<string, unknown>): Promise<void> {
    const found = profile["email"];
    if (typeof found !== "string") return;
    const email = found.trim().toLowerCase();
    if (email === "" || email === (await EMAIL.getValue())) return;
    await EMAIL.setValue(email);
}

/**
 * How long one look at the server's revision is trusted.
 *
 * The look is one row, so it can be asked often; this is only so that a burst
 * of reasons to ask - a tab switch, the page finishing, the list opening - is
 * one request rather than three.
 */
const FRESH_FOR_MS = 10_000;

/** The longest a list waits on that look before drawing what is already held:
 *  a slow server should cost a stale list, never a list that does not open. */
const FRESH_WAIT_MS = 1_500;

/** When the server was last asked, in this worker's life. A recycled worker
 *  starts at zero, which is a look on the first reason to take one. */
let lookedAt = 0;

/** The look in flight, so every reason that arrives during it shares it. */
let looking: Promise<void> | null = null;

/**
 * Bring the vault down, if there is anything new.
 *
 * The revision date is one row rather than every item, so it is what a poll asks
 * and a full sync happens only when the answer moved. Polaris serves no push, by
 * design, so this is the only way a second browser's change arrives.
 */
async function sync(force: boolean): Promise<boolean> {
    const origin = await reachOrigin();
    if (!origin) return false;
    const base = vaultBase(origin);
    const access = await token(base);
    if (!access) return false;

    const moved = await protocol.revisionDate(base, access);
    if (!force) {
        const seen = await REVISION.getValue();
        if (moved !== null && seen !== null && moved <= seen) return true;
    }

    const fresh = await protocol.sync(base, access);
    if (!fresh) return false;
    await Promise.all([
        CIPHERS.setValue(fresh),
        SYNCED_AT.setValue(Date.now()),
        // The server's revision, never this browser's clock, because that is what
        // the poll above compares it against. Stored as `Date.now()` the two were
        // different clocks: a machine running even slightly ahead of the server
        // held a number no revision it reported could exceed, so every later poll
        // decided there was nothing new and a password changed on another device
        // never arrived. Left alone when the server did not say, so the next poll
        // asks again rather than trusting a gap.
        ...(moved !== null ? [REVISION.setValue(moved)] : []),
        rememberEmail(fresh.profile)
    ]);
    // The profile arrived with it, and it is what the other vaults' keys are read
    // from - so an open vault that started without them has them now.
    const opened = await vault();
    if (opened) open = { key: opened.key, organizations: await organizationKeys(opened.key) };
    lookedAt = Date.now();
    await badge();
    return true;
}

/**
 * Bring down whatever changed elsewhere, if anything did.
 *
 * Polaris pushes nothing, so a login saved in the dashboard reaches this
 * browser only when it asks - and it used to ask only when it was unlocked or
 * somebody pressed Sync, so the login they had just saved was missing from the
 * page they went straight back to. Now it asks at the moments that matter: the
 * tab in front changing, a page finishing loading, a list about to be drawn,
 * and once a minute while the vault is open. Each is the revision date alone,
 * and the items come down only when it moved.
 *
 * Only while the vault is open: a locked vault could not read what came down,
 * and unlocking syncs anyway.
 */
function freshen(): Promise<void> {
    if (looking) return looking;
    if (!open || Date.now() - lookedAt < FRESH_FOR_MS) return Promise.resolve();
    lookedAt = Date.now();
    looking = inTurn(async () => {
        if (await vault()) await sync(false);
    })
        .then(
            () => undefined,
            () => undefined
        )
        .finally(() => {
            looking = null;
        });
    return looking;
}

/** Freshen before answering with a list, for as long as it is worth waiting. */
async function freshBeforeListing(): Promise<void> {
    await Promise.race([freshen(), sleep(FRESH_WAIT_MS)]);
}

/**
 * How many logins are saved for the tab in front of somebody - or, on a tab with
 * none, that a newer version is waiting to be installed by hand.
 *
 * The count is the signal that this is working at all. Blank while locked rather
 * than zero: none saved and cannot tell are different answers. How the two share
 * one badge is `update.badgeFor`; the update is always in the icon's tooltip.
 */
async function badge(): Promise<void> {
    try {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        const url = tab?.url ?? "";
        const count =
            (await vault()) && /^https?:/i.test(url)
                ? String((await forUrl(url)).length || "")
                : "";
        // The stored notice rather than `currentNotice()`, which reads files and
        // asks the browser on every tab switch. Checked against the running
        // version, so the mark is gone the moment the new one is.
        const held = await UPDATE.getValue();
        const notice =
            held && update.isNewer(held.version, browser.runtime.getManifest().version)
                ? held
                : null;
        const shown = update.badgeFor(count, notice, await DISMISSED.getValue());
        // The count and the update notice say more, so the VPN only takes an
        // empty badge. The tooltip below says it either way.
        const onVpn = await vpn.isConnected();
        const showVpn = onVpn && shown.text === "";
        await browser.action.setBadgeText({ text: showVpn ? "VPN" : shown.text });
        await browser.action.setBadgeBackgroundColor({ color: showVpn ? "#16a34a" : shown.color });
        const name = browser.i18n.getMessage("extName") || "Polaris";
        await browser.action.setTitle({
            title: [
                name,
                ...(shown.announce
                    ? [await say("popup.update.title", { version: shown.announce })]
                    : []),
                ...(onVpn ? [await say("vpn.title")] : [])
            ].join(" - ")
        });
    } catch {
        // A badge is not worth an error path: a tab that went away between the
        // query and the write is the normal case, not a fault.
    }
}

/**
 * The one thing this extension puts inside a page, and only when asked.
 *
 * Injected at the moment of a fill rather than declared in the manifest, because
 * a declared content script IS a host permission: `matches: ["<all_urls>"]` is
 * the browser telling somebody, at install time, that this extension may read
 * every page they open - which is the access the manifest deliberately does not
 * ask for. Injected onto the tab in front of them instead, the same work happens
 * with no standing reach into anything.
 *
 * Self-contained by necessity: the browser serializes this function and runs it
 * in the page, so it cannot see one thing outside its own body - not an import,
 * not a constant, not another function in this file. That is also why the two
 * strings arrive as arguments. By the time it runs, which item to use has already
 * been decided, and the page is handed nothing it was not about to be typed.
 *
 * The one-time code is the third string, and only the code - never the secret
 * behind it. A second-factor step is its own page on most sites, so the same Fill
 * that typed the password on the first page types the code on the second. The
 * rules for finding its box are `isOneTimeCode` and `splitCode` in `lib/fields`,
 * copied for the reason above.
 *
 * `submit` presses the step's own button once what it asks for is in. Picking a
 * login is asking to be signed in with it, and a sign-in split over a name page,
 * a password page and a code page is three buttons nobody should have to press
 * after that pick. It presses the form's submit button, or the button beside the
 * box where the page has no form, never one that reveals, cancels, goes back or
 * starts a new account - and only while the box still holds what was typed, so a
 * page that moved on by itself is not submitted twice.
 */
function typeIntoPage(
    username: string | null,
    password: string | null,
    code: string | null,
    submit = false,
    email: string | null = null
): { user: boolean; pass: boolean; code: boolean } {
    const never = new Set([
        "hidden",
        "file",
        "button",
        "image",
        "reset",
        "submit",
        "checkbox",
        "radio",
        "range",
        "color"
    ]);
    const notALogin = /search|captcha|find|query|coupon|voucher|discount|promo/i;
    const identifier =
        /user|login|log.?on|sign.?in|email|correo|usuario|e-?mail|account|cuenta|identifiant|identifier|utilisateur|benutzer|nutzer|anmelde|nome|phone|telefono|mobile|\buid\b|nick|handle|member|customer.?(?:id|number)|client.?(?:id|number)/i;
    // The one token of `autocomplete` that names the field: `username webauthn`
    // is a username box, and compared whole it read as something else.
    const qualifiers = /^(?:section-.*|shipping|billing|home|work|mobile|fax|pager|webauthn|on)$/;
    const tokenOf = (field: HTMLInputElement): string => {
        const words = (field.getAttribute("autocomplete") ?? "")
            .trim()
            .toLowerCase()
            .split(/\s+/)
            .filter((word) => !qualifiers.test(word));
        return words[words.length - 1] ?? "";
    };
    const oneTimeWords =
        /one.?time|\b[th]?otp|2fa|two.?factor|two.?step|2.?step|authenticat|verification code|verify code|security code|login code|sign.?in code|c[oó]digo de verificaci[oó]n|c[oó]digo de seguridad|verificaci[oó]n en dos|dos pasos|\bmfa\b|passcode/i;
    const codeWord = /\bcode\b|c[oó]digo|\btoken\b/i;
    const notACode =
        /zip|postal|post.?code|country|area code|phone|tel[eé]fono|referr|invit|gift|card|cvc|cvv|tracking|coupon|promo/i;
    const codeTypes = ["text", "tel", "number"];

    const describe = (field: HTMLInputElement): string =>
        [
            field.name,
            field.id,
            field.placeholder,
            field.title,
            field.getAttribute("aria-label") ?? "",
            field.labels?.[0]?.textContent ?? ""
        ]
            .join(" ")
            // `login_code` and `loginCode` are two words, and the rules below
            // match words: `\bcode\b` never matches either as written.
            .replace(/([a-z])([A-Z])/g, "$1 $2")
            .replace(/_/g, " ")
            .toLowerCase();

    const usable = (field: HTMLInputElement): boolean => {
        if (never.has(field.type) || field.disabled || field.readOnly) return false;
        if (field.getAttribute("aria-hidden") === "true") return false;
        const box = field.getBoundingClientRect();
        if (box.width < 2 || box.height < 2) return false;
        // Parked off the page, which is how a sign-in hides the password box it
        // asks for on its next step: typed into there, the step that shows it
        // would find nothing left to fill.
        if (box.right + window.scrollX <= 0 || box.bottom + window.scrollY <= 0) return false;
        return getComputedStyle(field).visibility !== "hidden";
    };

    // Inside shadow roots as well as the document - a design system's text field
    // keeps its input in one - in the order a reader meets them. Chrome hands an
    // extension the closed ones too.
    const dom = (
        globalThis as {
            chrome?: { dom?: { openOrClosedShadowRoot?: (element: Element) => ShadowRoot | null } };
        }
    ).chrome?.dom;
    const opener = dom?.openOrClosedShadowRoot;
    const all: HTMLInputElement[] = [];
    const visit = (root: Document | ShadowRoot): void => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const element = node as Element;
            if (element instanceof HTMLInputElement) all.push(element);
            let shadow: ShadowRoot | null = element.shadowRoot;
            if (!shadow && opener && element.localName.includes("-")) {
                try {
                    shadow = opener.call(dom, element);
                } catch {
                    shadow = null;
                }
            }
            if (shadow) visit(shadow);
        }
    };
    visit(document);
    const inputs = all.filter(usable);
    // The password first, because `type="password"` is not a guess. The name that
    // goes with it is then looked for in the same form, or among the fields
    // BEFORE it when there is no form - which is the order a login form is
    // written in, and why the search box at the top of the page is not mistaken
    // for the username.
    const pass =
        inputs.find((field) => field.type === "password" && tokenOf(field) !== "new-password") ??
        null;
    const candidates = pass
        ? inputs.filter((field) =>
              pass.form ? field.form === pass.form : inputs.indexOf(field) < inputs.indexOf(pass)
          )
        : inputs;

    const named = (field: HTMLInputElement): boolean => {
        const token = tokenOf(field);
        if (token === "username" || token === "email") return true;
        if (token !== "off" && token !== "") return false;
        if (!["text", "email", "tel", "number"].includes(field.type)) return false;
        const words = describe(field);
        if (notALogin.test(words)) return false;
        return identifier.test(words) || field.type === "email";
    };

    // The code box, found before the name so "login code" is not read as a
    // username for saying "login".
    const isCode = (field: HTMLInputElement): boolean => {
        const token = tokenOf(field);
        if (token === "one-time-code") return true;
        if (token !== "" && token !== "off") return false;
        if (!codeTypes.includes(field.type)) return false;
        const words = describe(field);
        if (notALogin.test(words) || notACode.test(words)) return false;
        if (oneTimeWords.test(words)) return true;
        if (!codeWord.test(words)) return false;
        const length = field.maxLength > 0 ? field.maxLength : null;
        const short = length !== null && length >= 4 && length <= 8;
        const digits = field.inputMode === "numeric" || field.type !== "text";
        return length !== 1 && (short || digits);
    };
    const single = inputs.find(isCode) ?? null;
    // A username box that says nothing a rule recognizes is still the last plain
    // text box before the password - the same fallback `readForm` settles on.
    const plain = (field: HTMLInputElement): boolean => {
        const token = tokenOf(field);
        if (token !== "" && token !== "off") return false;
        if (!["text", "email", "tel"].includes(field.type)) return false;
        const words = describe(field);
        return (
            !notALogin.test(words) &&
            !/company|empresa|address|direcci[oó]n|city|ciudad|zip|postal|country|pa[ií]s|name|nombre|apellido/i.test(
                words
            )
        );
    };
    const user =
        candidates.find((field) => field !== single && named(field)) ??
        (pass
            ? ([...candidates]
                  .filter(
                      (field) =>
                          field !== single &&
                          inputs.indexOf(field) < inputs.indexOf(pass) &&
                          field.type !== "password"
                  )
                  .reverse()
                  .find(plain) ?? null)
            : null);

    // Or a row of one-character boxes, one per digit, in one form.
    let codeBoxes: HTMLInputElement[] = single ? [single] : [];
    if (!single) {
        let run: HTMLInputElement[] = [];
        const settle = (): boolean => run.length >= 4 && run.length <= 8;
        for (const field of inputs) {
            const digit =
                field !== user &&
                field !== pass &&
                field.maxLength === 1 &&
                codeTypes.includes(field.type) &&
                !notALogin.test(describe(field));
            const last = run[run.length - 1];
            if (digit && (!last || last.form === field.form)) {
                run.push(field);
                continue;
            }
            if (settle()) break;
            run = digit ? [field] : [];
        }
        if (settle()) codeBoxes = run;
    }

    // Written through the property descriptor and then announced: a form built
    // with a framework holds its own copy of what it believes the field says, so
    // a value assigned straight to `value` is one the page never learns about and
    // discards on submit.
    const put = (field: HTMLInputElement, value: string): void => {
        const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
        field.focus();
        descriptor?.set?.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
        field.blur();
    };

    // A box that asks for an email gets the login's email, any other its
    // username - each falling back to the other. `loginIdentifier` in
    // `lib/fields`, copied for the reason above.
    const asksEmail =
        user !== null &&
        (tokenOf(user) === "email" ||
            user.type === "email" ||
            /e-?mail|correo/i.test(describe(user)));
    const signInAs = asksEmail ? email || username : username || email;
    const typedUser = Boolean(signInAs && user);
    const typedPass = Boolean(password && pass);
    // Never over a code somebody has started typing themselves.
    const typedCode =
        Boolean(code) && codeBoxes.length > 0 && codeBoxes.every((box) => box.value === "");
    if (typedUser) put(user!, signInAs!);
    if (typedPass) put(pass!, password!);
    if (typedCode && codeBoxes.length === 1) put(codeBoxes[0]!, code!);
    else if (typedCode)
        for (const [index, box] of codeBoxes.entries()) put(box, code!.charAt(index));

    // The box this step ends on, which is where its button is looked for.
    const last = typedCode
        ? codeBoxes[codeBoxes.length - 1]!
        : typedPass
          ? pass!
          : typedUser
            ? user!
            : null;
    if (submit && last) {
        const expected = last.value;
        const notASubmit =
            /show|hide|reveal|toggle|mostrar|ocultar|cancel|back|atr[aá]s|volver|close|cerrar|forgot|olvid|help|ayuda|sign.?up|regist|create|crear|another|otra|passkey|resend|reenviar|google|apple|microsoft|facebook|github/i;
        const shown = (element: Element): boolean => {
            const box = element.getBoundingClientRect();
            return (
                box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden"
            );
        };
        const says = (element: Element): string =>
            [
                element.textContent ?? "",
                element.getAttribute("aria-label") ?? "",
                element.getAttribute("title") ?? "",
                element.getAttribute("name") ?? "",
                element.getAttribute("value") ?? "",
                element.id
            ].join(" ");
        const isSubmitType = (element: Element): boolean =>
            (element instanceof HTMLButtonElement && element.type === "submit") ||
            (element instanceof HTMLInputElement && ["submit", "image"].includes(element.type));
        // The buttons that belong with the box: its form's, or those of the
        // nearest panel around it that has any.
        const around = (): Element[] => {
            const selector =
                "button, input[type=submit], input[type=image], input[type=button], [role=button]";
            if (last.form) return [...last.form.querySelectorAll(selector)];
            let panel = last.parentElement;
            for (let step = 0; step < 6 && panel; step += 1, panel = panel.parentElement) {
                const found = [...panel.querySelectorAll(selector)];
                if (found.length > 0) return found;
            }
            return [];
        };
        const button = (): Element | null => {
            const fitting = around().filter(
                (element) =>
                    shown(element) &&
                    !element.hasAttribute("aria-pressed") &&
                    !element.hasAttribute("aria-expanded") &&
                    !notASubmit.test(says(element))
            );
            const after = fitting.filter(
                (element) =>
                    last.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING
            );
            const labelled = after.filter((element) =>
                [
                    element.textContent ?? "",
                    element.getAttribute("aria-label") ?? "",
                    element.getAttribute("title") ?? "",
                    element instanceof HTMLInputElement ? element.value : ""
                ].some((text) => text.trim() !== "")
            );
            return after.find(isSubmitType) ?? fitting.find(isSubmitType) ?? labelled[0] ?? null;
        };
        const disabled = (element: Element): boolean =>
            (element as HTMLButtonElement).disabled === true ||
            element.getAttribute("aria-disabled") === "true";
        const started = Date.now();
        const press = (): void => {
            // The page moved on by itself - a code row that submits on its last
            // digit, a step swapped out - so there is nothing left to press.
            if (!last.isConnected || last.value !== expected) return;
            const found = button();
            if (found && disabled(found) && Date.now() - started < 3000) {
                // Enabled by the page's own check of what was typed, a moment later.
                window.setTimeout(press, 150);
                return;
            }
            if (found) {
                if (!disabled(found)) (found as HTMLElement).click();
                return;
            }
            if (last.form) {
                last.form.requestSubmit();
                return;
            }
            for (const type of ["keydown", "keypress", "keyup"]) {
                last.dispatchEvent(
                    new KeyboardEvent(type, {
                        key: "Enter",
                        code: "Enter",
                        keyCode: 13,
                        which: 13,
                        bubbles: true
                    })
                );
            }
        };
        // After the page has had a moment to take in what was typed: a button a
        // framework enables once the box is valid is still disabled right now.
        window.setTimeout(press, 250);
    }
    return { user: typedUser, pass: typedPass, code: typedCode };
}

/**
 * Type the two strings into a page.
 *
 * `page` is where the request came from, when it came from a page at all. The
 * popup fills the tab in front of it; the inline script fills the page it is
 * running inside, and being handed that rather than looking it up is what stops
 * a fill landing in a different tab than the one somebody pressed in.
 */
async function fill(
    id: string,
    page: PageContext | null = null,
    only: "code" | null = null,
    submit = false
): Promise<messages.Reply> {
    const target = page ?? (await activeTab());
    if (!target) return { ok: false, error: await say("errors.noPageToFill") };
    const running = fillTab(id, target, only, submit);
    filling.set(target.tabId, running);
    try {
        return await running;
    } finally {
        if (filling.get(target.tabId) === running) filling.delete(target.tabId);
    }
}

/** The fill still typing into each tab, so a page asking for the next step waits
 *  for the step it is asking about to have been written. */
const filling = new Map<number, Promise<messages.Reply>>();

/**
 * `only` narrows a fill to the code, for the step that asks for it alone: the
 * name and password were typed on the steps before, and typing them again into
 * whatever boxes a code page also carries is typing into something nobody asked
 * about.
 */
async function fillTab(
    id: string,
    target: PageContext,
    only: "code" | null,
    submit: boolean
): Promise<messages.Reply> {
    const tab = { id: target.tabId, url: target.url };
    const login = (await logins()).find((one) => one.id === id);
    if (!login) return { ok: false, error: await say("errors.itemNotOpen") };

    // Re-checked here, against the tab as it is now: between the popup drawing a
    // list and somebody pressing it, a page can navigate, and a fill must never
    // land on a site the item was not saved for. Through the same function the
    // list was built from, so the two cannot disagree about what belongs where -
    // and it is the one the tests cover.
    if (isBlockedHost(await BLOCKED.getValue(), tab.url)) {
        return { ok: false, error: await say("errors.offForSite") };
    }
    if (!matchesPage(login.uris, tab.url)) {
        return { ok: false, error: await say("errors.notForSite") };
    }

    try {
        // What the page actually found, rather than that the message was
        // delivered. The popup closes itself on success, so a page with no login
        // form on it used to have the popup vanish as though the two strings had
        // been typed into it - and somebody then submits an empty form, or
        // pastes a password into whatever is focused, looking for the one they
        // were told had already been filled in.
        // The code as of now, computed here so the secret it comes from never
        // reaches the page. Worked out even on a page with no code box: which
        // boxes a page has is only known inside it, and a code nobody used is
        // thirty seconds from meaning nothing.
        const code = login.totp ? await totpCode(login.totp).catch(() => null) : null;
        // And each step is submitted once it is typed: a login picked is a
        // sign-in asked for, however many pages the site spreads it over.
        const [outcome] = await browser.scripting.executeScript({
            target: { tabId: tab.id },
            func: typeIntoPage,
            args:
                only === "code"
                    ? [null, null, code, submit]
                    : [login.username, login.password, code, submit, login.email]
        });
        const filled = outcome?.result as
            { user?: boolean; pass?: boolean; code?: boolean } | undefined;
        if (!filled?.user && !filled?.pass && !filled?.code) {
            return { ok: false, error: await say("errors.noLoginForm") };
        }
        // A password went in and the code did not, so the site will ask for it
        // next - on the page the sign-in lands on, or on this one a moment later.
        // Remembered for the tab; the page's own script asks for it when the code
        // box appears.
        //
        // And a name that went in with no password box beside it is the first
        // page of a sign-in that asks for the password on the next: the login
        // somebody picked is remembered for that one too, so they pick once.
        const next =
            filled.pass && !filled.code && login.totp
                ? "code"
                : filled.user && !filled.pass && login.password
                  ? "password"
                  : null;
        if (next !== null) {
            await SECOND_STEP.setValue({
                stage: next,
                tabId: tab.id,
                itemId: login.id,
                url: tab.url,
                until: Date.now() + SECOND_STEP_FOR_MS
            });
        } else if ((await SECOND_STEP.getValue())?.tabId === tab.id) {
            await SECOND_STEP.setValue(null);
        }
        return { ok: true };
    } catch {
        return { ok: false, error: await say("errors.cannotFill") };
    }
}

/**
 * The requests that count as somebody using the vault, and so move its deadline.
 *
 * A badge redrawn because a tab changed is deliberately not on this list: the
 * timeout measures disuse, and browsing with the popup closed is exactly the disuse
 * it is there to measure.
 */
const USES_VAULT = new Set<messages.Request["kind"]>([
    "unlock",
    "switchAccount",
    "sync",
    "items",
    "itemsFor",
    "fill",
    "copy",
    "totpNow",
    "save",
    "changePassword",
    // Saving what was captured is somebody deciding to; being offered it is not.
    // `captured`, `pendingCapture` and `breach` arrive because a page did
    // something, and a timeout that any page could push forward is not a timeout.
    "saveCaptured"
]);

/**
 * Save a new login into the account's OWN vault.
 *
 * Which vault is not a parameter, and that is deliberate rather than unfinished:
 * writing into a shared one means choosing a collection and holding the key for
 * it, and an extension that guessed would put a password somewhere other people
 * can read it. The Polaris screens are where an item goes into a shared vault,
 * and moving one there re-encrypts it under that vault's key.
 *
 * What was typed is checked again here with the same function the popup used. The
 * popup's copy is so the button can say why it is disabled; this one is the one
 * that decides, because a caller is not where a decision is allowed to be final.
 */
async function save(item: {
    readonly name: string;
    readonly username: string;
    readonly password: string;
    readonly uri: string;
    readonly totp?: string;
}): Promise<messages.Reply> {
    const opened = await vault();
    if (!opened) return { ok: false, error: await say("errors.vaultLocked") };

    const intent = readIntendedLogin(item, await words());
    if (!intent.ok) return { ok: false, error: intent.error };

    const origin = await reachOrigin();
    if (!origin) return { ok: false, error: await say("errors.whichPolaris") };
    const base = vaultBase(origin);
    const access = await token(base);
    if (!access) return noToken();

    const { login } = intent;
    const key = opened.key;
    const outcome = await protocol.createLogin(base, access, {
        type: CIPHER_LOGIN,
        name: await encrypt(login.name, key),
        login: {
            username: login.username === null ? null : await encrypt(login.username, key),
            password: login.password === null ? null : await encrypt(login.password, key),
            ...(item.totp === undefined ? {} : { totp: await encrypt(item.totp, key) }),
            // Omitted rather than sent empty: a login saved for no page should have
            // no address, not one that matches nothing and shows as a blank row.
            ...(login.uri === null
                ? {}
                : { uris: [{ uri: await encrypt(login.uri, key), match: null }] })
        }
    });

    if (!outcome.ok) {
        if (outcome.status === null) return { ok: false, error: await say("errors.unreachable") };
        if (outcome.status === 401) return { ok: false, error: await say("errors.sessionEnded") };
        // A 400 here is this client having built the item wrong, which is a defect
        // rather than something the reader can act on - so it is logged with the
        // status and they are told the one useful thing: nothing was saved.
        console.error("polaris: the vault refused a new item, status", outcome.status);
        return { ok: false, error: await say("errors.notSaved") };
    }

    // Straight away rather than on the next poll: the item somebody just saved has
    // to be in the list they are looking at, and the badge has to count it.
    await sync(true);
    return { ok: true, status: await status() };
}

/**
 * Change one login's password, keeping the rest of the item byte for byte.
 *
 * The vault takes an item whole, so the danger here is not the write failing - it
 * is the write succeeding and quietly emptying every field this extension does not
 * model. A login can carry notes, custom fields, an attachment key and a password
 * history; rebuilding one from the reduced shape `readLogin` produces would send
 * nulls for all of them, and nothing on any screen would say so.
 *
 * So the item that goes out is the one that came down from `api/sync`, still
 * encrypted, with three things replaced. Nothing is decrypted to do this except
 * the password being written, and the old one is never decrypted at all: it moves
 * into the history as the ciphertext it already was.
 */
async function changePassword(
    id: string,
    password: string,
    /** A username to give the item at the same time, for one saved without. */
    username?: string
): Promise<messages.Reply> {
    if (password === "") return { ok: false, error: await say("errors.typePassword") };
    // What goes out is built by `lib/item.ts`: the item as it arrived, with the
    // password replaced, the old one moved into its history and the revision this
    // browser last saw attached. It is a module of its own and under test because
    // the vault takes an item whole, so a field left out of it is a field deleted
    // from somebody's vault by a save that reported success.
    return rewriteItem(id, async (item, key) =>
        withNewPassword(
            item,
            await encrypt(password, key),
            new Date().toISOString(),
            username === undefined ? undefined : await encrypt(username, key)
        )
    );
}

/** Give one login its authenticator key, keeping the rest of the item. */
function setTotp(id: string, uri: string): Promise<messages.Reply> {
    return rewriteItem(id, async (item, key) => withTotp(item, await encrypt(uri, key)));
}

/** Send one item back whole, as `build` rewrote it. */
async function rewriteItem(
    id: string,
    build: (item: SyncedItem, key: SymmetricKey) => Promise<SyncedItem>
): Promise<messages.Reply> {
    const opened = await vault();
    if (!opened) return { ok: false, error: await say("errors.vaultLocked") };

    const held = await CIPHERS.getValue();
    const item = held?.ciphers.find((one) => one["id"] === id);
    if (!item) return { ok: false, error: await say("errors.itemMissing") };
    const key = keyFor(item);
    if (!key) return { ok: false, error: await say("errors.noItemKey") };

    const origin = await reachOrigin();
    if (!origin) return { ok: false, error: await say("errors.whichPolaris") };
    const base = vaultBase(origin);
    const access = await token(base);
    if (!access) return noToken();

    const rewritten = await build(item, key);
    const outcome = await protocol.updateLogin(base, access, id, rewritten);

    if (!outcome.ok) {
        if (outcome.status === null) return { ok: false, error: await say("errors.unreachable") };
        if (outcome.status === 401) return { ok: false, error: await say("errors.sessionEnded") };
        if (outcome.status === 409) {
            // Somebody else saved it first. Bring their version down before saying
            // so, because the next thing anybody does is look at the item - and it
            // should be showing what is actually stored by then.
            await sync(true);
            return {
                ok: false,
                error: await say("errors.changedElsewhere")
            };
        }
        console.error("polaris: the vault refused an item update, status", outcome.status);
        return { ok: false, error: await say("errors.notSaved") };
    }

    await sync(true);
    return { ok: true, status: await status() };
}

/** How often the server is asked whether a newer extension has been published:
 *  every few hours, so a release is known about the same day. The server caches
 *  the answer, and `update.checkDue` keeps a worker's own starts from adding to it. */
const UPDATE_EVERY_MINUTES = update.UPDATE_CHECK_EVERY_MINUTES;

/** Long enough for a server on the other side of a tunnel, short enough that a
 *  worker is not held open by it. */
const UPDATE_TIMEOUT_MS = 10_000;

/** How many messages are being answered right now - a fill among them. A
 *  restart waits for none. */
let answering = 0;

/** How long after the popup closes the browser stops listing it as open. */
const POPUP_GONE_MS = 400;

/** Long enough for the reply to a "Start it now" to reach the popup. */
const RESTART_DELAY_MS = 150;

/** One of this extension's own files, as JSON, read from where it is served
 *  from - for an unpacked copy, the folder on disk as it is now. */
async function ownFile(path: string): Promise<unknown> {
    try {
        const response = await fetch(browser.runtime.getURL(`/${path}` as "/popup.html"), {
            cache: "no-store"
        });
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}

/** How this copy was installed, as the browser says. Null when it will not. */
async function installType(): Promise<string | null> {
    return (await browser.management.getSelf().catch(() => null))?.installType ?? null;
}

/** Where the browser fetches new versions of this copy from, or null when it names none. */
async function updateUrl(): Promise<string | null> {
    const self = (await browser.management.getSelf().catch(() => null)) as {
        updateUrl?: unknown;
    } | null;
    return typeof self?.updateUrl === "string" && self.updateUrl !== "" ? self.updateUrl : null;
}

/**
 * A newer version the updater has put on disk, waiting to be started, or null.
 *
 * Only for an unpacked copy: a store install is replaced by the store, and its
 * files are not a folder anybody else writes to.
 */
async function diskVersion(): Promise<string | null> {
    if ((await installType()) !== "development") return null;
    const running = browser.runtime.getManifest().version;
    return selfUpdate.waitingVersion(running, selfUpdate.versionIn(await ownFile("manifest.json")));
}

/** Whether the popup is on screen, over the toolbar or opened as a tab. A
 *  browser without `getContexts` (Firefox) is answered by the other checks. */
async function popupOpen(): Promise<boolean> {
    const runtime = browser.runtime as unknown as {
        getContexts?: (filter: object) => Promise<{ documentUrl?: string }[]>;
    };
    if (typeof runtime.getContexts !== "function") return false;
    const popup = browser.runtime.getURL("/popup.html");
    const found = await runtime.getContexts({}).catch(() => []);
    return found.some((one) => one.documentUrl?.startsWith(popup) === true);
}

/**
 * Restart into the version on disk, if there is one and nothing would be cut
 * short - see `lib/self-update.ts` for what counts.
 */
async function restartIfWaiting(): Promise<void> {
    if (!(await diskVersion())) return;
    const [capture, locked, setup, second, first, waiting, linking, parked] = await Promise.all([
        CAPTURE.getValue(),
        LOCKED_CAPTURE.getValue(),
        TOTP_SETUP.getValue(),
        SECOND_STEP.getValue(),
        FIRST_STEP.getValue(),
        WAITING.getValue(),
        LINK_WAITING.getValue(),
        PARKED.getValue()
    ]);
    const safe = selfUpdate.safeToRestart({
        vaultOpen: (await vault()) !== null || parkedVaults.size > 0,
        accountsParked: parked.length > 0,
        // A login waiting for the unlock is in session memory too: a restart drops it.
        holdingLogin: [capture, locked, setup, second, first].some((held) => held !== null),
        awaitingApproval: waiting?.state === "pending" || linking?.state === "pending",
        popupOpen: await popupOpen(),
        answering: answering > 0
    });
    if (safe) browser.runtime.reload();
}

/** Whether the install script's updater keeps this copy's folder current. */
async function updaterCovers(): Promise<boolean> {
    return selfUpdate.coveredBy(await ownFile(selfUpdate.UPDATER_MARKER));
}

/**
 * Whether the updater keeping this folder says it is not working, or has not
 * run for hours while a newer version is out (`selfUpdate.updaterTrouble`).
 * `behind` is that newer version, not already waiting on disk.
 */
async function updaterTroubleFor(behind: boolean): Promise<selfUpdate.UpdaterTrouble | null> {
    if ((await installType()) !== "development") return null;
    return selfUpdate.updaterTrouble(await ownFile(selfUpdate.UPDATER_MARKER), Date.now(), behind);
}

/** `updaterTroubleFor`, behind the stored notice. */
async function updaterTroubleNow(): Promise<selfUpdate.UpdaterTrouble | null> {
    const held = await UPDATE.getValue();
    const newer =
        held !== null && update.isNewer(held.version, browser.runtime.getManifest().version);
    return updaterTroubleFor(newer && (await diskVersion()) === null);
}

/**
 * The stored notice, as it stands now: gone once this version is the one out,
 * and with how this copy is kept current read again.
 */
async function currentNotice(): Promise<update.UpdateNotice | null> {
    const held = await UPDATE.getValue();
    if (!held || !update.isNewer(held.version, browser.runtime.getManifest().version)) return null;
    const kind = update.effectiveKind(
        update.installKind(
            await installType(),
            await updaterCovers(),
            update.managedByDesktop(),
            await updateUrl()
        ),
        await BEHIND.getValue(),
        Date.now(),
        (await updaterTroubleNow()) !== null
    );
    if (kind === held.kind) return held;
    const current = { ...held, kind };
    await UPDATE.setValue(current);
    await badge();
    return current;
}

/**
 * Ask this Polaris whether a newer extension is out, and remember the answer.
 *
 * The server rather than GitHub, and that is the whole shape of this: the
 * manifest declares no host permission at all, the one origin this extension may
 * reach is the one somebody named, and the dashboard already makes and caches
 * this exact lookup for its own downloads page. Asking GitHub from here would
 * mean a password manager standing on permission to reach a second host, for a
 * version number.
 *
 * How it got here is read at the same moment, because that is what decides what
 * the popup says: a store install is updated by the store, and a copy loaded from
 * disk has to be loaded again. `management.getSelf` is the one method of that API
 * which needs no permission; if it refuses anyway, `noticeFor` reads the absent
 * answer as the manual case, which is the direction that leaves nobody waiting
 * for an update that is never coming.
 *
 * Never throws, and never withdraws a notice it could not re-confirm: it runs
 * from an alarm, and a server that was briefly unreachable is not news that the
 * extension is suddenly current.
 */
async function checkForUpdate(): Promise<boolean> {
    const origin = await reachOrigin();
    if (!origin) return false;
    await CHECKED_AT.setValue(Date.now());
    try {
        const response = await fetch(`${origin}/api/polaris/extension`, {
            signal: AbortSignal.timeout(UPDATE_TIMEOUT_MS),
            credentials: "omit"
        });
        if (!response.ok) return false;
        const answer = (await response.json()) as { version?: unknown; url?: unknown };
        await LATEST.setValue(update.publishedVersion(answer));
        const running = browser.runtime.getManifest().version;
        const found = update.noticeFor(
            answer,
            running,
            await installType(),
            await updaterCovers(),
            update.managedByDesktop(),
            await updateUrl()
        );
        // How long this copy has been behind, so a folder the updater marked as
        // its own stops being promised an update that has not come.
        const now = Date.now();
        const since = update.behindSince(await BEHIND.getValue(), running, found !== null, now);
        await BEHIND.setValue(since);
        // And whether the updater says it has stopped, which is sooner and says why.
        const broken =
            found !== null && (await updaterTroubleFor((await diskVersion()) === null)) !== null;
        await UPDATE.setValue(
            found ? { ...found, kind: update.effectiveKind(found.kind, since, now, broken) } : null
        );
        // The toolbar icon is where somebody with the popup closed finds out.
        await badge();
        return true;
    } catch {
        // Unreachable, or an answer that was not JSON. What is stored stands.
        return false;
    }
}

/**
 * "Check for updates", pressed. A store install asks the store now
 * (`runtime.requestUpdateCheck`, where the browser has it); every copy asks this
 * Polaris for the version that is out, which is how a copy loaded from disk or
 * kept current by the updater hears of one.
 */
async function checkUpdateNow(): Promise<{
    store: "update_available" | "no_update" | "throttled" | null;
    storeVersion: string | null;
    polaris: boolean;
}> {
    const runtime = browser.runtime as unknown as {
        requestUpdateCheck?: () => Promise<
            { status?: unknown; version?: unknown } | [unknown, unknown?]
        >;
    };
    let store: "update_available" | "no_update" | "throttled" | null = null;
    let storeVersion: string | null = null;
    if (
        update.updatedByBrowser(await installType(), await updateUrl()) &&
        typeof runtime.requestUpdateCheck === "function"
    ) {
        try {
            const answer = await runtime.requestUpdateCheck();
            // Chrome answers an object; Firefox has answered `[status, details]`.
            const status = Array.isArray(answer) ? answer[0] : answer?.status;
            const details = (Array.isArray(answer) ? answer[1] : answer) as
                { version?: unknown } | undefined;
            if (status === "update_available" || status === "no_update" || status === "throttled")
                store = status;
            if (typeof details?.version === "string") storeVersion = details.version;
        } catch {
            // Refused or not there: the Polaris answer below still stands.
        }
    }
    return { store, storeVersion, polaris: await checkForUpdate() };
}

/** The check a worker start makes, unless one went out within the hour. */
async function checkForUpdateIfDue(): Promise<void> {
    if (update.checkDue(await CHECKED_AT.getValue(), Date.now())) await checkForUpdate();
}

/**
 * The periodic check, created only when it is missing or on another period.
 *
 * `alarms.create` with a name that exists replaces it and starts its period
 * again, and a manifest v3 worker runs this on every start - many times an hour.
 * Created unconditionally, a period of hours never once came round.
 */
async function scheduleUpdateCheck(): Promise<void> {
    const held = await browser.alarms.get(update.UPDATE_CHECK_ALARM).catch(() => undefined);
    if (!update.alarmNeedsCreating(held)) return;
    await browser.alarms.create(update.UPDATE_CHECK_ALARM, {
        periodInMinutes: UPDATE_EVERY_MINUTES
    });
}

/** Polar using this browser (`lib/polar-browser.ts`): asks for each site when it first needs it. */
const vpn = new BrowserVpn({
    api: browser as unknown as VpnApi,
    route: storage.defineItem<VpnRoute | null>("local:vpn.route", { fallback: null }),
    login: storage.defineItem<VpnLogin | null>("session:vpn.login", { fallback: null }),
    webRtcGuard: storage.defineItem<boolean>("local:vpn.webRtcGuard", { fallback: true }),
    link: async () => ({ origin: await reachOrigin(), token: await LINK_TOKEN.getValue() }),
    origins: polarisOrigins,
    changed: badge,
    perRequest: import.meta.env.BROWSER === "firefox",
    selfId: browser.runtime.id
});
vpn.listen();

const polarBrowser = new PolarBrowser({
    api: browser as unknown as BrowserApi,
    link: async () => ({ origin: await reachOrigin(), token: await LINK_TOKEN.getValue() }),
    say: (which) => say(which === "bar" ? "polar.browserBar" : "polar.stop")
});

browser.runtime.onMessage.addListener((raw, sender, sendResponse): boolean => {
    // Only the extension's own pages may ask for any of this. A page that
    // guessed the extension id gets nothing: anything that is not one of ours is
    // refused before it is parsed.
    if (sender.id !== browser.runtime.id) return false;
    const request = raw as messages.Request;

    // And the id alone is not the boundary, because anything injected into a page
    // carries it too. What separates them is where they speak from: the
    // extension's own pages speak from no tab, and the inline script speaks from
    // the page it is running inside - which is why that page's own address, taken
    // from the browser rather than from the message, is what every answer below
    // is about.
    //
    // A page may ask for `FROM_PAGE` and nothing else. The list is in
    // `lib/messages.ts` with the reasoning for each entry, and everything not on
    // it - the whole vault, any field of any item as a string, the accounts - is
    // refused here before it is read.
    const page: PageContext | null =
        sender.tab?.id !== undefined &&
        typeof sender.url === "string" &&
        /^https?:/i.test(sender.url)
            ? { tabId: sender.tab.id, url: sender.url }
            : null;
    // The popup opened in a tab - where the browser would not open it over the
    // toolbar - is still one of the extension's own pages. Its address is this
    // extension's own origin, which no web page and no content script can have.
    const ours =
        typeof sender.url === "string" && sender.url.startsWith(browser.runtime.getURL("/"));
    if (sender.tab && !ours && (page === null || !messages.FROM_PAGE.has(request.kind))) {
        return false;
    }

    const answer = async (): Promise<messages.Reply> => {
        // "Fill in on web pages" switched off: a page that still runs the script
        // from before (it stays until a reload) is told this site is off, and
        // gets nothing else. Stopping Polar is the one request that is not
        // about filling.
        // And the same for an account that may not use a vault: the page script
        // is not registered for it, and one still running from before is told
        // the site is off, so it marks nothing and offers to save nothing.
        if (
            page &&
            !ours &&
            request.kind !== "polarBrowserStop" &&
            request.kind !== "launcherIndex" &&
            request.kind !== "launcherOpen" &&
            request.kind !== "launcherShow" &&
            (!(await PAGE_FILLING.getValue()) || !(await LINK_VAULT.getValue()))
        ) {
            return request.kind === "blocked"
                ? { ok: true, host: hostOf(page.url), blocked: true }
                : { ok: false, error: await say("errors.offForSite") };
        }
        switch (request.kind) {
            case "launcherIndex":
                return launcherEntries();

            case "launcherShow": {
                // Only into the top frame of the tab that asked, which is where
                // the key was pressed (launcher.ts ignores frames).
                if (!sender.tab?.id) return { ok: false, error: "" };
                await browser.scripting
                    .executeScript({
                        target: { tabId: sender.tab.id, frameIds: [0] },
                        files: ["/launcher-ui.js"]
                    })
                    .catch(() => undefined);
                return { ok: true };
            }

            case "launcherOpen": {
                const home = await currentOrigin();
                const origin = home ? readOrigin(home) : null;
                if (!origin || typeof request.href !== "string" || !launcherPath(request.href))
                    return { ok: false, error: await say("launcher.unreachable") };
                await browser.tabs.create({ url: `${origin}${request.href}` });
                return { ok: true };
            }

            case "status":
                // Asked at most once a minute, and never awaited: the popup draws
                // from what is held, and a connection that ended a moment ago
                // shows as ended on the next draw rather than holding this one up
                // behind a request to a server that may be unreachable.
                void checkLinkNow(LINK_CHECK_FLOOR_MS);
                return { ok: true, status: await status() };

            case "statusChecked":
                await checkLinkNow();
                return { ok: true, status: await status() };

            case "connect": {
                const origin = readOrigin(request.typed);
                if (!origin) return { ok: false, error: await say("errors.notAnAddress") };
                // Checked, never requested: asking is the popup's job because only
                // a user gesture may ask, and this worker has none. What is left
                // here is the decision - a caller saying it was granted is not
                // the same as the browser having granted it.
                if (!(await holdsOrigin(origin))) {
                    return {
                        ok: false,
                        error: await say("errors.noPermission")
                    };
                }
                const refusal = await notPolaris(origin);
                if (refusal) return { ok: false, error: refusal };
                // Through the same door as switching servers, so an address
                // somebody has been signed in on before brings that account back
                // rather than a second, empty session beside it.
                await inTurn(() => bringServer(origin));
                // Who it is, asked now over the address that was just typed, so
                // its local addresses are known before the day they are needed.
                await learnOver(origin, true).catch(() => undefined);
                return { ok: true, status: await status() };
            }

            case "link": {
                const origin = await currentOrigin();
                if (!origin) return { ok: false, error: await say("errors.whichPolaris") };
                // The same id the vault's clients are known by, so a browser that
                // was signed in to a vault before connections existed is adopted
                // by the connection rather than turning up twice.
                const known = await device();
                const opened = await link.openLink(origin, {
                    id: known.identifier,
                    name: known.name
                });
                if (!opened) {
                    return {
                        ok: false,
                        error: await say("errors.serverTooOld")
                    };
                }
                await LINK_WAITING.setValue({
                    deviceCode: opened.deviceCode,
                    userCode: opened.userCode,
                    pollMs: opened.pollMs,
                    until: readExpiry(opened.expiresAt),
                    state: "pending"
                });
                startLinking();
                // Opened here rather than in the popup: opening a tab is what
                // closes the popup, so this worker is the only thing that can
                // still be listening when somebody presses yes.
                const tab = await openApproval(`${origin}${opened.approveUrl}`);
                const held = await LINK_WAITING.getValue();
                if (held?.deviceCode === opened.deviceCode) {
                    await LINK_WAITING.setValue({ ...held, tab });
                }
                return {
                    ok: true,
                    waiting: "pending",
                    userCode: opened.userCode,
                    pollMs: opened.pollMs
                };
            }

            case "linkCheck": {
                const waiting = await LINK_WAITING.getValue();
                if (!waiting) {
                    return {
                        ok: true,
                        waiting: "none",
                        userCode: null,
                        pollMs: link.DEFAULT_POLL_MS
                    };
                }
                const { state, userCode, pollMs } = waiting;
                if (state === "pending") {
                    // A worker that came back since has no loop running; starting
                    // it is what turns this into an answer rather than a wait
                    // nothing will ever end.
                    startLinking();
                    return { ok: true, waiting: "pending", userCode, pollMs };
                }
                // Reported once and then forgotten: what follows every state
                // below is asking again, not waiting longer.
                await LINK_WAITING.setValue(null);
                return { ok: true, waiting: state, userCode, pollMs };
            }

            case "linkCancel": {
                await LINK_WAITING.setValue(null);
                return { ok: true };
            }

            case "unlink": {
                const [origin, token] = await Promise.all([reachOrigin(), LINK_TOKEN.getValue()]);
                // Told, then forgotten. What makes it real here is the forgetting,
                // so a server that could not be reached does not keep this browser
                // connected to something somebody has finished with.
                if (origin && token) await link.endLink(origin, token);
                await dropLink();
                return { ok: true, status: await status() };
            }

            case "authorize": {
                const origin = await currentOrigin();
                if (!origin) return { ok: false, error: await say("errors.whichPolaris") };
                // The connection comes first. A vault is something a connected
                // extension is let into, so being let into one without a
                // connection would be the old way round - and the server binds
                // the two, so a token it does not recognize is refused there too.
                const connection = await LINK_TOKEN.getValue();
                if (!connection) {
                    return { ok: false, error: await say("errors.connectFirst") };
                }
                return requestVault(origin, connection);
            }

            case "authorizeCheck": {
                const waiting = await WAITING.getValue();
                if (!waiting) {
                    return {
                        ok: true,
                        waiting: "none",
                        userCode: null,
                        pollMs: protocol.DEFAULT_POLL_MS
                    };
                }
                const { state, userCode, pollMs } = waiting;
                // Read, never asked of the server here. The loop above is what polls,
                // and a second poller would spend the same claim budget twice as fast
                // for an approval only one of them could be handed.
                if (state === "pending") {
                    // A worker that came back since has no loop running; starting it
                    // is what turns that into an answer rather than a wait nothing
                    // will ever end.
                    startCollecting();
                    return { ok: true, waiting: "pending", userCode, pollMs };
                }

                // Reported once and then forgotten, because every state below is an
                // end: what follows is asking again, not waiting longer.
                await WAITING.setValue(null);
                if (state === "lost") {
                    return { ok: false, error: await say("errors.lostRequest") };
                }
                if (state === "unreadable") {
                    return { ok: false, error: await say("errors.cannotOpenReply") };
                }
                if (state === "accountless") {
                    // What came back cannot say why the account half was missing,
                    // so this does not guess: naming the update alone would send
                    // somebody whose account simply lost vault access round the
                    // same refusal forever, updating something already current.
                    return {
                        ok: false,
                        error: await say("errors.vaultWithoutAccount")
                    };
                }
                return { ok: true, waiting: state, userCode, pollMs };
            }

            case "authorizeCancel": {
                // The key material goes with the request: somebody who canceled is
                // not waiting on it, and the loop stops on its next look.
                await abandonRequest();
                return { ok: true };
            }

            case "unlock": {
                const opened = await inTurn(() => unlock(request.password));
                if (!opened.ok)
                    return { ok: false, error: unlockRefusal(opened.reason, await words()) };
                // Deliberately not waited on - an unlock should not sit on the
                // network - but still in a turn, or the items it brings down could
                // land after a switch and be read as the incoming account's.
                void inTurn(async () => {
                    await sync(false);
                    await weighWaiting();
                });
                await badge();
                if (ours) void leaveUnlockTab(sender.tab?.id);
                return { ok: true, status: await status() };
            }

            case "lock":
                await inTurn(async () => {
                    open = null;
                    // The other accounts' keys with it. This is a demand rather than a
                    // deadline, and a switch that landed straight inside another vault
                    // would answer a different question than the one the button asks:
                    // being set aside is disuse, and so is being locked.
                    parkedVaults.clear();
                    await Promise.all([
                        CAPTURE.setValue(null),
                        LOCKED_CAPTURE.setValue(null),
                        TOTP_SETUP.setValue(null)
                    ]);
                    await LOCK_AT.setValue(null);
                });
                await badge();
                return { ok: true, status: await status() };

            case "signOut": {
                await inTurn(async () => {
                    // Which account is leaving, read before anything is cleared - its
                    // key must not stay in the map for a session that has ended.
                    const leaving = await activeAccount();
                    if (leaving) parkedVaults.delete(leaving.id);
                    // Anything in flight goes too: a request still being collected
                    // would hand this browser back into an account somebody has just
                    // signed out of.
                    await clearActive();
                    await forgetOrigin();

                    // Signing out of one account is not signing out of the rest. The
                    // one set aside most recently takes its place, because somebody
                    // who leaves this account means to be left in the one they were
                    // in before it - and the alternative is a switcher that empties
                    // itself on the way past. The list is in the order accounts were
                    // parked in, so that one is the last of it rather than the first:
                    // taking the first drops somebody, on their third account, into
                    // whichever they have been away from longest.
                    const waitingAccounts = await PARKED.getValue();
                    const next = waitingAccounts[waitingAccounts.length - 1];
                    if (next) {
                        await PARKED.setValue(waitingAccounts.slice(0, -1));
                        await makeActive(next);
                        await sync(true);
                    }
                    await badge();
                });
                return { ok: true, status: await status() };
            }

            case "switchAccount": {
                const moved = await inTurn(async () => {
                    const parked = await PARKED.getValue();
                    const move = accounts.takeAccount(parked, request.id);
                    // Asked for an account that is not here: a second window can have
                    // signed out of it since this popup drew its list.
                    if (!move) return false;
                    await parkActive(move.rest);
                    await makeActive(move.taken);
                    // Its items were cleared with the switch, so they are fetched now
                    // rather than leaving somebody looking at an empty vault until
                    // they think to press Sync.
                    await sync(true);
                    await badge();
                    return true;
                });
                if (!moved) return { ok: false, error: await say("errors.notSignedInHere") };
                return { ok: true, status: await status() };
            }

            case "addAccount": {
                await inTurn(async () => {
                    // Set aside rather than signed out: the point is a second account,
                    // and the first has to still be there to go back to.
                    await parkActive(await PARKED.getValue());
                    await clearActive();
                    // The connection was parked with it a line above. Emptying the
                    // slot is what makes the second account connect as itself: left
                    // here, the first account's token would be sent to have the
                    // second account's vault approved, and the approval would be
                    // refused as an extension connected to another account.
                    await forgetLink();
                    // The address is deliberately kept, so this lands on "Sign in with
                    // Polaris" rather than on "which Polaris". A second account is
                    // usually on the same server, and clearing it would spend a
                    // permission prompt asking for an origin the browser has already
                    // granted - a browser allows one request per gesture.
                    await badge();
                });
                return { ok: true, status: await status() };
            }

            case "forgetServer": {
                // Refused while somebody is signed in, because the session would be
                // left with no address to reach its own server at.
                if (await REFRESH.getValue()) {
                    return { ok: false, error: await say("errors.signOutFirst") };
                }
                await inTurn(async () => {
                    // A connection with no vault yet is set aside with the server
                    // rather than left in the slot, where the next address typed
                    // would be sent this one's token. The server stays on the list.
                    await parkActive(await PARKED.getValue());
                    await clearActive();
                    await forgetLink();
                    await forgetOrigin();
                });
                return { ok: true, status: await status() };
            }

            case "addServer": {
                const origin = readOrigin(request.typed);
                if (!origin) return { ok: false, error: await say("errors.notAnAddress") };
                const name = servers.normalizeServerName(request.name ?? "");
                if (servers.serverNameProblem(name)) {
                    return {
                        ok: false,
                        error: await say("errors.serverNameTooLong", {
                            max: servers.SERVER_NAME_MAX
                        })
                    };
                }
                // Checked, never requested - the popup asked, from the press.
                if (!(await holdsOrigin(origin))) {
                    return { ok: false, error: await say("errors.noPermission") };
                }
                // An access link: the popup kept its credential while checking it, so
                // the address is asked afresh rather than from an answer without it.
                if (parseAccessLink(request.typed)) serverCheck.forget(origin);
                const refusal = await notPolaris(origin);
                if (refusal) return { ok: false, error: refusal };
                await inTurn(async () => {
                    await bringServer(origin);
                    if (!name) return;
                    const saved = servers.withServer(await savedServers(), origin);
                    await saveServers(servers.renameServer(saved, origin, name));
                });
                return { ok: true, status: await status() };
            }

            case "switchServer": {
                if (!(await listedServer(request.origin))) {
                    return { ok: false, error: await say("errors.unknownServer") };
                }
                if (!(await holdsOrigin(request.origin))) {
                    return { ok: false, error: await say("errors.noPermission") };
                }
                await inTurn(() => bringServer(request.origin));
                return { ok: true, status: await status() };
            }

            case "renameServer": {
                const name = servers.normalizeServerName(request.name);
                if (servers.serverNameProblem(name)) {
                    return {
                        ok: false,
                        error: await say("errors.serverNameTooLong", {
                            max: servers.SERVER_NAME_MAX
                        })
                    };
                }
                if (!(await listedServer(request.origin))) {
                    return { ok: false, error: await say("errors.unknownServer") };
                }
                // A server shown from an account alone - an install from before
                // the list - is added to it by being named.
                const saved = servers.withServer(await savedServers(), request.origin);
                await saveServers(servers.renameServer(saved, request.origin, name));
                return { ok: true, status: await status() };
            }

            case "removeServer": {
                await inTurn(() => removeServer(request.origin));
                await badge();
                return { ok: true, status: await status() };
            }

            case "importHosts": {
                const text = HOST_LIST_TEXT.safeParse(request.text);
                const incoming = text.success ? readHostList(text.data) : null;
                if (!incoming) return { ok: false, error: await say("errors.notAHostList") };
                // Merged in turn, so a rename or an add sent at the same moment
                // is never written over by a list read before it. No permission
                // is asked for: `grant` does that on the switch to each one.
                const imported = await inTurn(async () => {
                    const merged = mergeHostLists(
                        await savedServers(),
                        incoming,
                        servers.SERVERS_MAX
                    );
                    if (merged.added + merged.named > 0) {
                        await saveServers(servers.readServers(merged.hosts));
                    }
                    return { added: merged.added, named: merged.named, skipped: merged.skipped };
                });
                return { ok: true, imported };
            }

            case "setShelf": {
                // Only an organization the account is in, as the server last said.
                const orgs = await LINK_ORGS.getValue();
                const orgId = request.orgId;
                if (orgId !== null && !orgs.some((org) => org.id === orgId)) {
                    return { ok: false, error: await say("errors.notInOrg") };
                }
                await LINK_SHELF.setValue(orgId);
                return { ok: true, status: await status() };
            }

            case "sync":
                if (await inTurn(() => sync(true))) return { ok: true, status: await status() };
                // Out of reach rather than empty-handed: said so, session kept.
                return (await UNREACHABLE.getValue()) && (await REFRESH.getValue())
                    ? { ok: false, error: await say("errors.vaultUnreachable") }
                    : { ok: false, error: await say("errors.nothingBack") };

            case "itemsFor": {
                // Said, rather than answered with an empty list: a locked vault
                // under the box read as "nothing saved for this site", which is
                // wrong and sends somebody off to save a login they already have.
                if (!(await vault())) {
                    return { ok: false, error: await say("errors.yourVaultLocked"), locked: true };
                }
                // Anything saved elsewhere since the last look - a login added in
                // Polaris a moment ago - is in this list rather than the next one.
                await freshBeforeListing();
                const vaults = await vaultNames();
                // The page's own address where a page asked, never the one it
                // named: an inline script that could ask about another site would
                // be a site reading which logins exist for somewhere else.
                const url = page?.url ?? request.url;
                return {
                    ok: true,
                    items: (await onOpenShelf(await forUrl(url))).map((login) =>
                        summarize(login, vaults)
                    )
                };
            }

            case "items": {
                await freshBeforeListing();
                const all = await onOpenShelf(await logins());
                // Matched the way somebody actually remembers a login rather than
                // by a run of characters, and ranked as well as filtered. Both
                // rules, and what a one-letter query does about them, are in
                // `search`.
                const found = searchLogins(all, request.query);
                {
                    const vaults = await vaultNames();
                    return {
                        ok: true,
                        items: found.slice(0, 100).map((login) => summarize(login, vaults))
                    };
                }
            }

            case "totpNow": {
                // Computed here and handed over as six digits with the seconds
                // left, so the secret stays in this worker and the popup holds
                // only something that expires on its own.
                const login = (await logins()).find((one) => one.id === request.id);
                // Asked by a page, it is a code about to be typed into that page,
                // so the item has to be one saved for it - the same rule a fill
                // is held to, and for the same reason.
                if (page && (!login || !matchesPage(login.uris, page.url))) {
                    return { ok: false, error: await say("errors.notForSite") };
                }
                if (!login?.totp) return { ok: false, error: await say("errors.noCode") };
                const code = await totpCode(login.totp);
                if (!code) return { ok: false, error: await say("errors.badAuthenticator") };
                return { ok: true, code, remaining: totpRemaining(login.totp) };
            }

            case "secondStepCode": {
                if (!page) return { ok: false, error: await say("errors.noPage") };
                // The password's fill may still be typing on a page that swaps in
                // the code box the moment it is submitted.
                await filling.get(page.tabId);
                const held = stepFor(await SECOND_STEP.getValue(), page, Date.now(), "code");
                if (!held) return { ok: false, error: await say("errors.noCodeWaiting") };
                // Once: the box that asked gets it, and a second code box on the
                // same page is somebody's own to fill.
                await SECOND_STEP.setValue(null);
                const login = (await logins()).find((one) => one.id === held.itemId);
                if (!login?.totp || !matchesPage(login.uris, page.url)) {
                    return { ok: false, error: await say("errors.notForSite") };
                }
                // Typed and submitted here, like the steps before it, so the
                // page is never handed the code to do it with.
                return fill(held.itemId, page, "code", true);
            }

            case "continueSignIn": {
                if (!page) return { ok: false, error: await say("errors.noPage") };
                await filling.get(page.tabId);
                const held = stepFor(await SECOND_STEP.getValue(), page, Date.now(), "password");
                if (!held) return { ok: false, error: await say("errors.nothingWaiting") };
                // Once, like the code: a second password box on the same page is
                // somebody's own. The fill itself is held to every rule any fill
                // is - the site switched off, the item saved for this page - and
                // it is what remembers the code step, when the login has one.
                await SECOND_STEP.setValue(null);
                return fill(held.itemId, page, null, true);
            }

            case "openUnlock":
                // Only while there is something to unlock: an open vault has
                // nothing to show behind the popup that the page's list lacks.
                if (!(await vault())) await askToUnlock();
                return { ok: true };

            case "identities":
            case "identity": {
                // Somebody's own details, so held to what a fill is: an open
                // vault, and a page whose site has not been switched off.
                if (!(await vault())) return { ok: false, error: await say("errors.unlockFirst") };
                if (!page || (await blockedHere(page.url)).blocked) {
                    return { ok: false, error: await say("errors.offForSite") };
                }
                const found = await shelfIdentities();
                if (request.kind === "identities") {
                    if (found.length > 0) {
                        const names = await vaultNames();
                        return {
                            ok: true,
                            identities: found.map((one) => identity.cardOf(one, names))
                        };
                    }
                    // A shelf with no identity still has somebody signed in.
                    const own = await ownIdentity();
                    return {
                        ok: true,
                        identities: own
                            ? [identity.accountCard(own, await say("inline.accountIdentity"))]
                            : []
                    };
                }
                // Only one the menu could have offered: on the open shelf, or the
                // account's own when that shelf has none.
                const values =
                    request.id === messages.ACCOUNT_IDENTITY
                        ? found.length === 0
                            ? await ownIdentity()
                            : null
                        : (found.find((one) => one.id === request.id)?.values ?? null);
                return values
                    ? { ok: true, identity: values }
                    : { ok: false, error: await say("errors.identityGone") };
            }

            case "menuTarget":
                await fitMenu(request.password ? "password" : "text");
                return { ok: true };

            case "blocked":
                return { ok: true, ...(await blockedHere(page?.url)) };

            case "breach": {
                // Asked of this deployment's own server, which is the only origin
                // this extension may reach - and what leaves the browser is five
                // characters of a hash. Unknown answers are unknown, never safe.
                const origin = await reachOrigin();
                if (!origin) return { ok: true, count: null };
                return { ok: true, count: await breachCount(origin, request.password) };
            }

            case "captured":
                return page
                    ? capture(page, request)
                    : { ok: false, error: await say("errors.noPage") };

            case "pendingCapture": {
                if (!page) return { ok: false, error: await say("errors.noPage") };
                return { ok: true, offer: await inTurn(() => pendingOffer(page)) };
            }

            case "saveCaptured":
                return page
                    ? inTurn(() => saveCaptured(page, request))
                    : { ok: false, error: await say("errors.noPage") };

            case "totpSeen":
                return page
                    ? totpSeen(page, request)
                    : { ok: false, error: await say("errors.noPage") };

            case "totpPending":
                return page
                    ? { ok: true, setup: await inTurn(() => describeSetup(page)) }
                    : { ok: false, error: await say("errors.noPage") };

            case "totpSave":
                return page
                    ? inTurn(() => totpSave(page, request.create === true))
                    : { ok: false, error: await say("errors.noPage") };

            case "totpDismiss": {
                // Kept, marked, so the page's next change does not offer it again.
                const held = page ? await setupFor(page) : null;
                if (held) await TOTP_SETUP.setValue({ ...held, dismissed: true });
                return { ok: true };
            }

            case "dismissCapture": {
                await Promise.all([CAPTURE.setValue(null), LOCKED_CAPTURE.setValue(null)]);
                // "Never here" is the same instruction the popup's switch gives,
                // so it is kept in the same place and honored by everything that
                // reads it - no suggestions, no badge, nothing to fill.
                if (request.never && page) {
                    const host = hostOf(page.url);
                    const held = await BLOCKED.getValue();
                    if (host && !held.includes(host)) await BLOCKED.setValue([...held, host]);
                    await badge();
                }
                return { ok: true };
            }

            case "updateStatus":
                // Read, never checked here: the popup asking is not a reason to
                // make a request, and the alarm is what keeps this current.
                // What the popup is told is the stored notice brought up to date
                // with what is known locally: nothing once this version is the
                // one out (a restart into it leaves the old notice behind), and
                // how it gets here read again, since the install script may have
                // started keeping this copy current since the notice was made.
                return {
                    ok: true,
                    update: await currentNotice(),
                    pending: await diskVersion(),
                    latest: await LATEST.getValue(),
                    dismissed: await DISMISSED.getValue(),
                    updater: await updaterTroubleNow()
                };

            case "checkUpdate":
                return {
                    ok: true,
                    checked: await checkUpdateNow(),
                    update: await currentNotice(),
                    pending: await diskVersion(),
                    latest: await LATEST.getValue(),
                    dismissed: await DISMISSED.getValue(),
                    updater: await updaterTroubleNow()
                };

            case "dismissUpdate": {
                // Said once per version: the next release is announced again.
                const version = VERSION_TEXT.safeParse(request.version);
                if (!version.success) return { ok: false, error: "" };
                await DISMISSED.setValue(version.data);
                await badge();
                return { ok: true };
            }

            case "openExtensionsPage": {
                // Chromium only: Firefox refuses to open its add-ons debugging
                // page from an extension, and the popup says where it is instead.
                const page = update.extensionsPage(import.meta.env.BROWSER, browser.runtime.id);
                if (!page) return { ok: false, error: "" };
                const opened = await browser.tabs.create({ url: page }).catch(() => null);
                return opened ? { ok: true } : { ok: false, error: "" };
            }

            case "restartNow": {
                // Only into a version that is actually waiting: a restart with
                // nothing new on disk would be a sign-out for nothing.
                if (!(await diskVersion())) return { ok: true };
                // After the answer has gone, so the popup is not left waiting on a
                // worker that no longer exists.
                setTimeout(() => browser.runtime.reload(), RESTART_DELAY_MS);
                return { ok: true };
            }

            case "setTimeout": {
                const chosen = readTimeout(request.timeoutMs);
                await TIMEOUT.setValue(chosen);
                // Applied to the vault that is open right now rather than at the
                // next use: somebody who has just shortened this means it, and
                // leaving the standing deadline alone would keep the vault open for
                // exactly the length they were trying to get away from.
                if (open) await LOCK_AT.setValue(deadlineFrom(Date.now(), chosen));
                return { ok: true, status: await status() };
            }

            case "setBlocked": {
                const host =
                    typeof request.host === "string" && request.host !== ""
                        ? request.host
                        : (await blockedHere()).host;
                if (!host) return { ok: false, error: await say("errors.noSiteToSwitch") };
                const held = await BLOCKED.getValue();
                const without = held.filter((entry) => entry !== host);
                await BLOCKED.setValue(request.blocked ? [...without, host] : without);
                await badge();
                return { ok: true, ...(await blockedHere()) };
            }

            case "vpn":
                return { ok: true, vpn: await vpn.state() };

            case "vpnConnect": {
                if (!ours) return { ok: false, error: await say("errors.serverSilent") };
                const node = (await vpn.state()).nodes.find((one) => one.id === request.nodeId);
                if (!node?.browser) return { ok: false, error: await say("vpn.refused.notReady") };
                const outcome = await vpn.connect(node);
                if (!outcome.ok)
                    return { ok: false, error: await say(`vpn.refused.${outcome.code}`) };
                return { ok: true, vpn: await vpn.state() };
            }

            case "vpnDisconnect":
                if (!ours) return { ok: false, error: await say("errors.serverSilent") };
                await vpn.disconnect();
                return { ok: true, vpn: await vpn.state() };

            case "vpnReclaim": {
                if (!ours) return { ok: false, error: await say("errors.serverSilent") };
                const outcome = await vpn.reclaim();
                if (!outcome.ok)
                    return { ok: false, error: await say(`vpn.refused.${outcome.code}`) };
                return { ok: true, vpn: await vpn.state() };
            }

            case "vpnWebRtc":
                if (!ours || typeof request.on !== "boolean")
                    return { ok: false, error: await say("errors.serverSilent") };
                await vpn.setWebRtcGuard(request.on);
                return { ok: true, vpn: await vpn.state() };

            case "polarBrowser":
                return { ok: true, polarBrowser: await polarBrowser.status() };

            case "forgetPolarSites":
                await polarBrowser.forgetSites(
                    typeof request.site === "string" ? request.site : undefined
                );
                return { ok: true, polarBrowser: await polarBrowser.status() };

            case "polarBrowserGrant":
                // Only the extension's own grant window answers the question.
                if (!ours) return { ok: false, error: await say("errors.serverSilent") };
                polarBrowser.answer(request.id, request.grant);
                return { ok: true };

            case "polarBrowserStop":
                await polarBrowser.stop();
                return { ok: true };

            case "startInline": {
                // Manifest v2 has no `scripting` namespace at all, so on Firefox
                // this is a feature the browser does not have rather than one that
                // failed - and the sentence says which.
                if (!browser.scripting?.registerContentScripts) {
                    return { ok: false, error: await say("errors.noInline") };
                }
                await syncAutofill();
                // Switched off in settings: the sync above took it out, and
                // nothing goes into the open tab either.
                if (!(await PAGE_FILLING.getValue())) return { ok: true };
                const target = await activeTab();
                // And into the tab that is already open, because registering only
                // covers the next load: without this, turning it on does nothing
                // visible until somebody reloads the page they were looking at.
                if (target) {
                    await browser.scripting
                        .executeScript({ target: { tabId: target.tabId }, files: ["/autofill.js"] })
                        .catch(() => undefined);
                }
                return { ok: true };
            }

            case "fill":
                return fill(request.id, page, null, true);

            // Both end in a sync, so both write the items of whichever account was
            // in front when they started - which has to still be the one in front
            // when they land.
            case "save":
                return inTurn(() => save(request));

            case "changePassword":
                return inTurn(() => changePassword(request.id, request.password));

            case "siteLogo": {
                if (!ours || typeof request.host !== "string") return { ok: true, logo: null };
                const [origin, key] = await Promise.all([reachOrigin(), ACCOUNT_KEY.getValue()]);
                if (!origin || !key) return { ok: true, logo: null };
                return { ok: true, logo: await siteLogos.siteLogo(origin, key, request.host) };
            }

            case "copy": {
                const login = (await logins()).find((one) => one.id === request.id);
                if (!login) return { ok: false, error: await say("errors.itemNotOpen") };
                // The popup writes to the clipboard itself, from the gesture that
                // asked for it: a worker has no document to copy from, and the
                // value crosses to a page of ours rather than to a web page.
                // The code, never the secret. `login.totp` is the `otpauth` value
                // the vault stores, and handing that over as "the code" was a
                // button that copied something no site will accept - and that
                // somebody might then paste somewhere it does not belong.
                const value =
                    request.field === "username"
                        ? login.username || login.email
                        : request.field === "password"
                          ? login.password
                          : login.totp
                            ? await totpCode(login.totp)
                            : null;
                return value
                    ? { ok: true, value }
                    : { ok: false, error: await say("errors.nothingToCopy") };
            }
        }
    };

    // Answered through the callback, with `return true` to hold the channel open -
    // never by returning the promise. Firefox accepts a returned promise here;
    // Chrome ignores it and closes the channel immediately, so every request the
    // popup ever made would resolve to `undefined` and the extension would look
    // like it does nothing at all. WXT ships no polyfill over that difference:
    // `browser` is the native object.
    // Answered first, and only then is the deadline moved. After rather than
    // before, because a request that arrives past the deadline has to find the
    // vault locked: pushing it forward first would mean the act of asking kept the
    // vault open, which is every timeout undone by the thing it was measuring.
    const answerAndTouch = async (): Promise<messages.Reply> => {
        answering++;
        try {
            const reply = await answer();
            if (USES_VAULT.has(request.kind)) await touch();
            return reply;
        } finally {
            answering--;
        }
    };

    void answerAndTouch()
        .catch(async (error: unknown): Promise<messages.Reply> => {
            console.error("polaris: the vault worker could not answer:", error);
            return { ok: false, error: await say("errors.wentWrong") };
        })
        .then(sendResponse);
    return true;
});

/**
 * Fill from the keyboard, on the page in front of somebody.
 *
 * The best match for the tab, which is the same order the popup shows, so the
 * shortcut and the list agree about what "the login for this page" means.
 *
 * Silent when the vault is locked or nothing matches: a shortcut that answered by
 * demanding a master password would be a keystroke that opens a password prompt
 * somebody did not ask for, and one that filled the only item it could find on a
 * page it was not saved for would be worse.
 */
async function fillFromKeyboard(command: string): Promise<void> {
    if (command !== "fill-login" || !(await vault())) return;
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !/^https?:/i.test(tab.url)) return;
    const best = (await forUrl(tab.url))[0];
    if (best) await fill(best.id);
}

/**
 * Type a value into the box somebody right-clicked.
 *
 * Self-contained for the same reason as `typeIntoPage`: the browser serializes
 * it and runs it in the frame the click was in, where it can see nothing of this
 * file. The right-click has already put the focus on that box, so the box is
 * the focused one. A new password also goes into the password box after it when
 * that one is empty and in the same form - the confirmation. A code split into
 * one box per digit is spread across the row.
 *
 * It submits nothing: one value typed into one box somebody pointed at is not
 * a login picked, and the rest of the form is still theirs to finish.
 */
function typeIntoFocused(value: string, mode: "password" | "code" | "text"): boolean {
    const active = document.activeElement;
    const put = (field: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
        const proto =
            field instanceof HTMLTextAreaElement
                ? HTMLTextAreaElement.prototype
                : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, text);
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
    };

    if (active instanceof HTMLElement && active.isContentEditable) {
        return document.execCommand("insertText", false, value);
    }
    if (!(active instanceof HTMLInputElement) && !(active instanceof HTMLTextAreaElement))
        return false;
    if (active.disabled || active.readOnly) return false;

    if (mode === "code" && active instanceof HTMLInputElement && active.maxLength === 1) {
        const single = (root: ParentNode): HTMLInputElement[] =>
            [...root.querySelectorAll("input")].filter((one) => one.maxLength === 1);
        let row: HTMLInputElement[] = [];
        for (let node = active.parentElement; node; node = node.parentElement) {
            const near = single(node);
            if (near.length - near.indexOf(active) >= value.length || node === active.form) {
                row = near;
                break;
            }
        }
        const from = row.indexOf(active);
        const digits = row.slice(from, from + value.length);
        if (digits.length === value.length) {
            digits.forEach((box, index) => put(box, value.charAt(index)));
            return true;
        }
    }

    put(active, value);
    if (mode === "password" && active instanceof HTMLInputElement && active.type === "password") {
        const boxes = [...document.querySelectorAll<HTMLInputElement>("input[type=password]")];
        const next = boxes[boxes.indexOf(active) + 1];
        if (next && next.value === "" && next.form === active.form) put(next, value);
        // Tell the page script, which runs in this same extension world where a
        // site was granted: the password is then the one its generator shows on
        // this box, and offered for saving straight away. The name is
        // `GENERATED_HOOK` in `lib/submit-signals.ts`, written out because this
        // function is sent to the page on its own.
        const told = (globalThis as Record<string, unknown>)["polarisGeneratedIn"];
        if (typeof told === "function") told(active, value);
    }
    return true;
}

/**
 * Open the popup, for an entry that needs the vault while it is locked.
 *
 * The toolbar popup is where the vault is unlocked, and a right-click is a
 * gesture the browser accepts for opening it. A browser without the call, or one
 * that refuses it (Firefox, asked from a page's list rather than a gesture), gets
 * the same popup in a tab instead.
 */
async function askToUnlock(): Promise<void> {
    const api = browser as unknown as Record<
        "action" | "browserAction",
        { openPopup?: () => Promise<void> } | undefined
    >;
    const action = api.action ?? api.browserAction;
    const opened = await Promise.resolve()
        .then(() => action?.openPopup?.())
        .then(
            () => action?.openPopup !== undefined,
            () => false
        );
    if (opened) return;
    const url = browser.runtime.getURL("/popup.html");
    const [from] = await browser.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    const tab = await browser.tabs
        .create({ url, ...(from?.id !== undefined ? { openerTabId: from.id } : {}) })
        .catch(() => null);
    if (tab?.id !== undefined)
        await UNLOCK_TAB.setValue({ tabId: tab.id, returnTo: from?.id ?? null });
}

/**
 * Close the popup's tab once it has unlocked, and put somebody back on the page
 * they came from - which is where the logins it just opened are for.
 */
async function leaveUnlockTab(tabId: number | undefined): Promise<void> {
    const held = await UNLOCK_TAB.getValue();
    if (tabId === undefined || held?.tabId !== tabId) return;
    await UNLOCK_TAB.setValue(null);
    const tab = await browser.tabs.get(tabId).catch(() => null);
    await browser.tabs.remove(tabId).catch(() => undefined);
    if (tab?.active && held.returnTo !== null) {
        await browser.tabs.update(held.returnTo, { active: true }).catch(() => undefined);
    }
}

/** Run the typing function in the frame that was clicked. */
async function typeInFrame(
    tabId: number,
    frameId: number | undefined,
    value: string,
    mode: "password" | "code" | "text"
): Promise<void> {
    await browser.scripting
        .executeScript({
            target: { tabId, frameIds: [frameId ?? 0] },
            func: typeIntoFocused,
            args: [value, mode]
        })
        .catch(() => undefined);
}

/**
 * Do what a right-click entry says.
 *
 * Every entry is held to the rules the page's own list is: nothing on a site
 * that was switched off, a login or a code only from an item saved for the site
 * in front of you, and the vault's contents only while it is open.
 */
async function fromMenu(
    entry: string | number,
    tab: { id?: number; url?: string } | undefined,
    frameId: number | undefined,
    frameUrl: string | undefined
): Promise<void> {
    const here = frameId ? frameUrl : tab?.url;
    if (tab?.id === undefined || !tab.url || !here) return;
    if (![tab.url, here].every((url) => /^https?:/i.test(url))) return;
    const blocked = await BLOCKED.getValue();
    if (isBlockedHost(blocked, tab.url) || isBlockedHost(blocked, here)) return;
    const page = { tabId: tab.id, url: tab.url };

    // A menu made before the account lost its vault, clicked before it was made
    // again: nothing, rather than the popup opening on a vault it cannot have.
    if (!(await LINK_VAULT.getValue())) return;

    if (entry === MENU.generate) {
        // Needs no vault: the generator is pure, and a password made for a form
        // is offered for saving when the form goes, like one typed by hand.
        const options = readGeneratorOptions(
            await storage.getItem<unknown>(GENERATOR_KEY).catch(() => null)
        );
        const value = generatePassword(options);
        if (value) await typeInFrame(tab.id, frameId, value, "password");
        return;
    }

    if (!(await vault())) {
        await askToUnlock();
        return;
    }

    if (entry === MENU.fill) {
        const best = (await forUrl(page.url))[0];
        if (best) await fill(best.id, page);
        else await askToUnlock();
        return;
    }

    if (entry === MENU.code) {
        const login = (await forUrl(here)).find((one) => one.totp);
        const code = login?.totp ? await totpCode(login.totp) : null;
        if (code) await typeInFrame(tab.id, frameId, code, "code");
        return;
    }

    if (entry === MENU.email) {
        const account = await readAccount();
        const email = account?.email ?? (await EMAIL.getValue());
        if (email) await typeInFrame(tab.id, frameId, email, "text");
    }
}

/**
 * Put Polaris's entries in the browser's right-click menu on editable boxes.
 *
 * Removed and made again on every start, because creating an id that already
 * exists is an error and the entries outlive the worker. A browser with no menu
 * API - none ships without one, but the build's stand-in has none - gets none.
 */
async function setupMenus(): Promise<void> {
    const menus = browser.contextMenus;
    if (!menus) return;
    await menus.removeAll();
    fitted = null;
    const t = await words();
    // The vault's entries only for an account that may use a vault, and Polar's
    // only for one that can use Polar. Neither is no menu at all: a "Polaris"
    // entry with nothing in it would be an entry that only says "not for you".
    const plan = menuPlan(polarAllowed, t, vaultAllowed);
    const [first, ...rest] = plan.contexts;
    if (first === undefined) return;
    // i18n-ignore the product's name
    menus.create({ id: MENU.root, title: "Polaris", contexts: [first, ...rest] });
    for (const entry of plan.vault) {
        menus.create({
            id: entry.id,
            parentId: MENU.root,
            title: entry.title,
            contexts: ["editable"]
        });
    }
    for (const entry of plan.polar) {
        menus.create({
            id: entry.id,
            parentId: MENU.root,
            title: entry.title,
            contexts: [entry.context]
        });
    }
}

/** Title the entries again in the reader's words, after the account's language
 *  changed. Only the titles: which of them show is `fitMenu`'s. */
async function retitleMenus(): Promise<void> {
    const menus = browser.contextMenus;
    if (!menus) return;
    const t = await words();
    await Promise.all(
        [...menuEntries(t), ...polarMenuEntries(t)].map((entry) =>
            Promise.resolve(menus.update(entry.id, { title: entry.title })).catch(() => undefined)
        )
    );
}

/*
 * Polar from the keyboard and the right-click menu.
 *
 * Both have to decide inside the gesture - a side panel opens only in the same
 * turn as the press, with nothing awaited before it - so what they decide from
 * is kept here, in memory, and kept current: the Polaris deployments this
 * browser knows (whose pages carry Polar of their own), the scope chosen in
 * settings, and which panels are open (each holds a port to the worker while it
 * is). When the worker has just been woken by the press itself and has not read
 * them yet, it opens the panel, and the panel finds out it is on a Polaris tab
 * and hands over (`bounce` below) - so the press still lands in the right place.
 */

/** The Polaris deployments this browser knows, once read. */
let knownPolaris: string[] = [];
/** The scope chosen in settings, once read. */
let panelScope: polar.PanelScope = "all";
/** Whether the connected account may use Polar, once read: yes until known. */
let polarAllowed = true;
/** Whether the connected account may use a vault, as `LINK_VAULT` last said -
 *  kept here for the menus, which are made without awaiting anything. */
let vaultAllowed = true;

/** The menus made again one at a time: making an id that exists is an error. */
let menusTurn: Promise<void> = Promise.resolve();
function rebuildMenus(): Promise<void> {
    menusTurn = menusTurn.then(setupMenus).catch(() => undefined);
    return menusTurn;
}

const PANEL_SCOPE = storage.defineItem<polar.PanelScope>(polar.PANEL_SCOPE_KEY, {
    fallback: "all"
});

/** Something a right-click asked that a panel still has to hand its chat. */
const PENDING_ASK = storage.defineItem<
    (polar.PolarAsk & { at: number; tabId?: number; windowId?: number }) | null
>("session:polar.pendingAsk", { fallback: null });
/** How long a waiting question is worth handing over: a panel opens in well under it. */
const ASK_FOR_MS = 30_000;

/** Open panels by port: the window they are in, and the tab when one is a tab's own. */
const panels = new Map<
    { postMessage(message: polar.PanelMessage): void },
    { windowId: number | null; tabId: number | null }
>();

/** Whether a panel at `where` is the one beside `tab`: its own, or the window's shared one. */
function panelBeside(
    where: { windowId: number | null; tabId: number | null },
    tab: { id?: number; windowId?: number }
): boolean {
    return where.tabId !== null ? where.tabId === tab.id : where.windowId === tab.windowId;
}

/** Whether a panel is open where `tab` is. */
function panelFor(tab: { id?: number; windowId?: number }): boolean {
    for (const where of panels.values()) if (panelBeside(where, tab)) return true;
    return false;
}

/** Hand a question to the panel open beside `tab`, or keep it for the one opening there. */
function askPanel(tab: { id?: number; windowId?: number }, ask: polar.PolarAsk): void {
    let handed = false;
    for (const [port, where] of panels) {
        if (!panelBeside(where, tab)) continue;
        port.postMessage({ kind: "ask", ...ask });
        handed = true;
    }
    void PENDING_ASK.setValue(
        handed ? null : { ...ask, at: Date.now(), tabId: tab.id, windowId: tab.windowId }
    );
}

/** Close the panel open where `tab` is: the browser's own call where it has one
 *  (Chrome 141), and the panel closing itself everywhere else. */
function closePanel(tab: { id?: number; windowId?: number }): void {
    for (const [port, where] of panels) {
        if (panelBeside(where, tab)) port.postMessage({ kind: "close" });
    }
    const side = (browser as unknown as { sidePanel?: polar.SidePanelApi }).sidePanel;
    if (side?.close && tab.windowId !== undefined) {
        side.close(
            panelScope === "tab" && tab.id !== undefined
                ? { tabId: tab.id }
                : { windowId: tab.windowId }
        ).catch(() => undefined);
    }
}

/**
 * The toolbar button in the season's dress (`lib/season-icon`), settled across
 * every Polaris this browser knows. `browserAction` on Firefox's manifest v2.
 */
const refreshSeasonIcon = seasonIcon.createSeasonIcon({
    origins: polarisOrigins,
    fetch: (input, init) => fetch(input, init),
    now: () => new Date(),
    rasterize: seasonIcon.rasterize,
    setIcon: async (details) => {
        const api = browser as unknown as Record<
            "action" | "browserAction",
            { setIcon?: (details: seasonIcon.IconDetails) => Promise<void> } | undefined
        >;
        await (api.action ?? api.browserAction)?.setIcon?.(details);
    }
});

/** Read what the decisions above are made from, and keep it current. */
function followPolar(): void {
    const readOrigins = (): void =>
        void polarisOrigins()
            .then((origins) => (knownPolaris = origins))
            .catch(() => undefined);
    readOrigins();
    watchPolarisOrigins(readOrigins);
    // Polar's right-click entries follow whether the account may use it.
    const followAccess = (allowed: boolean | null): void => {
        const next = allowed !== false;
        if (next === polarAllowed) return;
        polarAllowed = next;
        void rebuildMenus();
    };
    void LINK_POLAR.getValue().then(followAccess);
    LINK_POLAR.watch(followAccess);
    // And the vault's: its right-click entries, the script that marks fields on
    // pages, and an open vault for an account that has just lost it.
    const followVault = (allowed: boolean | null): void => {
        const next = allowed !== false;
        if (next === vaultAllowed) return;
        vaultAllowed = next;
        void rebuildMenus();
        void syncAutofill();
        void syncLauncher();
        if (!next) void closeForbiddenVault();
    };
    void LINK_VAULT.getValue().then(followVault);
    LINK_VAULT.watch(followVault);
    void PANEL_SCOPE.getValue().then((scope) => applyPanelScope(polar.readPanelScope(scope)));
    PANEL_SCOPE.watch((scope) => applyPanelScope(polar.readPanelScope(scope)));
}

/**
 * Put the browser's side panel in the chosen scope. Shared: one panel the whole
 * window keeps as tabs change. Per tab: the shared one switched off, so a panel
 * exists only on a tab it was opened on and the browser hides it everywhere
 * else. Chrome has no call that hands a tab back to the shared panel, so a tab
 * opened per tab before a switch back to shared keeps its own until it closes.
 */
function applyPanelScope(scope: polar.PanelScope): void {
    panelScope = scope;
    const side = (browser as unknown as { sidePanel?: polar.SidePanelApi }).sidePanel;
    side?.setOptions({ path: polar.PANEL_PAGE, enabled: scope === "all" }).catch(() => undefined);
}

/**
 * The shortcut, or a right-click entry with something to ask. Synchronous up to
 * the browser call.
 */
function polarFrom(
    tab: { id?: number; windowId?: number; url?: string } | undefined,
    ask: polar.PolarAsk | null
): void {
    if (!tab) return;
    const route = polar.routeFor(tab, knownPolaris, panelFor(tab));
    // An account Polar is not for: a Polaris page shows it no Polar to open,
    // and nothing is asked. Elsewhere the bare shortcut still opens the panel,
    // where the dashboard says Polar is not available to this account.
    if (!polarAllowed && (route === "polaris" || ask)) return;
    if (route === "polaris" && tab.id !== undefined) {
        polar.sendToPolarisTab(browser, tab.id, polar.polarisCommand(ask ?? undefined));
        return;
    }
    if (polar.isFirefox(browser)) {
        const sidebar = (
            browser as unknown as {
                sidebarAction: { open(): Promise<void>; toggle?(): Promise<void> };
            }
        ).sidebarAction;
        // The sidebar is the window's and Firefox knows whether it is open, so
        // the bare shortcut toggles it; a question only ever opens it.
        if (!ask && sidebar.toggle) sidebar.toggle().catch(() => undefined);
        else sidebar.open().catch(() => undefined);
    } else if (route === "close" && !ask) {
        // A question goes to the panel that is open; only the bare shortcut
        // closes it.
        closePanel(tab);
        return;
    } else {
        polar.openPolarFor(browser, tab, panelScope);
    }
    // A panel already open takes it now; one opening asks for it when ready.
    if (ask) askPanel(tab, ask);
}

/** A right-click on one of Polar's entries. The panel opens first, in the gesture;
 *  the question is worded after, in the reader's words. */
function polarFromMenu(
    id: Parameters<typeof polarAskFor>[0],
    click: MenuClick,
    tab: { id?: number; windowId?: number; url?: string } | undefined
): void {
    if (!tab || !polarAllowed) return;
    const english = polarAskFor(id, click);
    if (!english) return;
    if (polar.isPolarisTab(tab.url, knownPolaris) && tab.id !== undefined) {
        const tabId = tab.id;
        void words().then((t) =>
            polar.sendToPolarisTab(
                browser,
                tabId,
                polar.polarisCommand(polarAskFor(id, click, t) ?? english)
            )
        );
        return;
    }
    polarFrom(tab, english);
    // Worded again in the reader's language, replacing the English stand-in.
    void words().then((t) => {
        const ask = polarAskFor(id, click, t);
        if (ask) askPanel(tab, ask);
    });
}

/** A panel opening, closing, or finding itself on a Polaris tab. */
function onPanelPort(port: {
    name: string;
    postMessage(message: polar.PanelMessage): void;
    onMessage: { addListener(listener: (message: unknown) => void): void };
    onDisconnect: { addListener(listener: () => void): void };
}): void {
    if (port.name !== polar.PANEL_PORT) return;
    port.onMessage.addListener((raw) => {
        const message = raw as polar.PanelMessage;
        if (message?.kind === "hello") {
            const where = { windowId: message.windowId, tabId: message.tabId };
            panels.set(port, where);
            // A question asked from a right-click beside this panel that is still fresh.
            void PENDING_ASK.getValue().then((ask) => {
                if (!ask || Date.now() - ask.at > ASK_FOR_MS) return;
                if (!panelBeside(where, { id: ask.tabId, windowId: ask.windowId })) return;
                void PENDING_ASK.setValue(null);
                port.postMessage({ kind: "ask", quote: ask.quote, draft: ask.draft });
            });
            return;
        }
        if (message?.kind === "bounce" && typeof message.tabId === "number") {
            // Opened on a Polaris tab before the worker knew it was one: the
            // panel closes itself, and the page's own Polar gets the press.
            const tabId = message.tabId;
            void PENDING_ASK.getValue().then((ask) => {
                const fresh = ask && Date.now() - ask.at <= ASK_FOR_MS ? ask : null;
                if (fresh) void PENDING_ASK.setValue(null);
                polar.sendToPolarisTab(
                    browser,
                    tabId,
                    polar.polarisCommand(
                        fresh ? { quote: fresh.quote, draft: fresh.draft } : undefined
                    )
                );
            });
        }
    });
    port.onDisconnect.addListener(() => panels.delete(port));
}

/** Keep a tab's own panel off a Polaris page, in the per-tab scope: there the
 *  page's Polar is the one to use. */
function fitTabPanel(tabId: number, url: string | undefined): void {
    if (panelScope !== "tab") return;
    const side = (browser as unknown as { sidePanel?: polar.SidePanelApi }).sidePanel;
    if (side && polar.isPolarisTab(url, knownPolaris)) {
        side.setOptions({ tabId, enabled: false }).catch(() => undefined);
    }
}

/** What the entries were last fitted to, so a hover over a box of the same kind costs nothing. */
let fitted: MenuTarget | null = null;

/** Show the entries that fit the box the pointer is over. */
async function fitMenu(target: MenuTarget): Promise<void> {
    const menus = browser.contextMenus;
    if (!menus || target === fitted) return;
    fitted = target;
    const shown = visibleEntries(target);
    await Promise.all(
        MENU_ENTRIES.map((entry) =>
            Promise.resolve(menus.update(entry.id, { visible: shown[entry.id] })).catch(
                () => undefined
            )
        )
    );
}

/** Keep the badge honest as somebody moves around, and the items with it: coming
 *  back from saving a login in Polaris is a tab switch, and so is the moment
 *  somebody is about to use it. */
browser.tabs.onActivated.addListener(() => {
    void badge();
    void freshen();
});
browser.tabs.onUpdated.addListener((id, change) => {
    if (change.url) fitTabPanel(id, change.url);
    if (change.url || change.status === "complete") void badge();
    if (change.status === "complete") void freshen();
});
/** A closed tab's waiting code step goes with it. */
browser.tabs.onRemoved.addListener((id) => {
    void SECOND_STEP.getValue().then((held) => {
        if (held?.tabId === id) void SECOND_STEP.setValue(null);
    });
});

/**
 * Whether somebody switched on "Show Polaris on every site" in the popup. The
 * popup writes it, under the same key, from the gesture that requested the
 * grant; this only reads it. See `injectableOrigins` for why it is an answer of
 * its own rather than read off the grant.
 */
const EVERYWHERE = storage.defineItem<boolean>("local:inline.everywhere", { fallback: true });

/** The settings screen's "Fill in on web pages". Off registers nothing anywhere. */
const PAGE_FILLING = storage.defineItem<boolean>(PAGE_FILLING_KEY, { fallback: true });

/** The id the inline script is registered under, so the old registration can be
 *  found and replaced rather than piling up. */
const AUTOFILL_ID = "polaris-autofill";

/**
 * Keep the inline login script registered for the sites somebody has granted.
 *
 * The script is built as an unlisted file with no manifest entry, so nothing is
 * injected anywhere until this runs - which is what lets the extension offer
 * filling inside a page while still asking, at install time, for access to no
 * site at all. What it may run on is `injectableOrigins`, and the rule that a
 * broad grant is never registered on lives there.
 *
 * The old registration is removed first: registering an id that already exists
 * fails the whole call rather than replacing it, so a worker that came back
 * would otherwise register nothing and say nothing.
 *
 * Firefox gets no inline filling for now. Manifest v2 has no `scripting`
 * namespace, and the check below is what makes that a feature this browser does
 * not have rather than a worker that throws on startup and takes the vault with
 * it. Everything else - the popup, the keyboard fill - is unaffected.
 */
async function syncAutofill(): Promise<void> {
    if (!browser.scripting?.registerContentScripts) return;
    const [held, home] = await Promise.all([
        browser.permissions.getAll().catch(() => ({ origins: [] as string[] })),
        currentOrigin()
    ]);
    const matches = injectableOrigins(held.origins ?? [], home, await EVERYWHERE.getValue());
    // Polaris's own pages stay out of a broad registration too, for the reason
    // `injectableOrigins` leaves them out of a narrow one.
    const homeOrigin = home ? readOrigin(home) : null;

    await browser.scripting.unregisterContentScripts({ ids: [AUTOFILL_ID] }).catch(() => undefined);
    if (matches.length === 0 || !(await PAGE_FILLING.getValue())) return;
    if (!(await LINK_VAULT.getValue())) return;
    await browser.scripting
        .registerContentScripts([
            {
                id: AUTOFILL_ID,
                js: ["autofill.js"],
                matches,
                ...(homeOrigin ? { excludeMatches: [`${homeOrigin}/*`] } : {}),
                runAt: "document_idle",
                persistAcrossSessions: true
            }
        ])
        .catch(() => undefined);
}

/** The id the page code check is registered under. */
const INTEGRITY_ID = "polaris-integrity";

/**
 * Keep the page code check (`src/entrypoints/integrity.ts`) registered on every
 * Polaris server somebody added, and only there. Always on: it is what stands
 * between a changed page and a password typed into it (docs/integrity.md).
 * Firefox has no runtime registration under manifest v2, as for filling.
 */
async function syncIntegrity(): Promise<void> {
    if (!browser.scripting?.registerContentScripts) return;
    const servers = await savedServers().catch(() => []);
    const matches = [
        ...new Set(
            servers
                .map((server) => originPattern(server.origin))
                .filter((p): p is string => p !== null)
        )
    ];
    await browser.scripting
        .unregisterContentScripts({ ids: [INTEGRITY_ID] })
        .catch(() => undefined);
    if (matches.length === 0) return;
    await browser.scripting
        .registerContentScripts([
            {
                id: INTEGRITY_ID,
                js: ["integrity.js"],
                matches,
                runAt: "document_idle",
                persistAcrossSessions: true
            }
        ])
        .catch(() => undefined);
}

/**
 * The page check's question. Answered only for a page whose own address - taken
 * from the browser, not the message - is one of the saved servers, so no other
 * site can use this to make the worker fetch anything.
 */
async function answerIntegrity(
    raw: unknown,
    senderUrl: string | undefined
): Promise<IntegrityReply> {
    let origin: string;
    try {
        origin = new URL(senderUrl ?? "").origin;
    } catch {
        return { ok: false };
    }
    const servers = await savedServers().catch(() => []);
    if (!servers.some((server) => server.origin === origin)) return { ok: false };
    const files = readFiles((raw as { files?: unknown }).files);
    if (!files) return { ok: false };
    // A page on plain http has no WebCrypto: its files are hashed here.
    const hashed = await Promise.all(
        files.map(async (file) => {
            if (file.digest) return file;
            try {
                const response = await fetch(`${origin}${servedPath(file.path)}`, {
                    credentials: "omit",
                    cache: "force-cache"
                });
                return {
                    path: file.path,
                    digest: await responseDigest(file.path, response)
                };
            } catch {
                return file;
            }
        })
    );
    const verdict = await checkPage(
        origin,
        hashed.filter((file) => file.digest !== ""),
        (raw as { build?: unknown }).build
    );
    return {
        ok: true,
        verdict,
        words: {
            title: await say("integrity.title"),
            body: await say("integrity.body"),
            files: await say("integrity.files"),
            dismiss: await say("integrity.dismiss")
        },
        outdated: {
            body: await say("integrity.outdated"),
            reload: await say("integrity.reload"),
            later: await say("integrity.later")
        }
    };
}

browser.runtime.onMessage.addListener((raw, sender, sendResponse): boolean => {
    if (sender.id !== browser.runtime.id || (raw as { kind?: unknown })?.kind !== INTEGRITY_CHECK)
        return false;
    if (sender.tab?.id === undefined || sender.frameId !== 0) return false;
    void answerIntegrity(raw, sender.url).then(sendResponse, () => sendResponse({ ok: false }));
    return true;
});

/**
 * A statement for the page's session check that this extension runs in this
 * browser: asked of the server with the connection's own token, and only for a
 * page of the server it is connected to - the address taken from the browser,
 * not the message.
 */
async function answerAttest(senderUrl: string | undefined): Promise<SessionAttestReply> {
    try {
        const origin = new URL(senderUrl ?? "").origin;
        const [home, token] = await Promise.all([currentOrigin(), LINK_TOKEN.getValue()]);
        if (!token || !home || readOrigin(home) !== origin) return { attestation: null };
        const response = await fetch(`${origin}/api/extension/session/attest`, {
            method: "POST",
            credentials: "omit",
            headers: { authorization: `Bearer ${token}` }
        });
        if (!response.ok) return { attestation: null };
        const body = (await response.json()) as { attestation?: unknown };
        return {
            attestation:
                typeof body.attestation === "string" ? body.attestation.slice(0, 200) : null
        };
    } catch {
        return { attestation: null };
    }
}

browser.runtime.onMessage.addListener((raw, sender, sendResponse): boolean => {
    if (sender.id !== browser.runtime.id || (raw as { kind?: unknown })?.kind !== SESSION_ATTEST)
        return false;
    if (sender.tab?.id === undefined || sender.frameId !== 0) return false;
    void answerAttest(sender.url).then(sendResponse, () => sendResponse({ attestation: null }));
    return true;
});

/** The id the on-page launcher is registered under. */
const LAUNCHER_ID = "polaris-launcher";

/**
 * Keep the on-page launcher (`src/entrypoints/launcher.ts`) registered where its
 * settings say: every page this extension may reach, minus the Polaris instance
 * and the skipped sites, or only the kept ones. Off registers nothing. Firefox
 * has no runtime registration under manifest v2, as for filling.
 */
async function syncLauncher(): Promise<void> {
    if (!browser.scripting?.registerContentScripts) return;
    const [held, home, settings] = await Promise.all([
        browser.permissions.getAll().catch(() => ({ origins: [] as string[] })),
        currentOrigin(),
        launcherStore.readLauncher(browser).catch(() => null)
    ]);
    await browser.scripting.unregisterContentScripts({ ids: [LAUNCHER_ID] }).catch(() => undefined);
    if (!settings) return;
    const homeOrigin = home ? readOrigin(home) : null;
    const { matches, excludeMatches } = launcherStore.launcherPatterns(
        held.origins ?? [],
        settings,
        homeOrigin
    );
    if (matches.length === 0) return;
    await browser.scripting
        .registerContentScripts([
            {
                id: LAUNCHER_ID,
                js: ["launcher.js"],
                matches,
                ...(excludeMatches.length > 0 ? { excludeMatches } : {}),
                runAt: "document_idle",
                persistAcrossSessions: true
            }
        ])
        .catch(() => undefined);
}

/** The launcher's index, kept briefly so opening it in one tab after another
 *  does not ask the instance every time. */
let launcherIndex: { origin: string; at: number; entries: messages.LauncherEntry[] } | null = null;
const LAUNCHER_INDEX_TTL_MS = 30_000;

/** A path on the instance, and nothing that could leave it ("//host", "javascript:"). */
function launcherPath(href: string): boolean {
    return /^\/(?![/\\])/.test(href) && !/[\u0000-\u001f]/.test(href);
}

/** What the on-page launcher lists: the dashboard palette's own index for this
 *  browser's Polaris session, with "Open Polaris" first. */
async function launcherEntries(): Promise<messages.Reply> {
    const home = await currentOrigin();
    const origin = home ? readOrigin(home) : null;
    if (!origin) return { ok: false, error: await say("launcher.unreachable") };
    const words: messages.LauncherWords = {
        placeholder: await say("launcher.placeholder"),
        empty: await say("launcher.empty"),
        results: await say("launcher.results"),
        hintMove: await say("launcher.hintMove"),
        hintClose: await say("launcher.hintClose"),
        close: await say("launcher.close")
    };
    const first: messages.LauncherEntry = {
        label: await say("launcher.openPolaris"),
        context: "",
        href: "/"
    };
    const fresh =
        launcherIndex &&
        launcherIndex.origin === origin &&
        Date.now() - launcherIndex.at < LAUNCHER_INDEX_TTL_MS;
    if (fresh && launcherIndex)
        return { ok: true, launcher: { entries: [first, ...launcherIndex.entries], words } };
    try {
        // The browser's own Polaris session, as the dashboard's palette asks: the
        // extension's account key reaches the vault only.
        const reply = await fetch(`${origin}/api/search`, {
            signal: AbortSignal.timeout(10_000),
            credentials: "include",
            cache: "no-store"
        });
        if (reply.status === 401) {
            const signIn: messages.LauncherEntry = {
                label: await say("launcher.signIn"),
                context: "",
                href: "/"
            };
            return { ok: true, launcher: { entries: [signIn], words } };
        }
        if (!reply.ok) return { ok: false, error: await say("launcher.unreachable") };
        const body = (await reply.json()) as { resources?: unknown };
        const text = (value: unknown, max: number): string =>
            typeof value === "string" ? value.slice(0, max) : "";
        const entries = (Array.isArray(body.resources) ? body.resources : [])
            .map((raw) =>
                typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {}
            )
            .map((raw) => ({
                label: text(raw.label, 200),
                context: text(raw.context, 200),
                href: text(raw.href, 2048)
            }))
            .filter((entry) => entry.label !== "" && launcherPath(entry.href));
        launcherIndex = { origin, at: Date.now(), entries };
        return { ok: true, launcher: { entries: [first, ...entries], words } };
    } catch {
        return { ok: false, error: await say("launcher.unreachable") };
    }
}

export default defineBackground(() => {
    // Every request the worker makes to an address reached by an access link
    // carries its credential (`lib/access-link`).
    void installIpAccessFetch();
    // The hosts list brought up to date with what this browser already holds -
    // the address in front written onto it for an install from before the list.
    // In a turn, so it cannot interleave with a switch the popup asks for.
    void inTurn(() => settleSavedServers());

    // The sites this may run inside, kept current. Once at startup because a
    // grant made while the worker was recycled is one nothing else would notice,
    // and on every change because the browser's own extension settings page can
    // give and take access without this extension being asked.
    void syncAutofill();
    void syncLauncher();
    void syncIntegrity();
    browser.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes["servers.list"]) void syncIntegrity();
    });
    browser.permissions.onAdded.addListener(() => void syncAutofill());
    browser.permissions.onAdded.addListener(() => void syncLauncher());
    browser.permissions.onRemoved.addListener(() => void syncLauncher());
    browser.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes[launcherStore.LAUNCHER_KEY.slice("local:".length)])
            void syncLauncher();
    });
    browser.permissions.onRemoved.addListener(() => void syncAutofill());

    // Registered here rather than beside the others above, and not by preference:
    // WXT evaluates this module during the build against a stand-in browser that
    // implements no `commands`, so a top-level registration throws there and takes
    // the build with it. Inside this function it runs when the worker starts,
    // which is still synchronous registration - what manifest v3 requires of a
    // listener that has to survive the worker being recycled.
    browser.commands.onCommand.addListener((command, tab) => {
        // Nothing awaited first: a side panel opens only inside the gesture.
        if (command === polar.OPEN_POLAR) polarFrom(tab, null);
        else void fillFromKeyboard(command);
    });

    // Polar's state, read once and followed (see `polarFrom`), and the ports
    // open panels hold - registered here for the same reason as the command.
    followPolar();
    browser.runtime.onConnect.addListener((port) => {
        if (port.name === selfUpdate.POPUP_PORT) {
            // Closed: a version waiting on disk starts now, if nothing else holds
            // it, rather than at the next alarm. A beat later, so the browser has
            // stopped listing the popup as open.
            port.onDisconnect.addListener(() => {
                setTimeout(() => void restartIfWaiting(), POPUP_GONE_MS);
            });
            return;
        }
        onPanelPort(port as never);
    });

    // The right-click entries, registered here for the same reason as the
    // command above: the build's stand-in browser has no menu API.
    void rebuildMenus();
    browser.contextMenus?.onClicked.addListener((info, tab) => {
        // Polar's entries decide in the gesture, like the shortcut.
        if (isPolarEntry(info.menuItemId)) return polarFromMenu(info.menuItemId, info, tab);
        void fromMenu(info.menuItemId, tab, info.frameId, info.frameUrl);
    });

    // The deadline is enforced on a period, not only when something asks. On
    // Firefox nothing else would: a persistent background page goes on holding the
    // key with no request ever arriving, so a vault left open at lunchtime has to
    // lock itself. A minute is finer than the shortest length on offer, and on
    // manifest v3 this mostly finds the worker was recycled long ago - which is the
    // same lock, arrived at for free.
    browser.alarms.create("vault-lock", { periodInMinutes: 1 });
    // And a far slower one, for a question whose answer changes a few times a
    // year. An extension loaded by hand never updates itself, so this is the only
    // thing that would ever tell somebody they are months behind.
    void scheduleUpdateCheck();
    // And at browser start, whenever the last check was: a browser closed all
    // weekend has not heard anything since.
    browser.runtime.onStartup.addListener(() => void checkForUpdate());
    // And the one that makes ending a connection from Polaris mean something in
    // this browser: there is nothing to push it here, so it has to ask.
    browser.alarms.create("link-check", { periodInMinutes: LINK_CHECK_MINUTES });
    // And Polar's poll, restarted if a recycle took it: half a minute is the
    // shortest period Chrome honors. It does nothing while Polar is off.
    browser.alarms.create(POLAR_BROWSER_ALARM, { periodInMinutes: 0.5 });
    void polarBrowser.loop();
    // And the season on the toolbar button: asked now, whenever the servers
    // change, and every few hours so the dress comes and goes with its dates.
    browser.alarms.create(seasonIcon.SEASON_ICON_ALARM, {
        periodInMinutes: seasonIcon.SEASON_ICON_EVERY_MINUTES
    });
    void refreshSeasonIcon();
    watchPolarisOrigins(() => void refreshSeasonIcon());
    browser.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name === seasonIcon.SEASON_ICON_ALARM) {
            void refreshSeasonIcon();
            return;
        }
        if (alarm.name === POLAR_BROWSER_ALARM) {
            void polarBrowser.loop();
            return;
        }
        if (alarm.name === update.UPDATE_CHECK_ALARM) {
            void checkForUpdate();
            return;
        }
        if (alarm.name === "link-check") {
            void refreshLink(true);
            return;
        }
        if (alarm.name !== "vault-lock") return;
        void (async () => {
            const wasOpen = open !== null;
            // `vault()` is what locks it; this only has to notice that it did, so
            // the badge stops offering counts for a vault nobody can read.
            if (!(await vault()) && wasOpen) await badge();
            // And, while it is open, whatever changed elsewhere: a browser left on
            // one page all afternoon still has today's logins when it is used.
            void freshen();
            // A session kept through a refresh that could not reach Polaris is
            // asked about again, open or locked, until it gets an answer.
            if (await UNREACHABLE.getValue()) void inTurn(() => sync(false));
            // The accounts set aside keep their own deadlines, and nothing else
            // ever looks at them: a switch that never comes refuses an expired
            // vault it is not holding, which is not the same as not holding it.
            sweepParkedVaults(Date.now());
            // And a request somebody went off to approve is collected by a loop in
            // this worker, which a recycle takes with it. Restarted here so it
            // reaches an answer - it finds the private half gone and says so -
            // rather than leaving a code waiting on nothing.
            if (await WAITING.getValue()) startCollecting();
            // The connection's own request is collected by a loop in this worker
            // too, and a recycle takes that with it.
            if (await LINK_WAITING.getValue()) startLinking();
            // And a newer version the updater put in this folder, started once
            // nothing would be cut short by it. Last, so everything above has
            // had its say about what is in flight.
            await restartIfWaiting();
        })();
    });

    // Nothing else to do on install. The keys are not here yet and asking for them
    // before somebody opens the popup would be asking the browser to hold a
    // master password, which is the one thing this design refuses.
    void badge();
    // Except this, which needs no key and nothing typed: a browser that starts
    // once a day would otherwise wait for the alarm's whole period before finding
    // out anything at all. Held to once an hour, because a worker starts far
    // more often than that.
    void checkForUpdateIfDue();
    // And this, which is what a browser that was disconnected while it was closed
    // finds out on the way back up.
    void refreshLink(true);
    // And a version put on disk while the worker was not running.
    void restartIfWaiting();
});
