"use client";

import { z } from "zod";
import { Suspense, use, useEffect, useState } from "react";
import { Button, CodeInput, CopyButton, Skeleton } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    SUPPORT_CODE_DIGITS,
    SUPPORT_CODE_GROUP,
    formatSupportCode,
    parseSupportCode,
    type SupportCode
} from "@polaris/core/support-protocol";
import {
    codeFromHash,
    helpDeepLink,
    inviteFromSearch,
    type InviteInstaller,
    type InviteOs
} from "@/lib/remote-support/invite-page";

export interface InviteDownload {
    readonly key: InviteInstaller;
    readonly url: string;
}

const inviteSchema = z.object({
    invite: z.object({ helperName: z.string(), expiresAt: z.number() }).nullable()
});

/** `checking` while asking; `none` when the link carries no invite; `gone` once it is used or expired. */
type Invite =
    { state: "checking" | "none" | "gone" | "unreachable" } | { state: "live"; name: string };

function Downloads({
    downloads,
    releases
}: {
    downloads: Promise<InviteDownload[]>;
    releases: string;
}) {
    const t = useTranslations("publicPages");
    const files = use(downloads);
    return (
        <div className="flex flex-wrap items-center gap-2">
            {files.map((file) => (
                <Button key={file.key} asChild variant="outline">
                    <a href={file.url}>{t(`help.download.${file.key}`)}</a>
                </Button>
            ))}
            <a
                className="text-sm text-muted-foreground underline"
                href={releases}
                target="_blank"
                rel="noreferrer noopener"
            >
                {t("help.download.all")}
            </a>
        </div>
    );
}

export function InviteCard({
    downloads,
    os,
    releases,
    route
}: {
    downloads: Promise<InviteDownload[]>;
    os: InviteOs;
    releases: string;
    /** Where the invite is checked; null while no installed app answers it. */
    route: string | null;
}) {
    const t = useTranslations("publicPages");
    const [invite, setInvite] = useState<Invite>({ state: "checking" });
    const [linked, setLinked] = useState<SupportCode | null>(null);
    const [typed, setTyped] = useState("");
    const [origin, setOrigin] = useState("");
    const [token, setToken] = useState<string | null>(null);

    useEffect(() => {
        setOrigin(window.location.origin);
        setLinked(codeFromHash(window.location.hash));
        const token = inviteFromSearch(window.location.search);
        setToken(token);
        if (!token) return setInvite({ state: "none" });
        if (!route) return setInvite({ state: "unreachable" });
        const gone = new AbortController();
        void fetch(route, {
            method: "POST",
            headers: { "content-type": "application/json", "x-polaris-support": "2" },
            credentials: "omit",
            cache: "no-store",
            body: JSON.stringify({ op: "invite", invite: token }),
            signal: gone.signal
        })
            .then(async (response) => {
                const parsed = inviteSchema.safeParse(await response.json());
                if (!response.ok || !parsed.success) return setInvite({ state: "unreachable" });
                setInvite(
                    parsed.data.invite
                        ? { state: "live", name: parsed.data.invite.helperName }
                        : { state: "gone" }
                );
            })
            .catch(() => {
                if (!gone.signal.aborted) setInvite({ state: "unreachable" });
            });
        return () => gone.abort();
    }, [route]);

    const code = linked ?? parseSupportCode(typed);
    const shown = linked ? formatSupportCode(linked) : "";
    const host = origin ? new URL(origin).host : "";
    const link = origin && code ? helpDeepLink(origin, code, token) : null;

    if (invite.state === "gone")
        return (
            <section className="flex flex-col gap-3">
                <h1 className="text-2xl font-semibold">{t("help.gone.title")}</h1>
                <p className="text-muted-foreground">{t("help.gone.body")}</p>
            </section>
        );

    return (
        <section className="flex min-w-0 flex-col gap-6">
            <div className="flex flex-col gap-2">
                {invite.state === "checking" ? (
                    <Skeleton className="h-8 w-64 max-w-full" />
                ) : (
                    <h1 className="text-2xl font-semibold break-words">
                        {invite.state === "live"
                            ? t("help.from", { name: invite.name })
                            : t("help.title")}
                    </h1>
                )}
                <p className="text-muted-foreground">{t("help.lead", { host })}</p>
                <p className="text-sm font-medium">{t("help.warning")}</p>
            </div>
            {invite.state === "unreachable" ? (
                <p role="alert" className="text-sm text-danger">
                    {t("help.unreachable")}
                </p>
            ) : null}
            <ol className="flex list-decimal flex-col gap-5 ps-5">
                <li className="space-y-2">
                    <p>{t("help.step.install")}</p>
                    {os === "other" ? (
                        <p className="text-sm text-muted-foreground">
                            {t("help.step.computerOnly")}
                        </p>
                    ) : null}
                    <p className="text-sm text-muted-foreground">{t("help.step.offline")}</p>
                    <Suspense fallback={<Skeleton className="h-9 w-48 max-w-full" />}>
                        <Downloads downloads={downloads} releases={releases} />
                    </Suspense>
                </li>
                <li className="space-y-2">
                    <p>{t("help.step.open")}</p>
                    {linked ? (
                        <div className="flex flex-wrap items-center gap-2">
                            <p className="font-mono text-3xl tracking-wider">{shown}</p>
                            <CopyButton value={shown} label={t("help.copyCode")} />
                        </div>
                    ) : (
                        <label className="flex w-full max-w-md flex-col gap-1 text-sm">
                            {t("help.codeLabel")}
                            <CodeInput
                                value={typed}
                                onValueChange={setTyped}
                                length={SUPPORT_CODE_DIGITS}
                                group={SUPPORT_CODE_GROUP}
                                autoFocus={false}
                            />
                        </label>
                    )}
                    {origin.startsWith("http:") ? (
                        <p className="text-sm">{t("help.insecure", { host })}</p>
                    ) : link ? (
                        <Button asChild>
                            <a href={link}>{t("help.openApp")}</a>
                        </Button>
                    ) : (
                        <Button aria-disabled="true">{t("help.openApp")}</Button>
                    )}
                </li>
                <li>{t("help.step.allow")}</li>
            </ol>
        </section>
    );
}
