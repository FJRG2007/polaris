import { Settings } from "./settings";
import { storage } from "#imports";
import { screenFor } from "@/lib/screen";
import { timeoutChoices } from "@/lib/lock";
import { EVERY_SITE } from "@/lib/injection";
import { PAGE_FILLING_KEY } from "@/lib/page-filling";
import { readIntendedLogin } from "@/lib/save";
import {
    downloadUrl,
    extensionsPage,
    isNewer,
    packageBrowser,
    shouldAnnounce,
    upToDate,
    type UpdateNotice
} from "@/lib/update";
import { readOrigin } from "@/lib/address";
import { localPermissions, type ReachStatus } from "@/lib/local-address";
import { accountHost, describeAccount } from "@/lib/accounts";
import { GeneratorPanel } from "./generator";
import { Picker } from "./picker";
import { CheckMark, CopyMark, EyeMark } from "./marks";
import { ServersFold, ServersPanel } from "./servers";
import { addable, AddressNote, useAddressCheck } from "./server-check";
import { VpnPanel } from "./vpn-panel";
import { Home, SectionBar, TopBar, useSection } from "./shell";
import { useWords } from "./words";
import { UpdaterBroken } from "./updater-broken";
import { PinHint } from "./pin-hint";
import { POPUP_PORT, type UpdaterTrouble } from "@/lib/self-update";
import type { Words } from "@/lib/words";
import { useCallback, useEffect, useRef, useState } from "react";
import { askBackground, type ItemSummary, type Request, type VaultStatus } from "@/lib/messages";
import { SiteLogo } from "./site-logo";
// The subpath rather than the package: `@polaris/core` is a barrel over the whole
// product's domain logic, and pulling it in for one function put a quarter of a
// megabyte of zod schemas, CIDR arithmetic and camera geometry into a popup that
// draws six buttons.
import { generatePassword } from "@polaris/core/password-generator";
import {
    CLIPBOARD_CLEAR_MS,
    GENERATOR_DEFAULTS,
    GENERATOR_KEY,
    readGeneratorOptions,
    sameOptions,
    type GeneratorOptions
} from "@/lib/generator";

/**
 * The popup, which is four screens and knows nothing.
 *
 * Every decision is the worker's: which items match, whether this page may be
 * filled, whether a password opens the vault. This draws what it is told and
 * sends what was pressed. It holds one secret for a few seconds at a time - a
 * value on its way to the clipboard - and clears it after.
 *
 * The screens are the states of the vault rather than a navigation: which Polaris
 * (no server yet), who (no session), the master password (locked), and the items
 * (open). Somebody who has used it before opens it on the last of those.
 */

/**
 * How long a copied password stays on the clipboard, for as long as this popup
 * is the thing holding the timer.
 *
 * Which is only while it is open. A browser action popup is torn down the moment
 * it loses focus, and its timers go with it, so this cannot be promised past
 * that - and the line it puts on screen says so rather than claiming a clearance
 * nobody is left to perform. Moving it somewhere that outlives the popup means
 * the worker, and a worker has no document to write a clipboard from.
 */
const CLEAR_AFTER_MS = CLIPBOARD_CLEAR_MS;

/**
 * Which copy was just acknowledged, for the check mark that replaces the copy
 * mark - the same acknowledgment Polaris gives. Set only once the clipboard
 * write has actually happened, so a check never stands for a copy that failed.
 */
function useCopied(): [string | null, (key: string) => void] {
    const [copied, setCopied] = useState<string | null>(null);
    const timer = useRef<number | null>(null);
    useEffect(
        () => () => {
            if (timer.current !== null) window.clearTimeout(timer.current);
        },
        []
    );
    const mark = useCallback((key: string) => {
        setCopied(key);
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(null), COPIED_MS);
    }, []);
    return [copied, mark];
}

/** How long the check mark stays after a copy. */
const COPIED_MS = 1500;

function useStatus(): [VaultStatus | null, () => Promise<void>] {
    const [status, setStatus] = useState<VaultStatus | null>(null);
    const read = useCallback(async () => {
        const reply = await askBackground({ kind: "status" });
        if ("status" in reply && reply.ok) setStatus(reply.status);
    }, []);
    useEffect(() => {
        // What is held first, so the popup draws at once, and then the same
        // again once Polaris has said what this account may still use.
        void read().then(async () => {
            const reply = await askBackground({ kind: "statusChecked" });
            if ("status" in reply && reply.ok) setStatus(reply.status);
        });
    }, [read]);
    return [status, read];
}

/** What the worker's last check found, if it found anything - a newer version
 *  already on disk, waiting to be started, and the newest one that is out. */
interface UpdateState {
    readonly notice: UpdateNotice | null;
    readonly pending: string | null;
    readonly latest: string | null;
    /** The version whose one-time notice was dismissed. */
    readonly dismissed: string | null;
    /** The install script's updater saying it is not working. */
    readonly updater: UpdaterTrouble | null;
}

function useUpdate(): UpdateState & {
    readonly apply: (state: UpdateState) => void;
    readonly dismiss: (version: string) => void;
} {
    const [state, setState] = useState<UpdateState>({
        notice: null,
        pending: null,
        latest: null,
        dismissed: null,
        updater: null
    });
    useEffect(() => {
        void (async () => {
            const reply = await askBackground({ kind: "updateStatus" });
            if (reply.ok && "update" in reply)
                setState({
                    notice: reply.update,
                    pending: reply.pending,
                    latest: reply.latest ?? null,
                    dismissed: reply.dismissed ?? null,
                    updater: reply.updater ?? null
                });
        })();
    }, []);
    // Gone from the screen at once; put back if the worker could not keep it.
    const dismiss = useCallback((version: string) => {
        let before: string | null = null;
        setState((now) => {
            before = now.dismissed;
            return { ...now, dismissed: version };
        });
        void askBackground({ kind: "dismissUpdate", version })
            .then((reply) => reply.ok)
            .catch(() => false)
            .then((kept) => {
                if (!kept) setState((now) => ({ ...now, dismissed: before }));
            });
    }, []);
    return { ...state, apply: setState, dismiss };
}

type Checked =
    | { readonly kind: "checking" }
    | { readonly kind: "current" }
    | { readonly kind: "storeDownloading"; readonly version: string | null }
    | { readonly kind: "storeReady"; readonly version: string | null }
    | { readonly kind: "throttled" }
    | { readonly kind: "failed" };

/**
 * "Check for updates", next to the version. The worker asks the store where it
 * installs this copy, and this Polaris for the version that is out; a newer one
 * then shows up on this line the way the hourly check would have shown it.
 */
function CheckUpdates({
    onChecked,
    currentShown,
    updateNow
}: {
    onChecked: (state: UpdateState) => void;
    /** Whether the version line already says "Up to date", so a check that
     *  found nothing new does not say it a second time beside it. */
    currentShown: boolean;
    /** A store install with a newer version out: the press asks the store now. */
    updateNow: boolean;
}): React.JSX.Element {
    const t = useWords();
    const [checked, setChecked] = useState<Checked | null>(null);
    const downloading = checked?.kind === "storeDownloading";
    useEffect(() => {
        if (!downloading) return;
        const updates = (
            browser.runtime as unknown as {
                onUpdateAvailable?: {
                    addListener: (listener: (details: { version?: unknown }) => void) => void;
                    removeListener: (listener: (details: { version?: unknown }) => void) => void;
                };
            }
        ).onUpdateAvailable;
        if (!updates) return;
        const ready = (details: { version?: unknown }): void =>
            setChecked((now) => ({
                kind: "storeReady",
                version:
                    typeof details.version === "string"
                        ? details.version
                        : now && "version" in now
                          ? now.version
                          : null
            }));
        updates.addListener(ready);
        return () => updates.removeListener(ready);
    }, [downloading]);
    const press = async (): Promise<void> => {
        if (checked?.kind === "checking") return;
        setChecked({ kind: "checking" });
        const reply = await askBackground({ kind: "checkUpdate" }).catch(() => null);
        if (!reply || !reply.ok || !("checked" in reply)) {
            setChecked({ kind: "failed" });
            return;
        }
        onChecked({
            notice: reply.update,
            pending: reply.pending,
            latest: reply.latest,
            dismissed: reply.dismissed ?? null,
            updater: reply.updater ?? null
        });
        const { store, storeVersion, polaris } = reply.checked;
        const running = browser.runtime.getManifest().version;
        if (store === "update_available")
            setChecked({ kind: "storeDownloading", version: storeVersion });
        else if (reply.pending || (reply.update && reply.update.kind !== "desktop"))
            setChecked(null);
        else if (store === "throttled") setChecked({ kind: "throttled" });
        else if (
            store === "no_update" ||
            (polaris && reply.latest && !isNewer(reply.latest, running))
        )
            setChecked({ kind: "current" });
        else setChecked({ kind: "failed" });
    };
    return (
        <span className="version-check" role="status" aria-live="polite">
            {checked?.kind === "storeReady" ? (
                <>
                    <span>{t("popup.version.storeReady", { version: checked.version ?? "" })}</span>
                    <button className="ghost" onClick={() => browser.runtime.reload()}>
                        {t("popup.version.restart")}
                    </button>
                </>
            ) : checked?.kind === "storeDownloading" ? (
                <span>
                    {t("popup.version.storeDownloading", { version: checked.version ?? "" })}
                </span>
            ) : (
                <>
                    {checked &&
                    checked.kind !== "checking" &&
                    !(checked.kind === "current" && currentShown) ? (
                        <span>{t(`popup.version.${checked.kind}`)}</span>
                    ) : null}
                    <button
                        className="ghost"
                        aria-disabled={checked?.kind === "checking"}
                        onClick={() => void press()}
                    >
                        {checked?.kind === "checking"
                            ? t("popup.version.checking")
                            : updateNow
                              ? t("popup.version.updateNow")
                              : t("popup.version.check")}
                    </button>
                </>
            )}
        </span>
    );
}

