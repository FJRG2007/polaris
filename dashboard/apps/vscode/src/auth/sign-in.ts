/**
 * Signing in through the browser: the device-authorization exchange the CLI
 * uses (`/api/vscode/authorize`, then `claim`), approved on a page the person
 * is already signed in to.
 */

import { z } from "zod";
import * as vscode from "vscode";
import { PolarisError } from "../api/errors";
import { PolarisClient } from "../api/client";

const path = z.string().regex(/^\/(?!\/)/);
const opened = z.object({
    userCode: z.string().min(4),
    deviceCode: z.string().min(16),
    expiresAt: z.string(),
    pollMs: z.number().int().positive(),
    approvePath: path
});
const claimed = z.discriminatedUnion("status", [
    z.object({ status: z.literal("pending") }),
    z.object({ status: z.literal("denied") }),
    z.object({ status: z.literal("expired") }),
    z.object({
        status: z.literal("approved"),
        token: z.string().min(1),
        account: z.object({ name: z.string(), email: z.string() })
    })
]);

export interface SignInSteps {
    /** Show the code and open the approval page. */
    readonly open: (url: string, userCode: string) => void;
    readonly wait: (ms: number) => Promise<void>;
    readonly now?: () => number;
}

export interface SignedIn {
    readonly token: string;
    readonly name: string;
    readonly email: string;
}

export async function signIn(
    origin: string,
    device: { name: string; version: string },
    steps: SignInSteps,
    signal: AbortSignal
): Promise<SignedIn> {
    const anonymous = new PolarisClient(origin, "");
    const ask = await anonymous.json(opened, "POST", "/api/vscode/authorize", {
        body: { deviceName: device.name.slice(0, 80) || "VS Code", clientVersion: device.version },
        signal
    });
    steps.open(`${origin}${ask.approvePath}`, ask.userCode);
    const now = steps.now ?? Date.now;
    const until = Date.parse(ask.expiresAt);
    while (now() < until && !signal.aborted) {
        await steps.wait(Math.max(ask.pollMs, 1000));
        if (signal.aborted) break;
        let claim: z.infer<typeof claimed>;
        try {
            claim = await anonymous.json(claimed, "POST", "/api/vscode/authorize/claim", {
                body: { deviceCode: ask.deviceCode },
                signal
            });
        } catch (caught) {
            // A dropped connection while the person is approving is not the end of it.
            if (caught instanceof PolarisError && (caught.kind === "offline" || caught.kind === "server")) continue;
            throw caught;
        }
        if (claim.status === "approved") return { token: claim.token, name: claim.account.name, email: claim.account.email };
        if (claim.status === "denied") throw new PolarisError("refused", vscode.l10n.t("The sign-in was turned away in the browser."));
        if (claim.status === "expired") break;
    }
    throw new PolarisError("refused", vscode.l10n.t("The sign-in was not approved in time. Sign in again for a new code."));
}
