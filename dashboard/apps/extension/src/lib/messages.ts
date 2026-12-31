/**
 * What the popup and the page may ask the background worker for.
 *
 * The shape of this file is the extension's security boundary, so it is a closed
 * list rather than a channel. The background holds the keys and the token; the
 * popup and the content script hold neither and cannot be made to - the most a
 * page can get back is the two strings it was going to be typed anyway, for the
 * item somebody chose, on the site that was already in front of them.
 *
 * In particular there is no message that answers with the vault key, the master
 * password hash, or a decrypted item the caller did not ask for by id. A page is
 * hostile by default: anything a content script holds, the page can read.
 */

import type { VpnState } from "@/lib/vpn";
import type { UpdateNotice } from "@/lib/update";
import type { UpdaterTrouble } from "@/lib/self-update";
import type { ServerRef } from "@/lib/servers";
import type { ReachStatus } from "@/lib/local-address";
import { ENGLISH, type Words } from "@/lib/words";

/** The id of the identity made from the signed-in account, offered when the
 *  open shelf holds no identity of its own. */
export const ACCOUNT_IDENTITY = "account";

/** One identity in the sign-up menu: enough to choose it, nothing more. */
export interface IdentityCard {
    readonly id: string;
    readonly name: string;
    /** The email it carries, or the name when it has none. */
    readonly detail: string;
    /** The one this person fills sign-ups with in its vault. */
    readonly isDefault: boolean;
    /** Which vault it is in, as named in plain text, or null for their own. */
    readonly vault: string | null;
    /** What it holds for the boxes a menu is opened on, so the menu can show
     *  each identity's own email, phone or address before one is picked. Never
     *  anything a sign-up form has no box for. */
    readonly preview: IdentityPreview;
}

/** The few values of an identity its menu row can lead with. Empty where unset. */
export interface IdentityPreview {
    readonly email: string;
    readonly phone: string;
    /** The street line and the city, as one line. */
    readonly address: string;
    /** The whole name, given names first. */
    readonly name: string;
    /** The emails and phones beyond the primary ones, to be picked instead. */
    readonly otherEmails?: readonly string[];
    readonly otherPhones?: readonly string[];
}

/** The parts of an identity a sign-up form can ask for. Empty where unset. */
export interface IdentityValues {
    readonly title: string;
    readonly firstName: string;
    readonly middleName: string;
    readonly lastName: string;
    readonly company: string;
    readonly email: string;
    readonly phone: string;
    readonly username: string;
    readonly address1: string;
    readonly address2: string;
    readonly city: string;
    readonly state: string;
    readonly postalCode: string;
    readonly country: string;
    /** The personal details kept beside the identity (`PERSON_FIELDS`): a
     *  document number, a `YYYY-MM-DD` date, two country codes and a status. */
    readonly nationalId: string;
    readonly birthDate: string;
    readonly birthCountry: string;
    readonly nationality: string;
    readonly maritalStatus: string;
    /** The street line in its parts (`ADDRESS_FIELDS`), read off the line
     *  where they were never stored and it reads with certainty. */
    readonly streetType: string;
    readonly streetName: string;
    readonly houseNumber: string;
    readonly floor: string;
    readonly door: string;
    /** The emails and phones beyond the primary ones above. */
    readonly otherEmails?: readonly string[];
    readonly otherPhones?: readonly string[];
}

/** One decrypted login, reduced to what a list needs to draw it. */
export interface ItemSummary {
    readonly id: string;
    readonly name: string;
    readonly username: string | null;
    /** Where it is saved for, to show which of several it is. */
    readonly host: string | null;
    /** Whether it carries a one-time code, so the popup can offer it. */
    readonly totp: boolean;
    /**
     * Which vault it came out of, named as its owner named it, or null for this
     * account's own.
     *
     * Nobody has one vault. A person has their own and a share from every
     * organization they are in, and the same login - a shared account, the same
     * address, often the same name - exists in more than one of them. Without
     * this the list showed two identical rows and no way to tell which was which,
     * so the only way to find out was to copy one and try it.
     *
     * Plain text, because it is: the vault's own name travels unencrypted in the
     * sync profile and is never something decrypted here.
     */
    readonly vault: string | null;
}