/**
 * Updating a copy loaded from a folder: the package, what to do with it, and
 * the page where the Reload is.
 *
 * The download is the release's own package for this browser
 * (`update.downloadUrl`), under the one name every release uses, so it can be
 * unzipped over the same folder and the extension reloaded in place. The
 * extensions page is opened by the worker where the browser allows it
 * (Chromium); Firefox does not, and its steps name the page instead.
 */
function ManualSteps({ notice }: { notice: UpdateNotice; }): React.JSX.Element {
    const t = useWords();
    const target = import.meta.env.BROWSER;
    const canOpen = extensionsPage(target, browser.runtime.id) !== null;
    return (
        <>
            <p>{t("popup.update.manual", { version: notice.version })}</p>
            <p className="muted">
                {t(canOpen ? "popup.update.stepsChromium" : "popup.update.stepsFirefox")}
            </p>
            <div className="notice-actions">
                <a
                    className="button notice-download"
                    href={downloadUrl(notice.url, packageBrowser(target))}
                    target="_blank"
                    rel="noreferrer"
                >
                    {t("popup.update.download")}
                </a>
                {canOpen ? (
                    <button
                        className="ghost"
                        onClick={() => void askBackground({ kind: "openExtensionsPage" })}
                    >
                        {t("popup.update.openExtensions")}
                    </button>
                ) : null}
                <a href={notice.url} target="_blank" rel="noreferrer">
                    {t("popup.update.changes")}
                </a>
            </div>
        </>
    );
}

/**
 * The one thing this popup says without being asked:
 *
 * - A newer version already on disk, put there by the install script's updater,
 *   starts by itself at the next safe moment (`lib/self-update.ts`). Said, with
 *   the way to start it now and what that costs.
 * - A newer version out, once per version (`update.shouldAnnounce`): what
 *   happens next for this kind of install, and for a copy loaded from a folder
 *   the package and the steps. Dismissed, it stays away until the next release;
 *   the version line at the foot still says it.
 */
function UpdateBanner({
    notice,
    pending,
    vaultOpen,
    dismissed,
    onDismiss
}: {
    notice: UpdateNotice | null;
    pending: string | null;
    /** Whether starting it now costs an unlock: with the vault locked or not
     *  connected, closing this is all it waits for. */
    vaultOpen: boolean;
    dismissed: string | null;
    onDismiss: (version: string) => void;
}): React.JSX.Element | null {
    const t = useWords();
    const [starting, setStarting] = useState(false);

    if (pending) {
        return (
            <div className="notice small">
                <p>
                    {vaultOpen
                        ? t("popup.update.ready", { version: pending })
                        : t("popup.update.readyOnClose", { version: pending })}
                </p>
                <button
                    className="ghost notice-act"
                    disabled={starting}
                    onClick={() => {
                        setStarting(true);
                        void askBackground({ kind: "restartNow" }).then(() => window.close());
                    }}
                >
                    {t("popup.update.startNow")}
                </button>
                {vaultOpen ? <p className="muted">{t("popup.update.startNowHint")}</p> : null}
            </div>
        );
    }
    if (!notice || !shouldAnnounce(notice, dismissed)) return null;
    return (
        <div className="notice small notice-update" role="status">
            <div className="notice-body">
                {notice.kind === "manual" ? (
                    <ManualSteps notice={notice} />
                ) : (
                    <p>
                        {notice.kind === "store"
                            ? t("popup.update.store", { version: notice.version })
                            : t("popup.update.auto", { version: notice.version })}
                    </p>
                )}
            </div>
            <button
                className="ghost notice-dismiss"
                aria-label={t("popup.update.dismiss")}
                title={t("popup.update.dismiss")}
                onClick={() => onDismiss(notice.version)}
            >
                {"×"}
            </button>
        </div>
    );
}

/**
 * Which version this is, at the foot of every screen, and whether a newer one
 * is out - with what happens next for this kind of install.
 *
 * "Up to date" only once Polaris has actually named a version: no answer yet is
 * not the same as nothing new. A copy updated by hand gets its steps back from
 * here once the notice above was dismissed; a store install gets "Update now",
 * which asks the store at once instead of waiting for its own schedule.
 */
function VersionLine({
    notice,
    pending,
    latest,
    updater,
    apply
}: UpdateState & {
    apply: (state: UpdateState) => void;
}): React.JSX.Element {
    const t = useWords();
    const [steps, setSteps] = useState(false);
    const running = browser.runtime.getManifest().version;
    const newer = pending ?? (notice && notice.kind !== "desktop" ? notice.version : null);
    const current = upToDate(latest, running, newer);
    const manual = !pending && notice?.kind === "manual" ? notice : null;
    return (
        <>
            <p className="version-line">
                <span>{t("popup.version.running", { version: running })}</span>
                {newer ? (
                    <>
                        <span>{t("popup.version.available", { version: newer })}</span>
                        {pending ? null : manual && !updater ? (
                            <button
                                className="link"
                                aria-expanded={steps}
                                onClick={() => setSteps((open) => !open)}
                            >
                                {t("popup.version.manual")}
                            </button>
                        ) : manual ? null : notice?.kind === "store" ? (
                            <span>{t("popup.version.store")}</span>
                        ) : notice?.kind === "auto" ? (
                            <span>{t("popup.version.auto")}</span>
                        ) : null}
                    </>
                ) : current ? (
                    <span>{t("popup.version.current")}</span>
                ) : null}
                <CheckUpdates
                    onChecked={apply}
                    currentShown={current}
                    updateNow={!pending && notice?.kind === "store"}
                />
            </p>
            {updater ? (
                <UpdaterBroken trouble={updater}>
                    {manual ? <ManualSteps notice={manual} /> : null}
                </UpdaterBroken>
            ) : manual && steps ? (
                <div className="notice small version-steps">
                    <ManualSteps notice={manual} />
                </div>
            ) : null}
        </>
    );
}
export function App(): React.JSX.Element {
    const t = useWords();
    const [status, refresh] = useStatus();
    const updates = useUpdate();
    const { notice: update, pending, dismissed, dismiss } = updates;
    const [held, setSection] = useSection();
    // Held while this is on screen: its closing is when a version waiting on
    // disk starts, without anybody pressing "Start it now".
    useEffect(() => {
        const port = browser.runtime.connect({ name: POPUP_PORT });
        return () => port.disconnect();
    }, []);
    /**
     * Asking Polaris to let this browser in, from the locked screen.
     *
     * The master password is one way past a locked vault and it is not always
     * the one that works: a vault whose keys this browser is no longer holding
     * refuses every password there is, and so does an extension too old to run
     * the derivation the account was moved to. Both used to end at a password
     * field with nothing else on the screen, which reads as a forgotten master
     * password - the one thing nobody can help with. The approval is the other
     * way in and it was already built; this only makes it reachable from the
     * screen where somebody is stuck.
     */
    const [way, setWay] = useState<"either" | "approval" | "password">("either");
    const askPolaris = useCallback(() => setWay("approval"), []);
    const askPassword = useCallback(() => setWay("password"), []);

    // Nothing at all until the worker has answered: a popup that flashed the
    // sign-in screen at somebody whose vault is open would be lying for a frame.
    if (!status) return <main className="pad" />;

    const shown = screenFor(status);
    // The vault section, remembered from before the account lost its vault, is
    // the home screen now: its row is gone, and so is everything behind it.
    const section = held === "vault" && status.canVault === false ? "home" : held;
    // Asked for, or found waiting. The second is what a popup reopened in the
    // middle of an approval lands on: the worker is still holding the request,
    // and this is the screen that can show its code. Saying so explicitly is what
    // makes the way back work - a request still in flight would otherwise send
    // somebody straight back to it the moment they left.
    const onApproval = way === "approval" || (way === "either" && status.awaitingApproval);

    // Before the account: which Polaris, then connecting this browser to it. The
    // accounts line stays under these, because adding a second account is exactly
    // when somebody needs the way back to the first.
    if (shown === "server" || shown === "link" || !status.server) {
        return (
            <div className="app">
                <UpdateBanner
                    notice={update}
                    pending={pending}
                    vaultOpen={status.unlocked}
                    dismissed={dismissed}
                    onDismiss={dismiss}
                />
                <PinHint />
                {shown === "link" && status.server ? (
                    <LinkPolaris server={status.server} onDone={refresh} />
                ) : (
                    <Connect onDone={refresh} />
                )}
                <Accounts status={status} onChange={refresh} />
                <ServersFold status={status} onChange={refresh} />
                <VersionLine {...updates} />
            </div>
        );
    }

    // Connected: the frame, and either the home screen or the section open in it.
    return (
        <div className="app">
            <UpdateBanner
                    notice={update}
                    pending={pending}
                    vaultOpen={status.unlocked}
                    dismissed={dismissed}
                    onDismiss={dismiss}
                />
            <PinHint />
            <TopBar status={status} onChange={refresh} onOpen={setSection} />
            {status.reach ? <LocalAddress reach={status.reach} onChange={refresh} /> : null}
            {section === "home" ? (
                <Home status={status} onOpen={setSection} />
            ) : section === "settings" ? (
                <>
                    <SectionBar title={t("shell.settings")} onBack={() => setSection("home")} />
                    <Settings
                        canPolar={status.canPolar !== false}
                        canVault={status.canVault !== false}
                    />
                </>
            ) : section === "vpn" ? (
                <>
                    <SectionBar title={t("vpn.title")} onBack={() => setSection("home")} />
                    <VpnPanel />
                </>
            ) : section === "servers" ? (
                <>
                    <SectionBar title={t("shell.hosts")} onBack={() => setSection("home")} />
                    <main>
                        <ServersPanel status={status} onChange={refresh} />
                    </main>
                </>
            ) : (
                <>
                    <SectionBar title={t("shell.vault")} onBack={() => setSection("home")} />
                    {status.unreachable ? (
                        <p className="notice" role="status">
                            {t("popup.unreachable")}
                        </p>
                    ) : null}
                    {shown === "signIn" || (shown === "unlock" && onApproval) ? (
                        <SignIn
                            server={status.server}
                            connected={status.connected}
                            canVault={status.canVault}
                            onDone={async () => {
                                setWay("either");
                                await refresh();
                            }}
                            // Only from the locked screen, where the password is
                            // still there to go back to. On the sign-in screen
                            // proper there is nothing behind it.
                            onBack={shown === "unlock" ? askPassword : undefined}
                        />
                    ) : shown === "unlock" ? (
                        <Unlock onDone={refresh} onApprove={askPolaris} />
                    ) : (
                        <Items
                            status={status}
                            onChange={refresh}
                            onSettings={() => setSection("settings")}
                        />
                    )}
                    {/* Making a password needs no vault: it is arithmetic in this
                        popup, the same generator the item list offers. Somebody
                        signing up for something with their vault locked is exactly
                        who wants one, and sending them through a master password
                        first to reach a local random number was a lock on a door
                        with no room behind it. Over the list it is the one inside
                        `Items`, which can also hand the value to the save form;
                        here there is no form to hand it to. */}
                    {shown === "signIn" || shown === "unlock" ? <Generator /> : null}
                </>
            )}
            <VersionLine {...updates} />
        </div>
    );
}

