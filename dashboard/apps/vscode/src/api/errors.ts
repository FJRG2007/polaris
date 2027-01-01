/** Every failure a request can end in, each saying what to do about it. */

import * as vscode from "vscode";

export type ErrorKind = "offline" | "signedOut" | "notAllowed" | "limit" | "missingRoute" | "refused" | "server";

export class PolarisError extends Error {
    constructor(
        readonly kind: ErrorKind,
        message: string,
        readonly status = 0
    ) {
        super(message);
        this.name = "PolarisError";
    }
}

/** What the server said, in either of the two shapes its APIs answer with. */
export function serverSentence(body: string): string {
    try {
        const parsed = JSON.parse(body) as { error?: unknown };
        if (typeof parsed.error === "string") return parsed.error;
        const message = (parsed.error as { message?: unknown } | undefined)?.message;
        if (typeof message === "string") return message;
    } catch {
        // A proxy's page, or nothing at all.
    }
    return "";
}

export function offlineError(origin: string): PolarisError {
    return new PolarisError("offline", vscode.l10n.t("Cannot reach {0}. Check your connection and that Polaris is running, then try again.", origin));
}

/** When a spent limit resets, from `Retry-After` in seconds, as a clock time. */
function resetSentence(headers: Headers): string {
    const seconds = Number(headers.get("retry-after"));
    if (!Number.isFinite(seconds) || seconds <= 0) return vscode.l10n.t("Try again later.");
    const at = new Date(Date.now() + seconds * 1000);
    const when = seconds < 24 * 3600 ? at.toLocaleTimeString(vscode.env.language) : at.toLocaleString(vscode.env.language);
    return vscode.l10n.t("It resets at {0}.", when);
}

export function responseError(status: number, body: string, headers: Headers): PolarisError {
    const said = serverSentence(body).slice(0, 500);
    if (status === 401)
        return new PolarisError("signedOut", vscode.l10n.t("Your sign-in is no longer valid. Sign in again."), status);
    if (status === 403)
        return new PolarisError("notAllowed", vscode.l10n.t("Your account is not allowed to do this. Ask whoever runs your Polaris. {0}", said).trim(), status);
    if (status === 429 || status === 402)
        return new PolarisError("limit", `${said || vscode.l10n.t("Limit reached.")} ${resetSentence(headers)}`, status);
    // A route this Polaris does not have answers a page, not a sentence.
    if (status === 404 && !said)
        return new PolarisError("missingRoute", vscode.l10n.t("This Polaris is too old for this. Update it from Settings, then try again."), status);
    if (status >= 500)
        return new PolarisError("server", said || vscode.l10n.t("Polaris answered with an error ({0}). Try again.", status), status);
    return new PolarisError("refused", said || vscode.l10n.t("Polaris refused the request ({0}).", status), status);
}

export function describeError(caught: unknown): string {
    if (caught instanceof PolarisError) return caught.message;
    return vscode.l10n.t("Something went wrong. Try again.");
}