/**
 * Where a request to be let in by Polaris stands.
 *
 * `none` is nothing in flight. The rest are the answers the worker's own poll
 * arrived at, held in session storage so a popup that was torn down and reopened
 * reads the same one rather than starting again.
 */
export type AuthorizationWait = "none" | "pending" | "approved" | "denied" | "expired";

/** The state the popup draws itself from. */
export interface VaultStatus {
    readonly server: string | null;
    /**
     * Whether this browser is connected to the Polaris account.
     *
     * The first step and the one everything else hangs off: the vault is
     * something a connected extension may then be let into, not the way in. False
     * on a fresh install, and false on one whose connection was ended from the
     * account's Sessions screen - which is the same screen every other device is
     * ended from.
     */
    readonly linked: boolean;
    /** Who it is connected as, when it is. */
    readonly linkedAccount: ExtensionAccount | null;
    /** Whether that account may use a vault at all, so the popup offers one only
     *  where there is one to offer rather than leading somebody to a refusal. */
    readonly canVault: boolean;
    /** Whether that account may use Polar, so the popup's Polar row and the
     *  right-click entries show only where it can. */
    readonly canPolar: boolean;
    readonly email: string | null;
    /** Signed in, in the sense that there is a token: the vault may still be locked. */
    readonly connected: boolean;
    /**
     * Signed in, but the last refresh could not reach Polaris - no answer, a
     * timeout, a server error. The session is kept and tried again; this is what
     * the popup says instead of asking somebody to sign in again.
     */
    readonly unreachable: boolean;
    /**
     * Whether this session also carries a Polaris account credential.
     *
     * One approval on the dashboard leaves both behind - the vault's key and the
     * account's - so a session that came that way is signed in to Polaris as well
     * as to the vault. A vault opened by typing the master password has only the
     * first, and the extension has no idea whose account it is sitting on.
     */
    readonly polarisSession: boolean;
    readonly unlocked: boolean;
    /** When the items last came down, for the line that says so. */
    readonly syncedAt: number | null;
    /**
     * How long an unlocked vault may sit unused before it locks itself, in the
     * stored form of `lib/lock.ts` - where zero means the browser session.
     */
    readonly timeoutMs: number;
    /**
     * Every account signed in here, the active one included.
     *
     * Empty until something has been signed into, and one entry long for the
     * person who only ever has one - which is why the popup draws nothing for it
     * rather than an empty list with a heading.
     */
    readonly accounts: readonly AccountRef[];
    /** Which of them is in front, or null while none is. */
    readonly activeId: string | null;
    /**
     * Whether a request to be let in is out there waiting on somebody.
     *
     * Read from the worker rather than remembered by the popup, because the
     * popup does not outlive the press that started it: asking opens a tab, and
     * opening a tab is what closes the popup. Without this, reopening it lands
     * on the master password again while an approval nobody can see is still in
     * flight - which is how somebody ends up starting a second request and
     * orphaning the one they were in the middle of approving.
     */
    readonly awaitingApproval: boolean;
    /**
     * Which address of the server the worker is on - the usual one, or a local
     * address of the same Polaris while the usual one is down - and what keeps a
     * local address out of use. Absent from a worker older than the popup.
     */
    readonly reach?: ReachStatus;
    /**
     * Every Polaris this browser knows, the one in front marked. Never empty
     * once an address has been given, and listed even for an install from
     * before the list existed - see `listServers`.
     */
    readonly servers: readonly ServerRef[];
    /** The organizations the connected account can switch to, as the dashboard's
     *  header offers them. Empty for an account in none. */
    readonly organizations: readonly ShelfChoice[];
    /** The organization whose shelf is open, or null for the account's own. */
    readonly shelf: string | null;
    /** The connected account's face as an image address, or null to draw its
     *  initials. */
    readonly face: string | null;
}

/** One organization in the switcher, with its mark when it has one. */
export interface ShelfChoice {
    readonly id: string;
    readonly name: string;
    readonly face: string | null;
}