/**
 * Which address of the server the extension is on, when it is not the usual one,
 * and what keeps a local address out of use.
 *
 * The button is here and not in the worker for the reason every permission in
 * this popup is: a browser grants one only from a click, and the worker never
 * has one. Nothing is asked until it is pressed.
 */
function LocalAddress({
    reach,
    onChange
}: {
    reach: ReachStatus;
    onChange: () => Promise<void>;
}): React.JSX.Element | null {
    const t = useWords();
    const [asking, setAsking] = useState(false);
    const [denied, setDenied] = useState(false);

    const allow = async (): Promise<void> => {
        setAsking(true);
        setDenied(false);
        let granted = false;
        try {
            granted = await browser.permissions.request({
                origins: localPermissions(reach.missing)
            });
        } catch {
            granted = false;
        }
        setAsking(false);
        setDenied(!granted);
        if (granted) await onChange();
    };

    const lines: React.JSX.Element[] = [];
    if (reach.local) lines.push(<p key="local">{t("popup.reach.local")}</p>);
    if (reach.untrusted) lines.push(<p key="untrusted">{t("popup.reach.untrusted")}</p>);
    for (const host of reach.refused) {
        lines.push(<p key={`refused-${host}`}>{t("popup.reach.refused", { host })}</p>);
    }
    if (reach.missing.length > 0) {
        lines.push(
            <div key="missing" className="row wrap">
                <p className="muted small">{t("popup.reach.missing")}</p>
                <button className="ghost" disabled={asking} onClick={() => void allow()}>
                    {asking ? t("popup.reach.asking") : t("popup.reach.allow")}
                </button>
                {denied ? <p className="problem inline">{t("popup.reach.denied")}</p> : null}
            </div>
        );
    }
    if (lines.length === 0) return null;
    return (
        <div className="notice" role="status">
            {lines}
        </div>
    );
}

function Problem({ text }: { text: string | null }): React.JSX.Element | null {
    return text ? <p className="problem">{text}</p> : null;
}

function Connect({ onDone }: { onDone: () => Promise<void> }): React.JSX.Element {
    const t = useWords();
    const [typed, setTyped] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [asking, setAsking] = useState(false);
    // Not "is it non-empty": one letter is a URL the moment a scheme goes in
    // front of it, so the button went live on the first keystroke and pressing
    // it spent the one prompt a gesture is good for on a host that cannot exist.
    // Nor "is it an address": it has to answer as a Polaris, asked as it is typed.
    const check = useAddressCheck(typed);
    const usable = addable(check);

    const connect = async (): Promise<void> => {
        const origin = readOrigin(typed);
        if (!origin) {
            setError(t("errors.notAnAddress"));
            return;
        }
        setAsking(true);
        setError(null);

        // Asked here, inside the handler, and that is the whole point: a browser
        // refuses a permission request that did not come from a user gesture, and
        // the worker this used to be sent to has none. It failed with "This
        // function must be called during a user gesture", which reached the
        // screen as "Something went wrong." on a perfectly good address.
        // Only the address typed: Firefox grants a prompt all or nothing, so asking
        // for the local addresses here too would let a "no" to them block the
        // server itself. They are asked for on their own button once connected.
        let granted = false;
        try {
            granted = await browser.permissions.request({ origins: [`${origin}/*`] });
        } catch {
            granted = false;
        }
        if (!granted) {
            setAsking(false);
            setError(t("errors.noPermission"));
            return;
        }

        const reply = await askBackground({ kind: "connect", typed });
        setAsking(false);
        if (!reply.ok) {
            setError(reply.error);
            return;
        }
        await onDone();
    };

    return (
        <main className="pad">
            {/* i18n-ignore the product's name */}
            <h1>Polaris</h1>
            <p className="muted">{t("popup.connect.hint")}</p>
            <input
                autoFocus
                value={typed}
                // i18n-ignore an example address, the same in every language
                placeholder="polaris.example.com"
                onChange={(event) => {
                    setTyped(event.target.value);
                    setError(null);
                }}
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onKeyDown={(event) => event.key === "Enter" && usable && void connect()}
            />
            {error ? <Problem text={error} /> : <AddressNote check={check} />}
            {/* `usable`, not "something was typed". The permission prompt is the
                thing being protected: a browser grants one per gesture, and a
                button that lights up on the first keystroke spends it on a host
                that cannot exist - after which the reader is left with a refusal
                and no way to tell it from a real one. */}
            <button disabled={asking || !usable} onClick={() => void connect()}>
                {asking ? t("popup.connect.asking") : t("popup.connect.continue")}
            </button>
            <p className="muted small">{t("popup.connect.permission")}</p>
        </main>
    );
}

/**
 * Connecting this browser to Polaris.
 *
 * The extension's first step and the only one that needs a person. It shows a
 * short code, opens the page in Polaris that decides, and waits - in the worker,
 * because opening that tab is what closes this popup.
 *
 * Nothing is typed here and no password ever is: what approves this is somebody
 * already signed in to Polaris, in a browser Polaris can see.
 */
