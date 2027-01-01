/**
 * The question the worker asks before Polar uses a site in this browser for
 * the first time: once, always, or not at all - and, for an action that sends,
 * buys, deletes or touches a secret, whether that one may run. A window of its
 * own because Polar asks while the popup is closed, and because the answer has to come
 * from a click - Firefox grants a site to the extension only inside one.
 *
 * Signing in with the vault asks here too, naming the item, and a locked vault
 * is unlocked here: the answer and the master password never go near the page.
 */

import "../popup/style.css";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { listenForTitles } from "@polaris/ui/title-tooltips";
import { askBackground } from "@/lib/messages";
import { WordsProvider, useWords } from "../popup/words";
import { ACCOUNT_LOCALE, currentLocale } from "@/lib/locale-store";

// Polaris's own tooltip for every title, never the browser's box (styled in popup/style.css).
listenForTitles(document, { className: "polaris-tooltip" });

type Grant = "once" | "always" | "never" | "deny";

/** Where Firefox grants a site: inside the click. Chromium already holds it. */
async function mayOpen(site: string): Promise<boolean> {
    if (!browser.permissions?.request) return true;
    const origins = [`https://${site}/*`, `http://${site}/*`];
    return browser.permissions.request({ origins }).catch(() => false);
}

async function reply(id: string, grant: Grant): Promise<void> {
    await askBackground({ kind: "polarBrowserGrant", id, grant }).catch(() => undefined);
    window.close();
}

function Unlock({ id, site }: { id: string; site: string }): React.JSX.Element {
    const t = useWords();
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const unlock = async () => {
        setBusy(true);
        setError(null);
        // Asked first, while this is still the click Firefox wants.
        const may = mayOpen(site);
        const opened = await askBackground({ kind: "unlock", password }).catch(() => null);
        if (opened?.ok) return reply(id, (await may) ? "once" : "deny");
        setError(opened ? opened.error : t("errors.serverSilent"));
        setBusy(false);
    };

    return (
        <form
            className="stack"
            style={{ padding: 16, gap: 12, display: "flex", flexDirection: "column" }}
            onSubmit={(event) => {
                event.preventDefault();
                if (password && !busy) void unlock();
            }}
        >
            <h1 className="strong" style={{ fontSize: 15, margin: 0, overflowWrap: "anywhere" }}>
                {t("polar.signInUnlock", { site })}
            </h1>
            <label className="small" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {t("polar.signInPassword")}
                <input
                    type="password"
                    autoFocus
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                />
            </label>
            {error ? (
                <p className="small" role="alert" style={{ margin: 0 }}>
                    {error}
                </p>
            ) : null}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button type="submit" disabled={busy || !password}>
                    {t("polar.signInUnlockAction")}
                </button>
                <button className="ghost" type="button" onClick={() => void reply(id, "deny")}>
                    {t("polar.browserDeny")}
                </button>
            </div>
        </form>
    );
}

function Ask({
    id,
    site,
    hint,
    action,
    signIn
}: {
    id: string;
    site: string;
    /** The element an action would use, when this asks about the action
     *  rather than the site: allowed once or not at all. */
    action: string | null;
    /** The answer the person already gave in Polar's chat card, which this
     *  window opens on. It still has to be clicked here. */
    hint: "once" | "always" | null;
    /** A sign-in: the item it would use, and the agent asking, if one is. */
    signIn: { item: string; by: string } | null;
}): React.JSX.Element {
    const t = useWords();
    const [busy, setBusy] = useState(false);

    const decide = async (grant: Grant) => {
        setBusy(true);
        if ((grant === "once" || grant === "always") && !(await mayOpen(site))) grant = "deny";
        await reply(id, grant);
    };

    if (action !== null) {
        return (
            <main className="stack" style={{ padding: 16, gap: 12 }}>
                <h1
                    className="strong"
                    style={{ fontSize: 15, margin: 0, overflowWrap: "anywhere" }}
                >
                    {t("polar.browserAskAction", { element: action, site })}
                </h1>
                <p className="muted small" style={{ margin: 0 }}>
                    {t("polar.browserAskActionBody")}
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <button className="primary" disabled={busy} onClick={() => void decide("once")}>
                        {t("polar.browserAllow")}
                    </button>
                    <button disabled={busy} autoFocus onClick={() => void decide("deny")}>
                        {t("polar.browserDeny")}
                    </button>
                </div>
            </main>
        );
    }

    return (
        <main className="stack" style={{ padding: 16, gap: 12 }}>
            <h1 className="strong" style={{ fontSize: 15, margin: 0, overflowWrap: "anywhere" }}>
                {signIn
                    ? t("polar.signInAsk", { site, item: signIn.item })
                    : t("polar.browserAsk", { site })}
            </h1>
            <p className="muted small" style={{ margin: 0, overflowWrap: "anywhere" }}>
                {signIn ? t("polar.signInBody") : t("polar.browserAskBody")}
                {signIn?.by ? ` ${t("polar.signInBy", { by: signIn.by })}` : ""}
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button
                    className={hint === "always" ? "ghost" : undefined}
                    disabled={busy}
                    autoFocus={hint !== "always" && !signIn}
                    onClick={() => void decide("once")}
                >
                    {t("polar.browserOnce")}
                </button>
                <button
                    className={hint === "always" ? undefined : "ghost"}
                    disabled={busy}
                    autoFocus={hint === "always"}
                    onClick={() => void decide("always")}
                >
                    {t("polar.browserAlways")}
                </button>
                <button
                    className="ghost"
                    disabled={busy}
                    autoFocus={Boolean(signIn)}
                    onClick={() => void decide("deny")}
                >
                    {t("polar.browserDeny")}
                </button>
                {signIn ? null : (
                    <button className="ghost" disabled={busy} onClick={() => void decide("never")}>
                        {t("polar.browserNever")}
                    </button>
                )}
            </div>
        </main>
    );
}

const root = document.getElementById("root");
const query = new URLSearchParams(location.search);
const id = query.get("id") ?? "";
const site = query.get("site") ?? "";
const asked = query.get("hint");
const hint = asked === "once" || asked === "always" ? asked : null;
const action = query.get("action");
const unlocking = query.get("unlock") === "1";
const signIn =
    query.get("signin") === "1"
        ? { item: query.get("item") ?? "", by: query.get("by") ?? "" }
        : null;
if (root && id && site) {
    void currentLocale().then((locale) =>
        createRoot(root).render(
            <WordsProvider initial={locale} follow={(onChange) => ACCOUNT_LOCALE.watch(onChange)}>
                {unlocking ? (
                    <Unlock id={id} site={site} />
                ) : (
                    <Ask id={id} site={site} hint={hint} action={action} signIn={signIn} />
                )}
            </WordsProvider>
        )
    );
}
