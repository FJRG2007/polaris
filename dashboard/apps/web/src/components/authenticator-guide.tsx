"use client";

/**
 * The "no authenticator app yet" help beside the QR code: recommended apps for the
 * device that is reading, an action that hands the setup link to an app already
 * installed, and Polaris Vault as a place to keep the secret.
 *
 * The words come in as `labels` because the two places that enroll an
 * authenticator load different message namespaces. Store links go through
 * `openLink` inside the Polaris apps; the otpauth:// link stays a plain anchor,
 * which `openLink` would refuse.
 */

import { Button, cn } from "@polaris/ui";
import { openLink } from "@/lib/open-link";
import { useEffect, useState } from "react";
import { Check, Copy, Lock, Smartphone } from "lucide-react";
import { writeClipboardText } from "@polaris/ui/clipboard";
import { vaultOption } from "@/lib/authenticator/vault-gate";
import type { HandheldFacts } from "@/app/(app)/chat/handheld";
import { detectDevice, type DeviceInfo } from "@/lib/authenticator/device";
import { appsFor, type AuthenticatorAppId } from "@/lib/authenticator/catalog";

export interface AuthenticatorGuideLabels {
    title: string;
    /** Shown on a computer: the apps live on the phone, the code is the way in. */
    desktopHint: string;
    get: string;
    openApp: string;
    openAppNote: string;
    aegisNote: string;
    twofasDesktopNote: string;
    protonDesktopNote: string;
    vaultName: string;
    vaultCopy: string;
    vaultCopied: string;
    vaultHint: string;
    vaultBlocked: string;
}

const linkClass = "text-primary underline-offset-2 hover:underline";

/** What the browser reports about the device; null until it has mounted. */
function readFacts(): HandheldFacts {
    const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
    return {
        userAgent: nav.userAgent,
        mobile: nav.userAgentData?.mobile,
        touchPoints: nav.maxTouchPoints
    };
}

export function AuthenticatorGuide({
    labels,
    totpUri,
    vaultHere
}: {
    labels: AuthenticatorGuideLabels;
    totpUri: string;
    /** This account already has a vault on this instance; see `vaultOption`. */
    vaultHere: boolean;
}) {
    const [device, setDevice] = useState<DeviceInfo | null>(null);
    const [copied, setCopied] = useState(false);
    useEffect(() => setDevice(detectDevice(readFacts())), []);
    if (!device) return null;

    const inApp = device.inDesktopApp || device.inPhoneApp;
    const apps = appsFor(device.platform);
    const vault = vaultOption(vaultHere);
    const notes: Partial<Record<AuthenticatorAppId, string>> = {
        aegis: labels.aegisNote,
        twofas: device.platform === "desktop" ? labels.twofasDesktopNote : undefined,
        proton: device.platform === "desktop" ? labels.protonDesktopNote : undefined
    };

    function follow(event: React.MouseEvent<HTMLAnchorElement>, href: string) {
        if (inApp && openLink(href)) event.preventDefault();
    }

    async function copyLink() {
        await writeClipboardText(totpUri);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    }

    return (
        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
            <span className="text-sm font-medium">{labels.title}</span>
            {device.platform === "desktop" && (
                <span className="text-xs text-muted-foreground">{labels.desktopHint}</span>
            )}
            <ul className="flex flex-col gap-1.5">
                {apps.map(({ app, href }) => (
                    <li key={app.id} className="flex items-center gap-2">
                        <img src={app.logo} alt="" className="size-5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate text-sm" title={app.name}>
                            {app.name}
                            {notes[app.id] && (
                                <span className="ml-1.5 text-xs text-muted-foreground">
                                    {notes[app.id]}
                                </span>
                            )}
                        </span>
                        <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(event) => follow(event, href)}
                            className={cn("shrink-0 text-xs", linkClass)}
                        >
                            {labels.get}
                        </a>
                    </li>
                ))}
            </ul>
            {device.handheld && (
                <div className="flex flex-col">
                    <a href={totpUri} className={cn("flex items-center gap-1.5 text-sm", linkClass)}>
                        <Smartphone className="size-4 shrink-0" />
                        {labels.openApp}
                    </a>
                    <span className="text-xs text-muted-foreground">{labels.openAppNote}</span>
                </div>
            )}
            <div className="flex items-center gap-2 border-t border-border pt-2">
                <Lock
                    className={cn("size-4 shrink-0", vault === "blocked" && "text-muted-foreground")}
                />

                <div className="flex min-w-0 flex-1 flex-col">
                    <span className={cn("text-sm", vault === "blocked" && "text-muted-foreground")}>
                        {labels.vaultName}
                    </span>
                    <span className="text-xs text-muted-foreground">
                        {vault === "blocked" ? labels.vaultBlocked : labels.vaultHint}
                    </span>
                </div>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={vault === "blocked"}
                    onClick={() => void copyLink()}
                >
                    {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                    {copied ? labels.vaultCopied : labels.vaultCopy}
                </Button>
            </div>
        </div>
    );
}