function LinkPolaris({
    server,
    onDone
}: {
    server: string;
    onDone: () => Promise<void>;
}): React.JSX.Element {
    const t = useWords();
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [waiting, setWaiting] = useState<{ userCode: string; pollMs: number } | null>(null);

    const ask = async (): Promise<void> => {
        setBusy(true);
        setError(null);
        const reply = await askBackground({ kind: "link" });
        setBusy(false);
        if (!reply.ok) {
            setError(reply.error);
            return;
        }
        if ("waiting" in reply && reply.userCode) {
            setWaiting({ userCode: reply.userCode, pollMs: reply.pollMs });
        }
    };

    /** What the worker says about the request in flight, as a screen. The worker
     *  owns the waiting; this only draws where it got to. */
    const read = useCallback(async (): Promise<void> => {
        const reply = await askBackground({ kind: "linkCheck" });
        if (!reply.ok) {
            setWaiting(null);
            setError(reply.error);
            return;
        }
        if (!("waiting" in reply)) return;
        if (reply.waiting === "pending" && reply.userCode) {
            const found = { userCode: reply.userCode, pollMs: reply.pollMs };
            setWaiting((was) =>
                was && was.userCode === found.userCode && was.pollMs === found.pollMs ? was : found
            );
            return;
        }
        setWaiting(null);
        if (reply.waiting === "approved") {
            await onDone();
            return;
        }
        if (reply.waiting === "none") return;
        setError(reply.waiting === "denied" ? t("popup.link.denied") : t("popup.link.expired"));
    }, [onDone, t]);

    // A request left in flight, found again on the way back in: opening this
    // popup is the only way back to it, since pressing the button opened a tab.
    useEffect(() => {
        void read();
    }, [read]);

    useEffect(() => {
        if (!waiting) return;
        const timer = window.setInterval(() => void read(), waiting.pollMs);
        return () => window.clearInterval(timer);
    }, [waiting, read]);

    if (waiting) {
        return (
            <main className="pad">
                <h1>{t("popup.link.waitingTitle")}</h1>
                <p className="muted">{t("popup.link.approveIn")}</p>
                <code className="value">{waiting.userCode}</code>
                <p className="muted small">{t("popup.link.nothingUntil")}</p>
                <button
                    className="ghost"
                    onClick={() => {
                        setWaiting(null);
                        void askBackground({ kind: "linkCancel" });
                    }}
                >
                    {t("popup.cancel")}
                </button>
            </main>
        );
    }

    return (
        <main className="pad">
            <h1>{t("popup.link.title")}</h1>
            <p className="muted">{new URL(server).host}</p>
            <Problem text={error} />
            <button disabled={busy} onClick={() => void ask()}>
                {busy ? t("popup.link.asking") : t("popup.link.connect")}
            </button>
            <p className="muted small">{t("popup.link.hint")}</p>
            <button
                className="ghost"
                onClick={() => void askBackground({ kind: "forgetServer" }).then(onDone)}
            >
                {t("popup.link.differentPolaris")}
            </button>
        </main>
    );
}

/**
 * Signing in, which is asking Polaris itself.
 *
 * A tab opens on the dashboard, somebody who is already signed in and has their
 * vault open says yes, and the keys arrive sealed to a pair this extension made
 * for the exchange. Nothing is typed here. That is a higher bar than typing a
 * password, not a lower one - it needs a session AND an unlocked vault, where a
 * password is only the password.
 *
 * The only way in, rather than the first of two. The master password opens a
 * vault and says nothing about whose account it belongs to, so a browser let in
 * that way is signed in to nothing this extension can name - which is why the
 * button offering it is gone. It still unlocks a vault that has locked itself,
 * and that is the screen after this one.
 */
function SignIn({
    server,
    connected,
    canVault,
    onDone,
    onBack
}: {
    server: string;
    connected: boolean;
    /** Whether this account may use a vault at all. */
    canVault: boolean;
    onDone: () => Promise<void>;
    /** Where this screen was reached from, when it was reached from somewhere:
     *  the locked vault, whose password field is still worth going back to. */
    onBack?: () => void;
}): React.JSX.Element {
    const t = useWords();
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    /** The request in flight: the code to show, and how often to ask about it. */
    const [waiting, setWaiting] = useState<{ userCode: string; pollMs: number } | null>(null);

    const ask = async (): Promise<void> => {
        setBusy(true);
        setError(null);
        const reply = await askBackground({ kind: "authorize" });
        setBusy(false);
        if (!reply.ok) {
            setError(reply.error);
            return;
        }
        if ("waiting" in reply && reply.userCode) {
            setWaiting({ userCode: reply.userCode, pollMs: reply.pollMs });
        }
    };

    const leave = async (request: { kind: "signOut" }): Promise<void> => {
        setError(null);
        const reply = await askBackground(request);
        if (!reply.ok) setError(reply.error);
        await onDone();
    };

    /**
     * What the worker says about the request in flight, as a screen.
     *
     * One reader for both the first look and every look after it, because they are
     * the same question: the worker owns the request and the waiting, and this only
     * draws whatever state it has reached. The code is held there rather than here
     * for the same reason - this popup does not outlive the tab it opened.
     */
    const readWaiting = useCallback(async (): Promise<void> => {
        const reply = await askBackground({ kind: "authorizeCheck" });
        if (!reply.ok) {
            setWaiting(null);
            setError(reply.error);
            return;
        }
        if (!("waiting" in reply)) return;
        if (reply.waiting === "pending" && reply.userCode) {
            // The same object while nothing has moved, so the timer below is not
            // torn down and rebuilt on every poll.
            const found = { userCode: reply.userCode, pollMs: reply.pollMs };
            setWaiting((was) =>
                was && was.userCode === found.userCode && was.pollMs === found.pollMs ? was : found
            );
            return;
        }
        setWaiting(null);
        if (reply.waiting === "approved") {
            await onDone();
            return;
        }
        if (reply.waiting === "none") return;
        setError(reply.waiting === "denied" ? t("popup.link.denied") : t("popup.link.expired"));
    }, [onDone, t]);

    // A request left in flight, found again on the way back in. Opening this popup
    // is the only way back to it: pressing the button opens a tab, and that is what
    // closed the popup. Without this the screen offers nothing but asking a second
    // time, which opens a second request and orphans the one somebody is in the
    // middle of approving.
    useEffect(() => {
        void readWaiting();
    }, [readWaiting]);

    // Asking after it, while one is in flight. The worker polls the server on its
    // own; this only reads where that got to, so nothing is lost when it closes.
    useEffect(() => {
        if (!waiting) return;
        const timer = window.setInterval(() => void readWaiting(), waiting.pollMs);
        return () => window.clearInterval(timer);
    }, [waiting, readWaiting]);

    const cancel = async (): Promise<void> => {
        setWaiting(null);
        await askBackground({ kind: "authorizeCancel" });
    };

    if (waiting) {
        return (
            <main className="pad">
                <h1>{t("popup.link.waitingTitle")}</h1>
                <p className="muted">{t("popup.link.approveIn")}</p>
                <code className="value">{waiting.userCode}</code>
                <p className="muted small">{t("popup.signIn.nothingUntil")}</p>
                <button className="ghost" onClick={() => void cancel()}>
                    {t("popup.cancel")}
                </button>
            </main>
        );
    }

    if (!canVault) {
        return (
            <main className="pad">
                <p className="muted small">
                    {t("popup.signIn.noVault", { host: new URL(server).host })}
                </p>
            </main>
        );
    }

    return (
        <main className="pad">
            <Problem text={error} />
            <button disabled={busy} onClick={() => void ask()}>
                {busy ? t("popup.link.asking") : t("popup.signIn.connect")}
            </button>
            {/* What it needs, before what it does. The requirement was the last
                clause of the sentence, under a button that said "Sign in with
                Polaris" - so this read as signing in to Polaris, and the vault
                turned up as a surprise on the other tab. What this connects to is
                the password vault; saying so is not a smaller promise, it is the
                true one. */}
            <p className="muted small">{t("popup.signIn.hint")}</p>
            {/* The master password is no longer a way in, and the button that
                offered it is gone rather than left to fail: it opens the vault
                without signing in to the account, which is the state the popup now
                sends back here. It is still what unlocks a vault that has been
                left alone - that is the screen after this one. */}
            {/* The way to a different server. Off the main path, because most
                people have one Polaris - but without it, setting an account aside
                to add another would strand somebody on whichever address they
                happened to name first. */}
            {connected ? (
                <button className="ghost" onClick={() => void leave({ kind: "signOut" })}>
                    {t("popup.signIn.signOut")}
                </button>
            ) : null}
            {onBack ? (
                <button className="ghost" onClick={onBack}>
                    {t("popup.signIn.usePassword")}
                </button>
            ) : null}
        </main>
    );
}

function Unlock({
    onDone,
    onApprove
}: {
    onDone: () => Promise<void>;
    /** The other way past a locked vault, for when the password is not the thing
     *  standing in the way. */
    onApprove: () => void;
}): React.JSX.Element {
    const t = useWords();
    const [password, setPassword] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const unlock = async (): Promise<void> => {
        setBusy(true);
        setError(null);
        const reply = await askBackground({ kind: "unlock", password });
        setBusy(false);
        if (!reply.ok) {
            setError(reply.error);
            return;
        }
        await onDone();
    };

    return (
        <main className="pad">
            <h1>{t("popup.unlock.title")}</h1>
            <input
                autoFocus
                type="password"
                value={password}
                placeholder={t("popup.unlock.placeholder")}
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => event.key === "Enter" && void unlock()}
            />
            <Problem text={error} />
            <button disabled={busy || password === ""} onClick={() => void unlock()}>
                {busy ? t("popup.unlock.opening") : t("popup.unlock.unlock")}
            </button>
            {/* The way out of the one screen that had none. A password field on
                its own can only be read as "you have forgotten it", and two of
                the three reasons this refuses have nothing to do with what was
                typed - see `lib/unlock`. */}
            <button className="ghost" onClick={onApprove}>
                {t("popup.unlock.fromPolaris")}
            </button>
        </main>
    );
}

/** The answer the worker reads when it registers the inline script. Written
 *  here and nowhere else, from the press that asked the browser for the grant. */
const EVERYWHERE = storage.defineItem<boolean>("local:inline.everywhere", { fallback: true });
/** Settings' "Fill in from the vault"; off draws nothing inside any page. */
const PAGE_FILLING = storage.defineItem<boolean>(PAGE_FILLING_KEY, { fallback: true });