/** The person this extension is signed in as, as little of them as the popup
 *  needs to say so. */
export interface ExtensionAccount {
    /** The account's id, which is what its initials are colored by - the same
     *  color the dashboard gives it. Absent until the server has been asked. */
    readonly id?: string | null;
    readonly name: string | null;
    readonly email: string | null;
    /** The two halves of the name as the account keeps them, when the server
     *  says them: "Javier" and "Romero González", which a split of the display
     *  name cannot recover. */
    readonly firstName?: string | null;
    readonly lastName?: string | null;
}

/**
 * One account in the switcher.
 *
 * No credential of any kind: this crosses to the popup, and what the popup needs
 * is enough to name a row and to say which row was pressed. The token that makes
 * the switch possible stays in the worker, and the id is what connects the two.
 */
export interface AccountRef {
    readonly id: string;
    readonly name: string | null;
    readonly email: string | null;
    /** Shown when there is no name and no email, and to tell two servers apart. */
    readonly origin: string;
}

/**
 * A login the worker is holding for a tab, as much of it as a page may know.
 *
 * Deliberately not the password, and not the item id on the save side: the bar
 * that draws this is running inside somebody else's page, and what it needs is a
 * sentence and two buttons. The values it is about stay in the worker, and
 * `saveCaptured` names none of them.
 */
export interface OfferedCapture {
    /**
     * What saving it would do: add a login, replace a password, or nothing - or
     * that it cannot be told yet, because the vault is locked (`locked`) or this
     * browser is not connected to a vault (`unlinked`). Those two are held until
     * the vault opens, and then become one of the others.
     */
    readonly kind: "none" | "save" | "update" | "locked" | "unlinked";
    /** The name of the item about to change, for an update, or the site's host
     *  for a save. Null when there is nothing to offer. */
    readonly name: string | null;
    /** The username it would be saved under, so the bar can show whose login it
     *  is about to become. */
    readonly username: string | null;
    /** How many characters the captured password has - a count, never the value -
     *  so somebody can see a password that was cut short before saving it. */
    readonly passwordLength?: number;
}

