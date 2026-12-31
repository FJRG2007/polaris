"use client";

/**
 * Shared ports: every port of a computer or a server the owner put on a public
 * address, with who shares it, from where, where it answers and the traffic it
 * carried. Stopping one takes it off the list at once and puts it back if the
 * stop is refused.
 */

import * as polls from "./tunnels-polls";
import { formatBytes } from "@polaris/core";
import { useRouter } from "next/navigation";
import { stopShareAction } from "./actions";
import { useEffect, useState } from "react";
import { ShareDialog } from "./share-dialog";
import { useUnmountSignal } from "@/lib/poll-fetch";
import { RelativeTime } from "@/components/relative-time";
import { SendLinkButton } from "@/components/send-link-button";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ShareView } from "@/lib/deploy/wireguard/share-service";
import { Laptop, Server, Share2, Square, Terminal } from "lucide-react";
import type { TunnelStatus } from "@/lib/deploy/wireguard/tunnel-service";
import { Badge, Button, Card, CopyButton, EmptyState, useToast } from "@polaris/ui";

const POLL_MS = 15_000;

export interface ShareOrg {
    readonly id: string;
    readonly name: string;
}

export function SharesView({ shares, orgs }: { shares: ShareView[]; orgs: ShareOrg[] }) {
    const t = useTranslations("tunnels");
    const router = useRouter();
    const toast = useToast();
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    const [statuses, setStatuses] = useState<Record<string, TunnelStatus>>({});
    const shown = shares.filter((share) => !hidden.has(share.id));
    const ids = shown.map((share) => share.id).join(",");
    const signal = useUnmountSignal();

    useEffect(() => {
        if (!ids) return;
        let alive = true;
        const read = async () => {
            const reply = await polls
                .shareStatuses(ids.split(","), signal())
                .catch(() => ({ statuses: undefined }));
            if (alive && reply.statuses) setStatuses(reply.statuses);
        };
        void read();
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") void read();
        }, POLL_MS);
        return () => {
            alive = false;
            clearInterval(timer);
        };
    }, [ids, signal]);

    function hide(id: string, gone: boolean): void {
        setHidden((current) => {
            const next = new Set(current);
            if (gone) next.add(id);
            else next.delete(id);
            return next;
        });
    }

    async function stop(share: ShareView): Promise<void> {
        hide(share.id, true);
        const reply = await stopShareAction({ id: share.id });
        if (reply.error) {
            hide(share.id, false);
            toast.show({ title: reply.error });
            return;
        }
        router.refresh();
    }

    return (
        <section className="flex min-w-0 flex-col gap-3" aria-labelledby="shares-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-col">
                    <h2 id="shares-heading" className="text-base font-medium">
                        {t("shares.title")}
                    </h2>
                    <p className="text-sm text-muted-foreground">{t("shares.description")}</p>
                </div>
                <ShareDialog orgs={orgs} />
            </div>
            {shown.length === 0 ? (
                <EmptyState
                    icon={<Share2 className="size-5 shrink-0" />}
                    title={t("shares.emptyTitle")}
                    description={t("shares.emptyDescription", { command: "polaris share 3000" })}
                />
            ) : (
                shown.map((share) => (
                    <ShareCard
                        key={share.id}
                        share={share}
                        status={statuses[share.id] ?? null}
                        onStop={() => void stop(share)}
                    />
                ))
            )}
        </section>
    );
}

function OriginIcon({ origin }: { origin: ShareView["origin"] }) {
    if (origin === "server") return <Server className="size-4 shrink-0" aria-hidden />;
    if (origin === "desktop") return <Laptop className="size-4 shrink-0" aria-hidden />;
    return <Terminal className="size-4 shrink-0" aria-hidden />;
}

export function ShareCard({
    share,
    status,
    onStop
}: {
    share: ShareView;
    status: TunnelStatus | null;
    onStop: () => void;
}) {
    const t = useTranslations("tunnels");
    const health = status?.health ?? "unknown";
    const variant =
        health === "up" ? "success" : health === "down" ? "danger" : health === "waiting" ? "warning" : "neutral";
    return (
        <Card className="flex min-w-0 flex-col gap-2 p-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 truncate font-medium" title={share.name}>
                    {share.name}
                </span>
                <Badge>{t(`shares.protocol.${share.protocol}`)}</Badge>
                <Badge>{t(`shares.access.${share.access}`)}</Badge>
                <Badge variant={variant}>{t(`health.${health === "paused" ? "unknown" : health}`)}</Badge>
                <Button size="sm" variant="ghost" className="ms-auto" onClick={onStop}>
                    <Square />
                    {t("shares.stop")}
                </Button>
            </div>
            {share.address ? (
                <div className="flex min-w-0 items-center gap-2 text-sm">
                    {share.protocol === "http" ? (
                        <a
                            href={share.address}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="min-w-0 truncate text-primary hover:underline"
                            title={share.address}
                        >
                            {share.address}
                        </a>
                    ) : (
                        <code className="min-w-0 truncate" title={share.address}>
                            {share.address}
                        </code>
                    )}
                    <CopyButton value={share.address} />
                    <SendLinkButton text={share.address} />
                </div>
            ) : (
                <p className="text-sm text-muted-foreground">{t("shares.addressUnknown")}</p>
            )}
            <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
                <OriginIcon origin={share.origin} />
                <span className="min-w-0 truncate">
                    {t(`shares.from.${share.ofMachine ? "machine" : share.origin}`, {
                        label: share.originLabel,
                        port: String(share.localPort),
                        server: share.publicServer.name
                    })}
                </span>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                <div className="min-w-0">
                    <dt className="text-muted-foreground">{t("list.received")}</dt>
                    <dd>{status ? formatBytes(status.rxBytes) : "-"}</dd>
                </div>
                <div className="min-w-0">
                    <dt className="text-muted-foreground">{t("list.sent")}</dt>
                    <dd>{status ? formatBytes(status.txBytes) : "-"}</dd>
                </div>
                <div className="min-w-0">
                    <dt className="text-muted-foreground">{t("shares.started")}</dt>
                    <dd>
                        <RelativeTime iso={share.createdAt} />
                    </dd>
                </div>
                <div className="min-w-0">
                    <dt className="text-muted-foreground">{t("shares.ends")}</dt>
                    <dd>
                        {share.expiresAt ? (
                            <RelativeTime iso={share.expiresAt} />
                        ) : share.temporary ? (
                            t("shares.withProcess")
                        ) : (
                            t("shares.kept")
                        )}
                    </dd>
                </div>
            </dl>
            {share.protocol !== "http" && status?.health !== "up" ? (
                <p className="text-xs text-muted-foreground">
                    {t("shares.firewall", {
                        protocol: share.protocol.toUpperCase(),
                        port: share.address?.split(":").pop() ?? "",
                        server: share.publicServer.name
                    })}
                </p>
            ) : null}
        </Card>
    );
}