/**
 * "Show Polaris on every site": the list under a login box on every page, the
 * way a password manager usually works, rather than one site at a time.
 *
 * On from the start on Chromium, whose build holds every web page (see
 * `wxt.config.ts`); where the grant is missing - a browser that let somebody
 * withhold it - turning it on asks for it again in the browser's own prompt.
 *
 * Turning it off stops the registration but keeps the grant: the broad grant
 * covers the Polaris server too, and giving it back could cut the vault off from
 * its own server. The browser's extension settings remove it for anybody who
 * wants it gone.
 */
function useEverywhere(t: Words): {
    everywhere: boolean | null;
    possible: boolean;
    turn: (on: boolean) => Promise<string | null>;
} {
    const [everywhere, setEverywhere] = useState<boolean | null>(null);
    const possible = Boolean(browser.scripting?.registerContentScripts);

    useEffect(() => {
        if (!possible) return;
        void Promise.all([
            EVERYWHERE.getValue(),
            browser.permissions.contains({ origins: [...EVERY_SITE] }).catch(() => false)
        ]).then(([chosen, held]) => setEverywhere(chosen && held));
    }, [possible]);

    const turn = async (on: boolean): Promise<string | null> => {
        if (on) {
            let allowed = false;
            try {
                allowed = await browser.permissions.request({ origins: [...EVERY_SITE] });
            } catch {
                allowed = false;
            }
            if (!allowed) return t("popup.sites.noEveryPermission");
        }
        await EVERYWHERE.setValue(on);
        const reply = await askBackground({ kind: "startInline" });
        setEverywhere(on);
        return reply.ok ? null : reply.error;
    };

    return { everywhere, possible, turn };
}

function OnEverySite({
    everywhere,
    turn
}: {
    everywhere: boolean;
    turn: (on: boolean) => Promise<string | null>;
}): React.JSX.Element {
    const t = useWords();
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);

    const press = async (): Promise<void> => {
        setBusy(true);
        setNote(null);
        const problem = await turn(!everywhere);
        setBusy(false);
        setNote(problem ?? (everywhere ? t("popup.sites.reloadOpen") : null));
    };

    return (
        <>
            <div className="row">
                <span className="muted small">
                    {everywhere ? t("popup.sites.everywhereOn") : t("popup.sites.everywhereOff")}
                </span>
                <div className="acts">
                    <button
                        className="ghost"
                        disabled={busy}
                        title={
                            everywhere ? t("popup.sites.onlySomeHint") : t("popup.sites.everyHint")
                        }
                        onClick={() => void press()}
                    >
                        {everywhere ? t("popup.sites.onlySome") : t("popup.sites.every")}
                    </button>
                </div>
            </div>
            {note ? <p className="muted small">{note}</p> : null}
        </>
    );
}

/**
 * Whether Polaris shows itself inside the pages of this site.
 *
 * The thing it turns on is the mark beside a login box, the generator on a
 * sign-up form, and the offer to save what was just typed - none of which the
 * popup can do, because all of them mean running a script inside somebody else's
 * page. This extension asks for no standing access to any site, so that access
 * arrives here, one host at a time, from the person looking at the host.
 *
 * The request is made here rather than sent to the worker, and it has to be: a
 * browser refuses a permission request that did not come from a user gesture, and
 * a worker has none. What the worker does afterwards is the half the popup
 * cannot - registering the script and running it in the tab already open, so the
 * marks appear without a reload.
 *
 * Absent entirely where it would be noise: on Polaris's own site, which fills its
 * own forms, and on a browser whose extensions cannot inject a script at runtime
 * at all.
 */
function OnThisSite({
    url,
    host,
    server
}: {
    url: string | null;
    host: string | null;
    server: string | null;
}): React.JSX.Element | null {
    const t = useWords();
    const [granted, setGranted] = useState<boolean | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const origin = url === null ? null : readOrigin(url);
    // Manifest v2 has no `scripting` namespace, so on Firefox this is a feature
    // the browser does not have rather than one somebody has not switched on.
    const possible = Boolean(browser.scripting?.registerContentScripts);

    useEffect(() => {
        if (!origin || !possible) return;
        void browser.permissions
            .contains({ origins: [`${origin}/*`] })
            .then(setGranted)
            .catch(() => setGranted(false));
    }, [origin, possible]);

    if (!origin || !host || !possible || granted === null) return null;
    // Its own site, which has the vault open in a tab of its own.
    if (server !== null && readOrigin(server) === origin) return null;

    const turnOn = async (): Promise<void> => {
        setBusy(true);
        setNote(null);
        let allowed = false;
        try {
            allowed = await browser.permissions.request({ origins: [`${origin}/*`] });
        } catch {
            allowed = false;
        }
        if (!allowed) {
            setBusy(false);
            setNote(t("popup.sites.noSitePermission"));
            return;
        }
        const reply = await askBackground({ kind: "startInline" });
        setBusy(false);
        setGranted(true);
        if (!reply.ok) setNote(reply.error);
    };

    const turnOff = async (): Promise<void> => {
        setBusy(true);
        try {
            await browser.permissions.remove({ origins: [`${origin}/*`] });
        } catch {
            // Refused by the browser, which the line below then reports honestly:
            // the state is re-read rather than assumed.
        }
        const held = await browser.permissions
            .contains({ origins: [`${origin}/*`] })
            .catch(() => true);
        setGranted(held);
        setBusy(false);
        // A script already running in a page cannot be taken back out of it, and
        // somebody who still sees the mark after switching this off would read
        // that as a switch that does nothing.
        setNote(held ? null : t("popup.sites.reloadPage"));
    };

    return (
        <>
            <div className="row">
                <span className="muted small">
                    {granted
                        ? t("popup.sites.shownOn", { host })
                        : t("popup.sites.notShownOn", { host })}
                </span>
                <div className="acts">
                    <button
                        className="ghost"
                        disabled={busy}
                        title={
                            granted ? t("popup.sites.notHereHint") : t("popup.sites.showHereHint")
                        }
                        onClick={() => void (granted ? turnOff() : turnOn())}
                    >
                        {granted ? t("popup.sites.notHere") : t("popup.sites.showHere")}
                    </button>
                </div>
            </div>
            {note ? <p className="muted small">{note}</p> : null}
        </>
    );
}

/**
 * The generator's choices, read from storage and written back when they change.
 *
 * The defaults until storage answers, which is a frame or two: a generator opened
 * in that gap makes one password with the defaults and a second the moment the
 * saved choices land, rather than waiting on a read to draw anything. Written
 * only when a choice actually differs, and a browser that refuses the write keeps
 * the choice for as long as the popup is open - remembering is a convenience, not
 * something a password depends on.
 */
