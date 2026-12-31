"use client";

/**
 * Email that applications send through this server: which Deploy projects may, how it
 * is arriving, and every message with what became of it.
 */

import Link from "next/link";
import { useState } from "react";
import * as actions from "../actions";
import * as ui from "@polaris/ui";
import { AppMailLog } from "./app-mail-log";
import { ReceivedLog } from "./app-mail-received";
import { SuppressedList } from "./app-mail-suppressed";
import { AllowProjectDialog, HowToSendDialog } from "./app-mail-dialogs";
import { PanelError, usePanelData } from "../ui-bits";
import { AppWindow, Code, Pencil, Plus, Trash2 } from "lucide-react";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RelativeTime } from "@/components/relative-time";
import type { SenderView } from "@/lib/mail-server/app-mail/senders";
import type { SendingTotals } from "@/lib/mail-server/app-mail/records";

type Range = "7" | "30" | "90";
type View = "messages" | "received" | "suppressed";

export function AppsTab({ serverId }: { serverId: string }) {
    const t = useTranslations("mailServer");
    const [range, setRange] = useState<Range>("30");
    const [view, setView] = useState<View>("messages");
    const panel = usePanelData(`apps:${serverId}:${range}`, () =>
        actions.appMailAction({ serverId, days: Number(range) })
    );
    const [editing, setEditing] = useState<SenderView | "new" | null>(null);
    const [showing, setShowing] = useState(false);
    const [removing, setRemoving] = useState<SenderView | null>(null);
    const [removeError, setRemoveError] = useState<string | null>(null);
    const senders = panel.data?.senders ?? [];
    const removal = ui.useOptimisticRemove(senders, (sender) => sender.id);

    function remove(): void {
        if (!removing) return;
        const senderId = removing.id;
        setRemoving(null);
        setRemoveError(null);
        void removal.remove(senderId, () => actions.removeSenderAction({ serverId, senderId }), {
            onRefused: setRemoveError,
            onRemoved: () => void panel.reload()
        });
    }

    if (panel.error && !panel.data)
        return <PanelError message={panel.error} onRetry={() => void panel.reload()} />;

    return (
        <div className="flex flex-col gap-6">
            <section className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 flex-1 basis-64 text-xs text-muted-foreground">
                        {t("apps.intro")}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                        <ui.Button size="sm" variant="outline" onClick={() => setShowing(true)} disabled={!panel.data}>
                            <Code />
                            {t("apps.howTo")}
                        </ui.Button>
                        <ui.Button size="sm" onClick={() => setEditing("new")} disabled={!panel.data}>
                            <Plus />
                            {t("apps.allow")}
                        </ui.Button>
                    </div>
                </div>
                {removeError ? <p className="text-xs text-danger">{removeError}</p> : null}
                {!panel.data ? (
                    <ui.Skeleton className="h-14 w-full" />
                ) : removal.items.length === 0 ? (
                    <ui.EmptyState
                        icon={<AppWindow />}
                        title={t("apps.none")}
                        description={t("apps.noneBody")}
                    />
                ) : (
                    <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                        {removal.items.map((sender) => (
                            <li key={sender.id} className="flex items-center gap-3 px-3 py-2">
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <Link
                                        href={`/apps/deploy/${sender.projectId}`}
                                        className="w-fit max-w-full truncate text-[0.8125rem] font-medium text-foreground hover:underline"
                                        title={sender.project}
                                    >
                                        {sender.project}
                                    </Link>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {t("apps.sendsAs", { domain: sender.domain })}
                                        {" \u00b7 "}
                                        {sender.lastSentAt ? (
                                            <>
                                                {t("apps.lastSent")}{" "}
                                                <RelativeTime iso={sender.lastSentAt} />
                                            </>
                                        ) : (
                                            t("apps.neverSent")
                                        )}
                                    </span>
                                    {sender.receives.length > 0 ? (
                                        <span
                                            className="truncate text-xs text-muted-foreground"
                                            title={sender.receives.join(", ")}
                                        >
                                            {t("apps.receivesAt", { addresses: sender.receives.join(", ") })}
                                        </span>
                                    ) : null}
                                    {sender.webhook?.switchedOff ? (
                                        <span className="text-xs text-danger">{t("apps.webhookOff")}</span>
                                    ) : sender.webhook?.lastFailed ? (
                                        <span className="text-xs text-warning">{t("apps.webhookFailing")}</span>
                                    ) : null}
                                </div>
                                <ui.Button
                                    size="icon"
                                    variant="ghost"
                                    aria-label={t("apps.editNamed", { name: sender.project })}
                                    title={t("apps.editNamed", { name: sender.project })}
                                    onClick={() => setEditing(sender)}
                                >
                                    <Pencil />
                                </ui.Button>
                                <ui.Button
                                    size="icon"
                                    variant="ghost"
                                    aria-label={t("apps.removeNamed", { name: sender.project })}
                                    title={t("apps.removeNamed", { name: sender.project })}
                                    onClick={() => setRemoving(sender)}
                                >
                                    <Trash2 />
                                </ui.Button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <ui.SegmentedControl
                        aria-label={t("apps.view")}
                        size="sm"
                        value={view}
                        onValueChange={setView}
                        options={[
                            { value: "messages", label: t("apps.messages") },
                            { value: "received", label: t("apps.received") },
                            { value: "suppressed", label: t("apps.suppressed") }
                        ]}
                    />
                    {view === "messages" ? (
                        <ui.SegmentedControl
                            aria-label={t("reports.range")}
                            size="sm"
                            value={range}
                            onValueChange={setRange}
                            options={(["7", "30", "90"] as const).map((days) => ({
                                value: days,
                                label: t("reports.days", { count: Number(days) })
                            }))}
                        />
                    ) : null}
                </div>
                {view === "messages" ? (
                    <>
                        <Totals
                            totals={panel.data?.totals ?? null}
                            tracked={senders.some((sender) => sender.trackOpens || sender.trackClicks)}
                        />
                        <AppMailLog serverId={serverId} />
                    </>
                ) : view === "received" ? (
                    <ReceivedLog serverId={serverId} />
                ) : (
                    <SuppressedList serverId={serverId} />
                )}
            </section>

            <AllowProjectDialog
                serverId={serverId}
                domains={panel.data?.domains ?? []}
                editing={editing}
                onClose={() => setEditing(null)}
                onSaved={() => void panel.reload()}
            />
            <HowToSendDialog
                open={showing}
                onOpenChange={setShowing}
                url={panel.data?.url ?? ""}
                domain={senders[0]?.domain ?? panel.data?.domains[0] ?? ""}
            />
            <ui.ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => (open ? undefined : setRemoving(null))}
                name={removing?.project ?? ""}
                kind={t("apps.kind")}
                requireTyping={false}
                description={t("apps.removeBody")}
                onConfirm={remove}
            />
        </div>
    );
}

function Totals({ totals, tracked }: { totals: SendingTotals | null; tracked: boolean }) {
    const t = useTranslations("mailServer");
    const format = useDisplayFormat();
    const share = (part: number, of: number) =>
        of > 0 ? format.number(part / of, { style: "percent", maximumFractionDigits: 1 }) : "-";
    const shown = totals && {
        sent: format.number(totals.sent),
        delivered: share(totals.delivered, totals.sent),
        bounced: share(totals.bounced, totals.sent),
        complained: share(totals.complained, totals.sent),
        opened: share(totals.opened, totals.messages),
        clicked: share(totals.clicked, totals.messages)
    };
    const keys = [
        "sent",
        "delivered",
        "bounced",
        "complained",
        ...(tracked || totals?.opened || totals?.clicked ? (["opened", "clicked"] as const) : [])
    ] as const;
    return (
        <dl
            className={ui.cn(
                "grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border",
                keys.length > 4 ? "sm:grid-cols-3 lg:grid-cols-6" : "sm:grid-cols-4"
            )}
        >
            {keys.map((key) => (
                <div key={key} className="flex min-w-0 flex-col gap-0.5 bg-background px-3 py-2.5">
                    <dt className="truncate text-xs text-muted-foreground">{t(`apps.totals.${key}`)}</dt>
                    <dd className="text-lg font-medium tabular-nums text-foreground">
                        {shown ? shown[key] : <ui.Skeleton className="h-6 w-14" />}
                    </dd>
                </div>
            ))}
        </dl>
    );
}
