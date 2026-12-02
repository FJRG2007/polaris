"use client";

/**
 * Polaris Terminal on the downloads screen: the installer for each system, and
 * the address it signs in with.
 *
 * The terminal is signed in from its own Settings > Account, by typing the
 * address of a Polaris and approving the request in the browser (or in the
 * desktop app when that is open) - `clients/terminal/app/src/polaris_sign_in.rs`.
 * So this card hands over that address, ready to copy: the one this Polaris is
 * configured to be reached at, or the one this page is open on when none is.
 */

import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { SquareTerminal } from "lucide-react";
import { CopyButton, Skeleton } from "../../index";
import { useTranslations } from "../../i18n";
import { DownloadCard } from "../download-card";
import { TerminalAppPreview } from "./download-previews";

export function TerminalCard({
    serverUrl,
    files
}: {
    /** This Polaris's configured address, or null to use the one the page is on. */
    serverUrl: string | null;
    /** The installers, once the release has been looked up (`TerminalFilesOffer`). */
    files: ReactNode;
}) {
    const t = useTranslations("account");
    // Read in an effect, as the CLI card does: there is no address bar on the
    // server, and seeding from one would hydrate markup the HTML does not hold.
    const [origin, setOrigin] = useState(serverUrl?.replace(/\/+$/, "") ?? "");

    useEffect(() => {
        if (!serverUrl) setOrigin(window.location.origin);
    }, [serverUrl]);

    return (
        <DownloadCard
            id="terminal"
            tint="amber"
            className="lg:col-span-2"
            icon={<SquareTerminal className="size-4 shrink-0" />}
            title={t("downloads.terminal.title")}
            description={t("downloads.terminal.description")}
            side={<TerminalAppPreview />}
        >
            <div className="flex min-w-0 flex-col gap-2">
                <p className="text-xs font-medium text-muted-foreground">
                    {t("downloads.terminal.app")}
                </p>
                {files}
                <p className="text-xs text-muted-foreground">{t("downloads.terminal.unsigned")}</p>
                <p className="text-xs text-muted-foreground">{t("downloads.terminal.updateOnce")}</p>
            </div>

            <div className="flex min-w-0 flex-col gap-2">
                <p className="text-xs font-medium text-muted-foreground">
                    {t("downloads.terminal.signIn")}
                </p>
                {origin ? (
                    <div className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2">
                        <code className="min-w-0 flex-1 truncate text-xs text-foreground" title={origin}>
                            {origin}
                        </code>
                        <CopyButton value={origin} />
                    </div>
                ) : (
                    <Skeleton className="h-9 w-full" />
                )}
                <p className="text-xs text-muted-foreground">{t("downloads.terminal.signInHint")}</p>
            </div>
        </DownloadCard>
    );
}