function useGeneratorOptions(): [GeneratorOptions, (next: GeneratorOptions) => void] {
    const [options, setOptions] = useState<GeneratorOptions>(GENERATOR_DEFAULTS);
    // Somebody who changed a choice before the saved ones arrived keeps theirs:
    // the read landing late must not put back what they just moved away from.
    const chosen = useRef(false);
    useEffect(() => {
        let alive = true;
        void storage
            .getItem<unknown>(GENERATOR_KEY)
            .then((held) => {
                if (alive && !chosen.current) setOptions(readGeneratorOptions(held));
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, []);
    const choose = useCallback(
        (next: GeneratorOptions) => {
            if (sameOptions(options, next)) return;
            chosen.current = true;
            setOptions(next);
            void storage.setItem(GENERATOR_KEY, next).catch(() => undefined);
        },
        [options]
    );
    return [options, choose];
}

/**
 * Making up a password, where somebody is already signing up for something.
 *
 * Closed until asked for, because most visits here are to read a password rather
 * than to invent one, and a panel of options above the list would be in the way
 * of the common case every time to serve the rare one.
 *
 * The generating is `@polaris/core`'s, the same module the web vault uses, so
 * a password made here and one made there are drawn the same way. This makes a
 * string and saves nothing itself: "Use it" hands it to the form above, and the
 * copy button hands it to whatever somebody is signing up to. What it is made of
 * is remembered for this browser, and the generator inside a page reads the same
 * choices - see `lib/generator`.
 *
 * It needs no vault, no account and no server, which is why it is offered on
 * every screen rather than behind the item list. Where there is no save form to
 * hand a password to there is no "Use it" either, and copying is the whole of it.
 */
function Generator({ onUse }: { onUse?: (value: string) => void }): React.JSX.Element {
    const t = useWords();
    const [open, setOpen] = useState(false);
    const [options, setOptions] = useGeneratorOptions();
    const [value, setValue] = useState<string | null>(null);
    const [shown, setShown] = useState(true);
    const [note, setNote] = useState<string | null>(null);
    // Bumped by "make another", so the same choices can ask for a new password.
    const [draw, setDraw] = useState(0);
    const clearing = useRef<number | null>(null);

    useEffect(
        () => () => {
            if (clearing.current !== null) window.clearTimeout(clearing.current);
        },
        []
    );

    // A new password whenever the panel opens, a choice changes, or somebody
    // asks for another - made in an effect because it is random, and a render
    // has to draw the same thing every time it runs.
    useEffect(() => {
        if (!open) return;
        setValue(generatePassword(options));
        setNote(null);
    }, [open, options, draw]);

    const [copied, markCopied] = useCopied();

    const copy = async (): Promise<void> => {
        if (!value) return;
        try {
            await navigator.clipboard.writeText(value);
        } catch {
            setNote(t("popup.clipboard.refused"));
            return;
        }
        markCopied("generated");
        setNote(t("popup.clipboard.copied", { seconds: CLEAR_AFTER_MS / 1000 }));
        if (clearing.current !== null) window.clearTimeout(clearing.current);
        clearing.current = window.setTimeout(() => {
            void navigator.clipboard.writeText("");
        }, CLEAR_AFTER_MS);
    };

    if (!open) {
        return (
            <div className="row">
                <button className="ghost" onClick={() => setOpen(true)}>
                    {t("menu.generate")}
                </button>
            </div>
        );
    }

    return (
        <GeneratorPanel
            value={value}
            options={options}
            onOptions={setOptions}
            shown={shown}
            onShown={setShown}
            copied={copied === "generated"}
            note={note}
            onAgain={() => setDraw((was) => was + 1)}
            onCopy={() => void copy()}
            onClose={() => setOpen(false)}
            onUse={
                onUse
                    ? () => {
                          if (value) onUse(value);
                      }
                    : undefined
            }
        />
    );
}

/**
 * The six digits beside an item that carries them, and how long they have left.
 *
 * Asked of the worker rather than computed here, because the secret stays there -
 * what crosses is a code that expires on its own within the minute. Re-asked when
 * the countdown runs out rather than on a fixed timer, so the digits on screen are
 * never the previous period's.
 */
/**
 * The seconds left, as a ring that empties.
 *
 * The same shape the vault draws in the dashboard, down to the radius and the
 * thresholds, because it answers the same question in both places: somebody
 * looking at six digits wants to know whether there is time to type them, and
 * that is a shape rather than an arithmetic. Redrawn here rather than imported -
 * the dashboard's is a Tailwind component and this popup ships no Tailwind - so
 * the numbers are copied and the colors come from the tokens in `style.css`.
 */
function CountdownRing({ left, of }: { left: number; of: number }): React.JSX.Element {
    const t = useWords();
    const period = Math.max(1, of);
    const held = Math.max(0, Math.min(period, left));
    const radius = 9;
    const circumference = 2 * Math.PI * radius;
    const tone = held <= 5 ? "danger" : held <= Math.max(8, period / 3) ? "warning" : "success";

    return (
        <span
            className={`ring ${tone}`}
            role="timer"
            aria-label={t("popup.items.secondsLeft", { count: held })}
        >
            <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle
                    cx="12"
                    cy="12"
                    r={radius}
                    fill="none"
                    strokeWidth="2.5"
                    className="track"
                />
                <circle
                    cx="12"
                    cy="12"
                    r={radius}
                    fill="none"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    stroke="currentColor"
                    strokeDasharray={circumference}
                    strokeDashoffset={circumference * (1 - held / period)}
                />
            </svg>
            <span className="ring-left">{held}</span>
        </span>
    );
}

function TotpCell({
    id,
    done,
    onCopy
}: {
    id: string;
    /** Whether this code was just copied. */
    done: boolean;
    onCopy: () => void;
}): React.JSX.Element | null {
    const t = useWords();
    const [code, setCode] = useState<string | null>(null);
    const [left, setLeft] = useState(0);

    useEffect(() => {
        let alive = true;
        const ask = async (): Promise<void> => {
            const reply = await askBackground({ kind: "totpNow", id });
            if (!alive) return;
            if (reply.ok && "remaining" in reply) {
                setCode(reply.code);
                setLeft(reply.remaining);
            } else {
                setCode(null);
            }
        };
        void ask();
        const tick = window.setInterval(() => {
            setLeft((was) => {
                if (was <= 1) {
                    void ask();
                    return 30;
                }
                return was - 1;
            });
        }, 1000);
        return () => {
            alive = false;
            window.clearInterval(tick);
        };
    }, [id]);

    if (!code) return null;
    // Grouped in threes, which is how everybody reads a code off a screen.
    const shown = code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
    return (
        <button
            type="button"
            className="field"
            title={t("popup.items.copyCode")}
            aria-label={t("popup.items.copyCode")}
            onClick={onCopy}
        >
            <CountdownRing left={left} of={30} />
            <span className="code">{shown}</span>
            {done ? <CheckMark /> : <CopyMark />}
        </button>
    );
}

/**
 * One value on a login, as a line that copies itself when pressed.
 *
 * The whole line is the button rather than an icon at the end of it: at 360
 * pixels a row of four labeled buttons is most of the width, and the thing
 * somebody wants is almost always "give me that value". A password is shown as
 * dots here - reading it off the screen is `PasswordField`'s eye - and a login
 * with no username says so rather than drawing an empty line that looks
 * pressable and is not.
 */
function Field({
    copyLabel,
    shown,
    mono,
    done,
    onCopy
}: {
    /** What pressing it does, said out loud: "Copy the username". */
    copyLabel: string;
    shown: string;
    mono?: boolean;
    /** Whether this value was just copied. */
    done?: boolean;
    onCopy: (() => void) | null;
}): React.JSX.Element {
    if (!onCopy) {
        return (
            <span className="field empty">
                <span className="muted small">{shown}</span>
            </span>
        );
    }
    return (
        <button
            type="button"
            className="field"
            title={copyLabel}
            aria-label={copyLabel}
            onClick={onCopy}
        >
            <span className={mono ? "shown mono" : "shown"}>{shown}</span>
            {done ? <CheckMark /> : <CopyMark />}
        </button>
    );
}

/** How long a password asked to be shown stays on screen before it is dots again. */
const REVEAL_FOR_MS = 30_000;

/**
 * The password line, with an eye next to it for reading it instead of copying it.
 *
 * Somebody typing a password into a TV, a phone or another computer has nothing
 * to paste it into, so copying alone left them with dots. The value is asked for
 * only when the eye is pressed - through the same `copy` request the line uses,
 * which a web page cannot send (see `FROM_PAGE`) - and goes back to dots on its
 * own after `REVEAL_FOR_MS`, or when the popup closes, so a password is never
 * left on a screen nobody is looking at.
 */
function PasswordField({
    id,
    done,
    onCopy,
    onNote
}: {
    id: string;
    /** Whether the password was just copied. */
    done: boolean;
    onCopy: () => void;
    /** The popup's note line: why the password could not be shown, or `null` once it was. */
    onNote: (note: string | null) => void;
}): React.JSX.Element {
    const t = useWords();
    const [value, setValue] = useState<string | null>(null);
    const hiding = useRef<number | null>(null);
    const mounted = useRef(true);
    const asking = useRef(false);

    const stopTimer = (): void => {
        if (hiding.current !== null) window.clearTimeout(hiding.current);
        hiding.current = null;
    };
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            stopTimer();
        };
    }, []);

    const toggle = async (): Promise<void> => {
        if (asking.current) return;
        stopTimer();
        if (value !== null) {
            setValue(null);
            return;
        }
        asking.current = true;
        const reply = await askBackground({ kind: "copy", id, field: "password" }).finally(() => {
            asking.current = false;
        });
        if (!mounted.current) return;
        if (!reply.ok || !("value" in reply)) {
            if (!reply.ok) onNote(reply.error);
            return;
        }
        onNote(null);
        setValue(reply.value);
        hiding.current = window.setTimeout(() => setValue(null), REVEAL_FOR_MS);
    };

    const shown = value !== null;
    return (
        // Shown, it wraps rather than ending in an ellipsis: a password cut short
        // is one nobody can type in from the screen.
        <div className={shown ? "secret revealed" : "secret"}>
            <Field
                copyLabel={t("popup.items.copyPassword")}
                shown={value ?? "••••••••••"}
                mono
                done={done}
                onCopy={onCopy}
            />
            <button
                type="button"
                className="icon small"
                aria-label={shown ? t("generator.hidePassword") : t("generator.showPassword")}
                title={shown ? t("generator.hidePassword") : t("generator.showPassword")}
                onClick={() => void toggle()}
            >
                <EyeMark struck={shown} />
            </button>
        </div>
    );
}

/**
 * Replacing one login's password.
 *
 * The new password is shown rather than masked, which is deliberate: the point of
 * changing it here is to set the same one on the site, and a value somebody cannot
 * read is one they cannot type in. It is a field rather than a label so a password
 * chosen somewhere else can be pasted into it.
 *
 * Nothing about the old password crosses into this popup. The worker reads it from
 * what it already holds and moves it into the item's history itself, so replacing a
 * password never requires having seen it.
 */