export type Request =
    | { readonly kind: "status" }
    /**
     * The status again once the server has been asked what this account may do,
     * whenever it was last asked. The popup draws `status` first and this after
     * it, so access taken away on Polaris is gone from the popup that was opened
     * to look, rather than from the one after it.
     */
    | { readonly kind: "statusChecked" }
    | { readonly kind: "connect"; readonly typed: string }
    /**
     * Ask Polaris to connect this browser, and open the page that decides.
     *
     * The extension's first step. What comes back is the code somebody approves;
     * the waiting itself happens in the worker, for the same reason the vault's
     * does - opening the tab tears the popup down.
     */
    | { readonly kind: "link" }
    /** Ask where that request stands. Reading only; the worker polls. */
    | { readonly kind: "linkCheck" }
    /** Drop the request in flight, so the worker stops collecting it. */
    | { readonly kind: "linkCancel" }
    /** End this browser's connection, from this side. Whatever it was let into
     *  goes with it, the same as ending it from Polaris would. */
    | { readonly kind: "unlink" }
    /**
     * Ask the server to let this extension in, and open the page that decides.
     *
     * The way in that does not involve typing a master password into a popup: the
     * dashboard is already open, already unlocked, already holds the key. What
     * comes back is the code to show while somebody approves it.
     */
    | { readonly kind: "authorize" }
    /**
     * Ask where that request stands.
     *
     * Reading only: the worker polls the server on its own, because the tab it
     * opens tears the popup down and a wait that lived here would die with it.
     * This is also how a reopened popup finds the request it left in flight.
     */
    | { readonly kind: "authorizeCheck" }
    /** Drop the request in flight, so the worker stops collecting it. */
    | { readonly kind: "authorizeCancel" }
    | { readonly kind: "unlock"; readonly password: string }
    | { readonly kind: "lock" }
    | { readonly kind: "signOut" }
    | { readonly kind: "sync" }
    /** The logins saved for one page, best match first. */
    | { readonly kind: "itemsFor"; readonly url: string }
    /** Everything, for the search box, still only as summaries. */
    | { readonly kind: "items"; readonly query: string }
    | { readonly kind: "fill"; readonly id: string }
    | {
          readonly kind: "copy";
          readonly id: string;
          readonly field: "username" | "password" | "totp";
      }
    /** A two-factor setup found on the page: its pictures, and the key it writes out. */
    | {
          readonly kind: "totpSeen";
          readonly pictures: readonly string[];
          readonly secret: string | null;
      }
    /** The setup still waiting on this page, if any. */
    | { readonly kind: "totpPending" }
    /** Somebody pressed Save on it: into the login it matches, or a new one. */
    | { readonly kind: "totpSave"; readonly create: boolean }
    | { readonly kind: "totpDismiss" }
    /** The current one-time code for an item, and how long it has left. */
    | { readonly kind: "totpNow"; readonly id: string }
    /**
     * Type the code for the login just filled into this tab, asked by the box
     * that wants it - see `lib/second-step.ts`. Names no item and gets no code
     * back: the worker types it into the sender's page and submits the step,
     * from what it remembered for the sender's tab and site, once.
     */
    | { readonly kind: "secondStepCode" }
    /**
     * Finish a sign-in that asks for the name on one page and the password on
     * the next, with the login picked on the first - see `lib/second-step.ts`.
     * Sent by the page when a password box appears. Names no item: the worker
     * fills the login it remembered for the sender's tab and site, once, through
     * the same checks as any fill.
     */
    | { readonly kind: "continueSignIn" }
    /**
     * Open the toolbar popup so a locked vault can be unlocked, from the row a
     * page's list shows instead of logins while it is locked. Carries nothing
     * and answers nothing about the vault.
     */
    | { readonly kind: "openUnlock" }
    /**
     * What kind of box the pointer is over, so the right-click menu that opens
     * next offers what fits it - see `lib/context-menu.ts`. A yes or no, about
     * the page the sender is on.
     */
    | { readonly kind: "menuTarget"; readonly password: boolean }
    /**
     * The identities a sign-up on this page can be filled with: those of the
     * open shelf, its default first. Names and one line each - the addresses,
     * phones and the rest stay in the worker until one is picked.
     */
    | { readonly kind: "identities" }
    /**
     * Everything one identity holds, to type into the sign-up in front of
     * somebody who has just picked it from the list above.
     */
    | { readonly kind: "identity"; readonly id: string }
    /** Whether the tab in front of somebody is one they have shut this out of. */
    | { readonly kind: "blocked" }
    /**
     * Whether a password somebody is inventing is already in a breach corpus.
     *
     * The password crosses to the worker and no further: what leaves the browser
     * is five characters of its hash, to the deployment's own server. The answer
     * is a count, or null for a question that could not be asked - see
     * `lib/breach.ts`, which fails open on purpose.
     */
    | { readonly kind: "breach"; readonly password: string }
    /**
     * A login that has just been submitted on a page, offered to the vault.
     *
     * Sent by the inline script the moment a form goes, because the page it was
     * typed on is usually gone a second later. The worker decides what it is
     * worth - a new item, a password to replace, or nothing at all - and holds it
     * for the tab until somebody answers the bar, so a submission that navigates
     * is still offerable on the page that lands.
     */
    | {
          readonly kind: "captured";
          readonly username: string;
          readonly password: string;
          /** Typed or generated on a form that makes an account. */
          readonly newAccount?: boolean;
      }
    /** What is still waiting to be offered for this tab, if anything. Asked on
     *  every load, because that is how an offer survives the navigation that
     *  submitting the form caused. */
    | { readonly kind: "pendingCapture" }
    /** Save what was captured, as the worker decided it: a new login, or the new
     *  password on the one it belongs to. The values are the worker's - nothing
     *  crosses back into a page to do this. */
    | {
          readonly kind: "saveCaptured";
          /** The username as corrected on the bar, when somebody changed it. */
          readonly username?: string;
          /** A password typed on the bar in place of the captured one. The page
           *  had it already: somebody typed it there. */
          readonly password?: string;
      }
    /** Drop it. `never` also shuts this extension out of the site, which is what
     *  the third button on the bar is for. */
    | { readonly kind: "dismissCapture"; readonly never: boolean }
    /**
     * Whether a newer extension has been published, and what to do about it.
     *
     * Read-only: it answers from what the worker's own slow check last left, so
     * opening the popup is never what makes a request. A browser that opens it
     * twenty times a day would otherwise ask twenty times for an answer that
     * changes a few times a year.
     */
    | { readonly kind: "updateStatus" }
    /** Ask now, from a press: the browser store where it installs this copy,
     *  and this Polaris for the version that is out. */
    | { readonly kind: "checkUpdate" }
    /** The popup's notice for this version, closed: it is not shown again for it. */
    | { readonly kind: "dismissUpdate"; readonly version: string }
    /** The browser's extensions page, for the Reload after an update by hand. */
    | { readonly kind: "openExtensionsPage" }
    /** Shut this extension out of the current site, or let it back in. `host`
     *  names a site from the settings list instead of the tab in front. */
    | { readonly kind: "setBlocked"; readonly blocked: boolean; readonly host?: string }
    /**
     * Start offering Polaris inside the page in front of somebody.
     *
     * Sent after the popup has asked the browser for that site - which only the
     * popup can do, since a permission request has to come from a gesture and the
     * worker has none. What this does is the half the popup cannot: register the
     * inline script for the origins now granted, and run it in the tab that is
     * already open, so the marks appear without a reload.
     */
    | { readonly kind: "startInline" }
    /** The sites Polar may always use in this browser. */
    | { readonly kind: "polarBrowser" }
    /** Withdraws one site, or every one when no site is named. */
    | { readonly kind: "forgetPolarSites"; readonly site?: string }
    /** The site question's answer, from the extension's own grant window. */
    | {
          readonly kind: "polarBrowserGrant";
          readonly id: string;
          readonly grant: "once" | "always" | "deny";
      }
    /** The Stop button on the bar inside a tab Polar is using. */
    | { readonly kind: "polarBrowserStop" }
    /** The VPN's servers and where this browser leaves from now. */
    | { readonly kind: "vpn" }
    | { readonly kind: "vpnConnect"; readonly nodeId: string }
    | { readonly kind: "vpnDisconnect" }
    /** Takes the proxy back for the connection in place, once another extension let go. */
    | { readonly kind: "vpnReclaim" }
    /** Whether WebRTC is held to the proxy while connected. */
    | { readonly kind: "vpnWebRtc"; readonly on: boolean }
    /** Change how long an unlocked vault may sit unused before it locks itself. */
    | { readonly kind: "setTimeout"; readonly timeoutMs: number }
    /**
     * Save a new login into the account's own vault.
     *
     * The fields arrive as they were typed; the worker normalizes and checks them
     * again with the same function the popup used, and does the encrypting. A
     * caller cannot choose which vault it lands in - see `save` in the worker.
     */
    | {
          readonly kind: "save";
          readonly name: string;
          readonly username: string;
          readonly password: string;
          readonly uri: string;
      }
    /**
     * Replace one login's password, leaving every other field exactly as it is.
     *
     * The id is the only way to name an item across this boundary, and nothing
     * here carries the old password: the worker reads it from what it already
     * holds, so the popup never needs to have seen it to replace it.
     */
    | { readonly kind: "changePassword"; readonly id: string; readonly password: string }
    /**
     * A site's logo for the popup's list, asked of Polaris by the worker with the
     * account key, since the popup has no credential to send with an image.
     */
    | { readonly kind: "siteLogo"; readonly host: string }
    /**
     * Put another account in front, out of the ones already signed in here.
     *
     * The id names it; nothing else crosses. What the worker does with it is a
     * swap - the account in front is set aside with its keys, and this one takes
     * its place - so this is the only message that changes whose vault every other
     * message in this file is about.
     */
    | { readonly kind: "switchAccount"; readonly id: string }
    /**
     * Set the account in front aside and start signing into another one.
     *
     * Not a sign-out: what is wanted is a second account, and the first stays in
     * the switcher to go back to. The address is kept, because the second account
     * is usually on the same Polaris and clearing it would spend a permission
     * prompt on a server the browser has already granted.
     */
    | { readonly kind: "addAccount" }
    /**
     * Forget which Polaris this is, so another address can be typed.
     *
     * Refused while an account is signed in, since that would leave a session with
     * no address to reach its own server at.
     */
    | { readonly kind: "forgetServer" }
    /** Open an organization's shelf, or the account's own with null. */
    | { readonly kind: "setShelf"; readonly orgId: string | null }
    /**
     * Add another Polaris and put it in front.
     *
     * Sent after the popup has asked the browser for the address, from the
     * press - the worker only checks the answer. The account in front is set
     * aside, not signed out, so switching back finds it where it was. A name,
     * when one was typed, is kept with it as a rename would.
     */
    | { readonly kind: "addServer"; readonly typed: string; readonly name?: string }
    /**
     * Put another known server in front: the account on it that was set aside
     * last, or that server's "connect this browser" when nobody is signed in
     * there yet. Named by address, which is all the list carries.
     */
    | { readonly kind: "switchServer"; readonly origin: string }
    /** Give a server a name of somebody's own, or take it away with an empty one. */
    | { readonly kind: "renameServer"; readonly origin: string; readonly name: string }
    /**
     * Forget a server, and sign out of every account on it in this browser.
     *
     * Each connection is ended on the server too, as Disconnect does. Asked
     * for from a confirmation in the popup, never from one press.
     */
    | { readonly kind: "removeServer"; readonly origin: string }
    /**
     * Take in a list of hosts from another device: a code, a link or a file's
     * text, read by `readHostList` and merged into this browser's list. No
     * permission is asked for here - each host is granted when somebody first
     * switches to it, from that press.
     */
    | { readonly kind: "importHosts"; readonly text: string }
    /**
     * Start the version the updater put on disk now, rather than waiting for
     * the vault to lock. Only from a press in the popup: it restarts the
     * extension, which signs out of the vault the way a browser restart does.
     */
    | { readonly kind: "restartNow" }
    /** The on-page launcher's index: what the dashboard's palette lists for
     *  this account, and the launcher's few sentences. */
    | { readonly kind: "launcherIndex" }
    /** Open a launcher entry: a Polaris path, in a new tab on the instance. */
    | { readonly kind: "launcherOpen"; readonly href: string }
    /** Put the launcher's panel (`launcher-ui`) into the asking tab, on its first press there. */
    | { readonly kind: "launcherShow" };