function ChangePassword({
    item,
    onClose,
    onChange
}: {
    item: ItemSummary;
    onClose: () => void;
    onChange: () => Promise<void>;
}): React.JSX.Element {
    const t = useWords();
    const [password, setPassword] = useState("");
    const [refused, setRefused] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    // The generator's choices, so "make one up" here makes what it makes there.
    const [options] = useGeneratorOptions();

    const submit = async (): Promise<void> => {
        setBusy(true);
        setRefused(null);
        const reply = await askBackground({ kind: "changePassword", id: item.id, password });
        setBusy(false);
        if (!reply.ok) {
            setRefused(reply.error);
            return;
        }
        onClose();
        await onChange();
    };

    return (
        <div className="row wrap">
            <span className="muted small">{t("popup.change.for", { name: item.name })}</span>
            <input
                autoFocus
                value={password}
                placeholder={t("popup.change.placeholder")}
                aria-label={t("popup.change.for", { name: item.name })}
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => event.key === "Enter" && password !== "" && void submit()}
            />
            <div className="acts">
                <button
                    className="ghost"
                    title={t("popup.change.makeOne")}
                    onClick={() => setPassword(generatePassword(options) ?? "")}
                >
                    {t("popup.change.makeOne")}
                </button>
                <button
                    className="ghost"
                    disabled={busy || password === ""}
                    onClick={() => void submit()}
                >
                    {busy ? t("popup.saving") : t("popup.save")}
                </button>
                <button className="ghost" onClick={onClose}>
                    {t("popup.cancel")}
                </button>
            </div>
            <p className="muted small">{t("popup.change.onSiteToo")}</p>
            <Problem text={refused} />
        </div>
    );
}

/**
 * Saving the login for the page somebody is on.
 *
 * Closed until asked for, like the generator: most visits here are to read a
 * password rather than to add one, and a form standing open above the list would
 * be in the way of the common case to serve the rarer one.
 *
 * Prefilled with what is already known - the site's name and its address - because
 * the alternative is somebody retyping what the popup could see. Checked on every
 * keystroke by `readIntendedLogin`, the same function the worker decides with, so
 * the button says why it is disabled instead of failing after the press.
 */
function SaveLogin({
    url,
    host,
    offered,
    onUsed,
    onChange
}: {
    url: string | null;
    host: string | null;
    /** A password the generator has just made, to open this form around it. */
    offered: string | null;
    onUsed: () => void;
    onChange: () => Promise<void>;
}): React.JSX.Element {
    const t = useWords();
    const [open, setOpen] = useState(false);
    const [name, setName] = useState("");
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [refused, setRefused] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    // A password made next door arrives here rather than through the clipboard.
    // Taken once and then let go, so a later render does not put it back over
    // something that has since been typed over it.
    useEffect(() => {
        if (offered === null) return;
        setOpen(true);
        setPassword(offered);
        setName((was) => (was === "" ? (host ?? "") : was));
        setRefused(null);
        onUsed();
    }, [offered, host, onUsed]);

    const typed = { name, username, password, uri: url ?? "" };
    const check = readIntendedLogin(typed, t);
    // Nothing is said until something has been typed: an error under an untouched
    // form is a complaint about not having started yet.
    const started = name !== "" || username !== "" || password !== "";

    // What the server refused wins over what the form can see, because it is the
    // newer and more specific answer: a reader who has just been told the session
    // ended is not helped by going back to "give it a name".
    let problem: string | null = refused;
    if (problem === null && started && !check.ok) problem = check.error;

    const save = async (): Promise<void> => {
        setBusy(true);
        setRefused(null);
        const reply = await askBackground({ kind: "save", ...typed });
        setBusy(false);
        if (!reply.ok) {
            setRefused(reply.error);
            return;
        }
        setOpen(false);
        setName("");
        setUsername("");
        setPassword("");
        await onChange();
    };

    if (!open) {
        return (
            <div className="row">
                <button
                    className="ghost"
                    onClick={() => {
                        setOpen(true);
                        setName(host ?? "");
                        setRefused(null);
                    }}
                >
                    {host ? t("popup.saveLogin.forPage") : t("popup.saveLogin.open")}
                </button>
            </div>
        );
    }

    return (
        <div className="row wrap">
            <input
                autoFocus
                value={name}
                placeholder={t("popup.saveLogin.name")}
                aria-label={t("popup.saveLogin.name")}
                onChange={(event) => setName(event.target.value)}
            />
            <input
                value={username}
                placeholder={t("popup.saveLogin.username")}
                aria-label={t("popup.saveLogin.username")}
                onChange={(event) => setUsername(event.target.value)}
            />
            <input
                type="password"
                value={password}
                placeholder={t("popup.saveLogin.password")}
                aria-label={t("popup.saveLogin.password")}
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => event.key === "Enter" && check.ok && void save()}
            />
            <span className="muted small">
                {url
                    ? t("popup.saveLogin.savedFor", { where: host ?? url })
                    : t("popup.saveLogin.noPage")}
            </span>
            <div className="acts">
                <button className="ghost" disabled={busy || !check.ok} onClick={() => void save()}>
                    {busy ? t("popup.saving") : t("popup.save")}
                </button>
                <button className="ghost" onClick={() => setOpen(false)}>
                    {t("popup.cancel")}
                </button>
            </div>
            <Problem text={problem} />
        </div>
    );
}

/**
 * How long the vault stays open while nobody is using it.
 *
 * Here rather than buried in an options page, because it is the one setting that
 * decides how exposed an unattended screen is, and somebody who wants it shorter
 * should not have to go looking. The choices and the default are `lib/lock.ts`'s,
 * which is also what the worker enforces - so the list cannot drift from what is
 * actually accepted.
 */
function Timeout({
    status,
    onChange
}: {
    status: VaultStatus;
    onChange: () => Promise<void>;
}): React.JSX.Element {
    const t = useWords();
    return (
        <div className="row">
            <label className="muted small" id="vault-timeout-label" htmlFor="vault-timeout">
                {t("popup.lockAfter")}
            </label>
            <div className="acts">
                <Picker
                    id="vault-timeout"
                    aria-labelledby="vault-timeout-label"
                    value={status.timeoutMs}
                    options={timeoutChoices(t).map((choice) => ({
                        value: choice.ms,
                        label: choice.label
                    }))}
                    onChange={(timeoutMs) => {
                        void askBackground({ kind: "setTimeout", timeoutMs }).then(onChange);
                    }}
                />
            </div>
        </div>
    );
}

/**
 * Which account this is, and the way to another one.
 *
 * Two things the popup could not do, which turn out to be one thing. It knew how
 * to read a vault and not whose account the vault was on, so the only way to find
 * out was to open the dashboard and look. And it could hold exactly one account at
 * a time, so reaching the second meant signing out of the first, naming the server
 * again, and approving again - for an account it had been signed into ten seconds
 * earlier.
 *
 * So the line says who is in front, and opening it lists everyone else signed in
 * here. Switching is one press. Adding one sets the current account aside rather
 * than ending it, which is the difference between a second account and a
 * replacement.
 *
 * What a row is called comes from `lib/accounts`, not from here, because the same
 * fallback - name, then email, then the server's host - has to hold for a Polaris
 * too old to name its own account. A row nobody can identify is not a row.
 */
function Accounts({
    status,
    onChange
}: {
    status: VaultStatus;
    onChange: () => Promise<void>;
}): React.JSX.Element | null {
    const t = useWords();
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);

    // Nothing at all before anything has been signed into. Otherwise this is the
    // one thing that would appear on a first run, saying nothing, above a form
    // still asking which Polaris this is.
    if (status.accounts.length === 0) return null;

    const active = status.accounts.find((one) => one.id === status.activeId) ?? null;
    const others = status.accounts.filter((one) => one.id !== status.activeId);

    const act = async (request: Request): Promise<void> => {
        setBusy(true);
        setRefused(null);
        const reply = await askBackground(request);
        setBusy(false);
        if (!reply.ok) {
            setRefused(reply.error);
            return;
        }
        setOpen(false);
        await onChange();
    };

    return (
        <div className="row wrap">
            <span className="muted small">
                {active
                    ? t.rich("popup.accounts.signedInAs", {
                          who: () => (
                              <span
                                  key="who"
                                  className="who-name"
                                  title={active.email ?? undefined}
                              >
                                  {describeAccount(active)}
                              </span>
                          )
                      })
                    : t("popup.accounts.signingIn")}
            </span>
            <div className="acts">
                <button className="ghost" disabled={busy} onClick={() => setOpen(!open)}>
                    {open
                        ? t("generator.hide")
                        : others.length > 0
                          ? t("popup.accounts.switchCount", { count: others.length })
                          : t("popup.accounts.accounts")}
                </button>
            </div>
            {open ? (
                <ul className="accounts">
                    {others.map((one) => (
                        <li key={one.id}>
                            <button
                                className="account"
                                disabled={busy}
                                title={t("shell.switchTo", { name: describeAccount(one) })}
                                onClick={() => void act({ kind: "switchAccount", id: one.id })}
                            >
                                <span className="shown">{describeAccount(one)}</span>
                                <span className="account-where">{accountHost(one.origin)}</span>
                            </button>
                        </li>
                    ))}
                    {/* Only where there is an account to set aside. With none in
                        front, the screen above this already IS the way in, and a
                        button offering to start another one goes nowhere. */}
                    {active ? (
                        <li>
                            <button
                                className="account"
                                disabled={busy}
                                onClick={() => void act({ kind: "addAccount" })}
                            >
                                {t("shell.addAccount")}
                            </button>
                        </li>
                    ) : null}
                </ul>
            ) : null}
            <Problem text={refused} />
        </div>
    );
}

function Items({
    status,
    onChange,
    onSettings
}: {
    status: VaultStatus;
    onChange: () => Promise<void>;
    onSettings: () => void;
}): React.JSX.Element {
    const t = useWords();
    const [suggested, setSuggested] = useState<readonly ItemSummary[]>([]);
    const [found, setFound] = useState<readonly ItemSummary[]>([]);
    const [query, setQuery] = useState("");
    const [note, setNote] = useState<string | null>(null);
    // The page somebody is on, kept so saving a login for it does not ask them to
    // type an address the popup can already see.
    const [pageUrl, setPageUrl] = useState<string | null>(null);
    // A password the generator has just made, on its way into the save form above
    // it. Nobody retypes twenty random characters, and sending it out to the
    // clipboard and back would be a round trip through the one place worth keeping
    // a password out of.
    const [offered, setOffered] = useState<string | null>(null);
    const takeOffered = useCallback(() => setOffered(null), []);
    // The item whose password is being replaced, if any. One at a time: a form per
    // row would put a password field beside every login in the list.
    const [changing, setChanging] = useState<ItemSummary | null>(null);
    const clearing = useRef<number | null>(null);
    // The site in front of somebody and whether they have shut this out of it,
    // asked of the worker rather than worked out here: the popup does not hold
    // the list, and the answer has to be the same one the badge and the fill use.
    const [here, setHere] = useState<{ host: string | null; blocked: boolean }>({
        host: null,
        blocked: false
    });
    const inline = useEverywhere(t);
    const [pagesOn, setPagesOn] = useState<boolean | null>(null);

    useEffect(() => {
        void PAGE_FILLING.getValue()
            .then(setPagesOn)
            .catch(() => setPagesOn(true));
    }, []);

    useEffect(() => {
        void (async () => {
            const reply = await askBackground({ kind: "blocked" });
            if (reply.ok && "blocked" in reply)
                setHere({ host: reply.host, blocked: reply.blocked });
        })();
    }, []);

    useEffect(() => {
        void (async () => {
            const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
            if (tab?.url && /^https?:/i.test(tab.url)) {
                setPageUrl(tab.url);
                const reply = await askBackground({ kind: "itemsFor", url: tab.url });
                if (reply.ok && "items" in reply) setSuggested(reply.items);
            }
        })();
    }, []);

    useEffect(() => {
        void (async () => {
            const reply = await askBackground({ kind: "items", query });
            if (reply.ok && "items" in reply) setFound(reply.items);
        })();
    }, [query]);

    useEffect(
        () => () => {
            if (clearing.current !== null) window.clearTimeout(clearing.current);
        },
        []
    );

    const [copied, markCopied] = useCopied();

    const copy = async (item: ItemSummary, field: "username" | "password" | "totp") => {
        const reply = await askBackground({ kind: "copy", id: item.id, field });
        if (!reply.ok || !("value" in reply)) {
            setNote(reply.ok ? null : reply.error);
            return;
        }
        try {
            await navigator.clipboard.writeText(reply.value);
        } catch {
            setNote(t("popup.clipboard.refused"));
            return;
        }
        markCopied(`${item.id}:${field}`);
        setNote(
            field === "username"
                ? t("popup.clipboard.username")
                : t("popup.clipboard.copied", { seconds: CLEAR_AFTER_MS / 1000 })
        );
        if (field !== "username") {
            if (clearing.current !== null) window.clearTimeout(clearing.current);
            clearing.current = window.setTimeout(() => {
                void navigator.clipboard.writeText("");
            }, CLEAR_AFTER_MS);
        }
    };

    const fill = async (item: ItemSummary) => {
        const reply = await askBackground({ kind: "fill", id: item.id });
        if (!reply.ok) {
            setNote(reply.error);
            return;
        }
        window.close();
    };

    /**
     * One login, as three lines that copy themselves.
     *
     * It used to be a name and five buttons - Fill, User, Pass, New, Code - which
     * at 360 pixels left the name about eight characters before it was cut, and
     * named every button after the thing it copied rather than showing it. Now the
     * values are the lines: what the username is, that there is a password, and
     * what the code is right now, each one a button that copies it and each one
     * showing what it will copy.
     *
     * Which vault it came out of is on the name line, because a person has their
     * own and one from every organization they are in - and the same login lives
     * in more than one of them.
     */
    const row = (item: ItemSummary, offerFill: boolean): React.JSX.Element => (
        <li key={item.id}>
            <SiteLogo name={item.name} host={item.host} />
            <div className="item">
                <div className="head">
                    <span className="name">{item.name}</span>
                    {item.vault ? (
                        <span
                            className="vault"
                            title={t("popup.items.sharedFrom", { vault: item.vault })}
                        >
                            {item.vault}
                        </span>
                    ) : null}
                </div>
                <Field
                    copyLabel={t("popup.items.copyUsername")}
                    shown={item.username ?? item.host ?? t("popup.items.noUsername")}
                    done={copied === `${item.id}:username`}
                    onCopy={item.username === null ? null : () => void copy(item, "username")}
                />
                <PasswordField
                    id={item.id}
                    done={copied === `${item.id}:password`}
                    onCopy={() => void copy(item, "password")}
                    onNote={setNote}
                />
                {item.totp ? (
                    <TotpCell
                        id={item.id}
                        done={copied === `${item.id}:totp`}
                        onCopy={() => void copy(item, "totp")}
                    />
                ) : null}
            </div>
            {/* What is left is the two things that are not "copy that": putting it
                into the page in front of somebody, and replacing the password. */}
            <div className="acts">
                {offerFill ? (
                    <button
                        className="ghost"
                        title={t("popup.items.fillHint")}
                        onClick={() => void fill(item)}
                    >
                        {t("popup.items.fill")}
                    </button>
                ) : null}
                <button
                    className="ghost"
                    title={t("popup.items.replaceHint")}
                    aria-label={t("popup.items.replaceFor", { name: item.name })}
                    onClick={() => setChanging(item)}
                >
                    {t("popup.items.new")}
                </button>
            </div>
        </li>
    );

    return (
        <main>
            <header>
                <input
                    autoFocus
                    value={query}
                    placeholder={t("popup.items.search")}
                    onChange={(event) => setQuery(event.target.value)}
                />
            </header>

            {suggested.length > 0 && query === "" ? (
                <section>
                    <h2>{t("popup.items.forPage")}</h2>
                    <ul>{suggested.map((item) => row(item, true))}</ul>
                </section>
            ) : null}

            <section>
                <h2>{query === "" ? t("popup.items.everything") : t("popup.items.found")}</h2>
                {found.length === 0 ? (
                    <p className="muted pad">
                        {query === "" ? t("popup.items.none") : t("popup.items.noMatch")}
                    </p>
                ) : (
                    <ul>{found.map((item) => row(item, false))}</ul>
                )}
            </section>

            <Problem text={note} />

            {changing ? (
                <ChangePassword
                    item={changing}
                    onClose={() => setChanging(null)}
                    onChange={onChange}
                />
            ) : null}

            {pagesOn === null ? null : !pagesOn ? (
                inline.possible ? (
                    <div className="row">
                        <span className="muted small">{t("popup.sites.pagesOff")}</span>
                        <div className="acts">
                            <button className="ghost" onClick={onSettings}>
                                {t("popup.sites.openSettings")}
                            </button>
                        </div>
                    </div>
                ) : null
            ) : (
                <>
                    {inline.possible && inline.everywhere !== null ? (
                        <OnEverySite everywhere={inline.everywhere} turn={inline.turn} />
                    ) : null}
                    {inline.everywhere ? null : (
                        <OnThisSite url={pageUrl} host={here.host} server={status.server} />
                    )}
                </>
            )}

            {here.host ? (
                <div className="row">
                    <span className="muted small">
                        {here.blocked
                            ? t("popup.items.offFor", { host: here.host })
                            : t("popup.items.offeringFor", { host: here.host })}
                    </span>
                    <div className="acts">
                        <button
                            className="ghost"
                            onClick={() => {
                                void askBackground({
                                    kind: "setBlocked",
                                    blocked: !here.blocked
                                }).then((reply) => {
                                    if (reply.ok && "blocked" in reply) {
                                        setHere({ host: reply.host, blocked: reply.blocked });
                                    }
                                });
                            }}
                        >
                            {here.blocked ? t("popup.items.useAgain") : t("popup.items.never")}
                        </button>
                    </div>
                </div>
            ) : null}

            <SaveLogin
                url={pageUrl}
                host={here.host}
                offered={offered}
                onUsed={takeOffered}
                onChange={onChange}
            />

            <Generator onUse={setOffered} />

            <Timeout status={status} onChange={onChange} />

            <footer>
                <button
                    className="ghost"
                    onClick={() => void askBackground({ kind: "sync" }).then(onChange)}
                >
                    {t("popup.items.sync")}
                </button>
                <button
                    className="ghost"
                    onClick={() => void askBackground({ kind: "lock" }).then(onChange)}
                >
                    {t("popup.items.lock")}
                </button>
                <button
                    className="ghost"
                    onClick={() => void askBackground({ kind: "signOut" }).then(onChange)}
                >
                    {t("popup.items.signOut")}
                </button>
                <span className="muted small grow">
                    {status.syncedAt
                        ? t("popup.items.synced", {
                              time: new Date(status.syncedAt).toLocaleTimeString(t.locale)
                          })
                        : t("popup.items.notSynced")}
                </span>
            </footer>
        </main>
    );
}