/** One thing the on-page launcher can open. */
export interface LauncherEntry {
    readonly label: string;
    readonly context: string;
    /** A path on the Polaris instance, starting with one "/". */
    readonly href: string;
}

/** The launcher's sentences, sent with its index so the page script carries no catalog. */
export interface LauncherWords {
    readonly placeholder: string;
    readonly empty: string;
    /** The result list's name, read out rather than drawn. */
    readonly results: string;
    /** The key hints along the bottom. */
    readonly hintMove: string;
    readonly hintClose: string;
    /** The phone's close button, read out rather than drawn. */
    readonly close: string;
}

/** Hosts a list added, unnamed rows it gave a name, and rows left out because
 *  the list was full. */
export interface HostImport {
    readonly added: number;
    readonly named: number;
    readonly skipped: number;
}

/** What a page is told about a setup waiting on it. Never the key. */
export interface TotpSetupOffer {
    readonly state: "ready" | "locked" | "unlinked";
    readonly issuer: string;
    readonly account: string;
    /** The saved login the key would go into, by name; null for a new one. */
    readonly target: string | null;
    /** That login already carries a different key. */
    readonly replaces: boolean;
    /** A new login would take the password just typed on this tab too. */
    readonly withLogin: boolean;
}

export type Reply =
    | { readonly ok: true; readonly setup: TotpSetupOffer | null }
    | {
          readonly ok: true;
          readonly saved: true;
          /** The login just typed went into the new item too. */
          readonly withLogin: boolean;
          /** The current code, or null for a counter-based key. */
          readonly code: string | null;
      }
    | {
          readonly ok: true;
          readonly launcher: { readonly entries: readonly LauncherEntry[]; readonly words: LauncherWords };
      }
    | { readonly ok: true; readonly status: VaultStatus }
    | {
          readonly ok: true;
          readonly polarBrowser: { readonly sites: readonly string[] };
      }
    | {
          readonly ok: true;
          readonly vpn: VpnState;
      }
    /**
     * A build newer than this one, or null when this one is current - and the
     * version already on disk waiting for a safe moment to start, or null - and
     * the newest version Polaris last said is out, or null when it never has.
     */
    | {
          readonly ok: true;
          readonly update: UpdateNotice | null;
          readonly pending: string | null;
          readonly latest?: string | null;
          /** The version whose notice was dismissed, or null. */
          readonly dismissed?: string | null;
          /** The install script's updater saying it is not working, or null. */
          readonly updater?: UpdaterTrouble | null;
      }
    | {
          readonly ok: true;
          /** What "Check for updates" found: the browser store (`requestUpdateCheck`,
           *  null where there is none) and whether this Polaris answered. */
          readonly checked: {
              readonly store: "update_available" | "no_update" | "throttled" | null;
              readonly storeVersion: string | null;
              readonly polaris: boolean;
          };
          readonly update: UpdateNotice | null;
          readonly pending: string | null;
          readonly latest: string | null;
          readonly dismissed?: string | null;
          readonly updater?: UpdaterTrouble | null;
      }
    | { readonly ok: true; readonly items: readonly ItemSummary[] }
    | { readonly ok: true; readonly value: string }
    /** A site's logo as a `data:` URL, or null to draw letters. */
    | { readonly ok: true; readonly logo: string | null }
    /** The site in front of somebody, and whether they have shut this out of it. */
    | { readonly ok: true; readonly host: string | null; readonly blocked: boolean }
    /** Six digits and the seconds before they turn over. */
    | { readonly ok: true; readonly code: string; readonly remaining: number }
    /** How many times a password appears in the corpus, or null for a question
     *  that could not be asked. Null is unknown, never "none". */
    | { readonly ok: true; readonly count: number | null }
    /** What the worker is holding for this tab, and what to say about it. */
    | { readonly ok: true; readonly offer: OfferedCapture }
    /** The identities a sign-up can be filled with, best first. */
    | { readonly ok: true; readonly identities: readonly IdentityCard[] }
    /** One identity, open, for the form somebody picked it for. */
    | { readonly ok: true; readonly identity: IdentityValues }
    /**
     * A request to be let in by Polaris: where it stands, and what to show while
     * it is in flight.
     *
     * One shape for opening one and for asking after it, because the popup draws
     * the same screen from either and a reopened popup cannot tell which it is
     * doing. `none` is nothing in flight, which is the ordinary answer on the way
     * in and must not read as a request that ran out. `approved` arrives with the
     * vault already open, so the popup only has to ask for the status again.
     */
    | {
          readonly ok: true;
          readonly waiting: AuthorizationWait;
          /** The code somebody approves, or null when nothing is in flight. */
          readonly userCode: string | null;
          /** How often to ask, already held to something this client will wait. */
          readonly pollMs: number;
      }
    /** What a list of hosts taken in did to this browser's own. */
    | { readonly ok: true; readonly imported: HostImport }
    | { readonly ok: true }
    /** `locked` when the refusal is only the vault being locked, so a page's list
     *  can offer the way to unlock instead of a sentence alone. */
    | { readonly ok: false; readonly error: string; readonly locked?: true };

/**
 * The only things a script running inside a page may ask for.
 *
 * Everything else in this file is the popup's, and the popup is one of the
 * extension's own pages: it holds a window nobody else scripts. The inline
 * script does not. It runs in an isolated world on somebody else's site, and the
 * right way to read this list is as what would be lost if that isolation ever
 * failed - so it is the narrowest set the page can offer anything with.
 *
 * What is on it, and why each one is worth it:
 *
 * - `blocked`, `itemsFor` and `pendingCapture` are reads about the page in front
 *   of the person, and the worker answers them for the SENDER's tab rather than
 *   for whatever address the caller names. A page that could ask which logins
 *   exist for another site would be a page reading the vault's index.
 * - `fill` and `totpNow` put a credential into that page, which is the whole
 *   feature - and both are checked against the sender's own address first, so
 *   neither can be turned into a fill on a site the item was never saved for.
 * - `secondStepCode` and `continueSignIn` finish a sign-in somebody already
 *   picked a login for, on the same tab and site, once each - and go through
 *   the same check.
 * - `openUnlock` opens the toolbar popup, which is where the vault is unlocked.
 *   It is the one thing a page can make happen outside itself, and all it does
 *   is show somebody the lock screen they would have had to find.
 * - `menuTarget` says only whether the pointer is over a password box, so the
 *   right-click menu can fit the box; it reads nothing and answers nothing.
 * - `breach`, `captured`, `saveCaptured` and `dismissCapture` carry values the
 *   page already has, because somebody typed them into it.
 * - `identities` and `identity` fill a sign-up with somebody's own details.
 *   The list is a name and one line per identity; the whole of one crosses
 *   only for the id just picked from that list, and neither answers while the
 *   vault is locked or the site is switched off.
 *
 * What is deliberately absent: `items` (the whole vault), `copy` (any field of
 * any item, including a password, as a string), `status`, `unlock`, `save`,
 * `changePassword`, and everything to do with accounts. None of them is about
 * the page, and each of them would hand a page something it cannot get any other
 * way.
 */
export const FROM_PAGE: ReadonlySet<Request["kind"]> = new Set([
    // Stop on the bar in a tab Polar is using. It can only ever stop Polar,
    // so a page that found a way to send it gains nothing.
    "polarBrowserStop",
    "blocked",
    "itemsFor",
    "fill",
    "totpNow",
    "secondStepCode",
    "continueSignIn",
    "openUnlock",
    // A setup's key goes in and a name comes back; saving answers with the
    // current code only.
    "totpSeen",
    "totpPending",
    "totpSave",
    "totpDismiss",
    "identities",
    "identity",
    "menuTarget",
    "breach",
    "captured",
    "pendingCapture",
    "saveCaptured",
    "dismissCapture",
    // The launcher's index lists names of the account's own projects, servers
    // and apps - what its palette shows - drawn in a closed shadow root and only
    // after a trusted key press. Opening takes a Polaris path and nothing else.
    "launcherIndex",
    "launcherOpen",
    "launcherShow"
] satisfies Request["kind"][]);

/**
 * Ask the background worker something, from the popup.
 *
 * Never rejects, and that is the point. Under manifest v3 the worker is recycled
 * whenever the browser feels like it, and `sendMessage` to one that is gone -
 * or that dies part way through answering - rejects rather than returning
 * anything. Every screen here presses a button, awaits this, and then turns its
 * own "busy" back off; a rejection skipped that line, so the button sat on
 * "Asking the browser" or "Opening" for as long as the popup stayed open and
 * nothing ever said why. It looked exactly like a button that does nothing.
 *
 * So a worker that cannot be reached is an answer like any other, in the shape
 * every caller already handles. Re-opening the popup starts it again, which is
 * what the sentence asks for.
 */
let unreachableWords: Words = ENGLISH;

/** The words the "did not answer" refusal is said in, set by whichever screen
 *  asks: the popup and the page script each know their reader's language, and
 *  this is the one sentence that is written here rather than by the worker. */
export function speakRepliesIn(t: Words): void {
    unreachableWords = t;
}

export async function askBackground(request: Request): Promise<Reply> {
    const unreachable = { ok: false, error: unreachableWords("errors.silentWorker") } as const;
    try {
        const reply = (await browser.runtime.sendMessage(request)) as Reply | undefined;
        // A worker torn down mid-question can also answer with nothing at all,
        // which is not a rejection and would otherwise be read as a Reply whose
        // every field is undefined - a screen waiting on `ok` that never comes.
        if (typeof reply !== "object" || reply === null || !("ok" in reply)) return unreachable;
        return reply;
    } catch {
        return unreachable;
    }
}
