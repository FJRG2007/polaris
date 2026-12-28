"use client";

/**
 * The people invited to a guest network: where each invitation stands, the
 * devices they are on, and taking one back.
 */

import * as ui from "@polaris/ui";
import { InviteForm } from "./invite-form";
import * as actions from "./invite-actions";
import { Ban, UserPlus } from "lucide-react";
import { useCallback, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import type { InviteView } from "@/lib/router/portal/invites";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { InviteBlock } from "@/lib/router/portal/invite-network";
import type { LoadPage } from "@/components/paged-list/use-paged-list";
import type { VirtualRowProps } from "@/components/paged-list/virtual-table-body";
import {
    ACTIONS_CELL,
    ACTIONS_ROW,
    CELL,
    PagedTable,
    usePagedTable,
    type Narrowing
} from "@/components/paged-list/paged-table";

const TONE = {
    invited: "primary",
    pending: "neutral",
    connected: "success",
    ended: "neutral",
    revoked: "danger"
} as const;

const NO_FILTER = {};

export function InvitePanel({
    routerId,
    networkId,
    blocked
}: {
    routerId: string;
    networkId: string;
    /** Why nobody can be invited now, or null when they can. */
    blocked: InviteBlock | null;
}) {
    const t = useTranslations("router");
    const format = useDisplayFormat();
    const [confirm, confirmElement] = useConfirm();
    const load = useCallback<LoadPage<InviteView, Narrowing<typeof NO_FILTER>>>(
        (cursor, _params, limit) => actions.listInvitesAction({ r: routerId, n: networkId, cursor, limit }),
        [routerId, networkId]
    );
    const table = usePagedTable<InviteView, typeof NO_FILTER>({
        cacheKey: `router:portal:invites:${routerId}:${networkId}`,
        load,
        filter: NO_FILTER
    });
    const [inviting, setInviting] = useState(false);
    const [revoking, setRevoking] = useState<ReadonlySet<string>>(new Set());
    const [notice, setNotice] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    // Shown as revoked while the server does it; put back if it says no.
    const items = table.list.items.map((row) =>
        revoking.has(row.id) ? { ...row, status: "revoked" as const, devices: [] } : row
    );

    async function revoke(row: InviteView) {
        const agreed = await confirm({
            title: t("portal.invite.revokeTitle", { name: row.name || t("portal.invite.gone") }),
            description: t("portal.invite.revokeBody"),
            confirmLabel: t("portal.revoke"),
            danger: true
        });
        if (!agreed) return;
        setError(null);
        setRevoking((current) => new Set(current).add(row.id));
        const answer = await actions
            .revokeInviteAction({ id: row.id })
            .catch(() => ({ error: t("errors.generic") }));
        if (answer.error !== undefined) setError(answer.error);
        else await table.list.refresh();
        setRevoking((current) => new Set([...current].filter((id) => id !== row.id)));
    }

    const columns = [
        { label: t("portal.invite.columns.person") },
        { label: t("portal.columns.status") },
        { label: t("portal.invite.columns.access") },
        { label: t("portal.devices") },
        {
            label: t("portal.columns.actions"),
            header: <span className="sr-only">{t("portal.columns.actions")}</span>
        }
    ];

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="min-w-0 flex-1 text-sm font-medium">{t("portal.invite.title")}</h3>
                <ui.Button
                    type="button"
                    size="sm"
                    disabled={blocked !== null || inviting}
                    onClick={() => {
                        setNotice(null);
                        setError(null);
                        setInviting(true);
                    }}
                >
                    <UserPlus aria-hidden />
                    {t("portal.invite.open")}
                </ui.Button>
            </div>
            {blocked !== null ? (
                <p className="text-xs text-muted-foreground">{t(`portal.invite.blocked.${blocked}`)}</p>
            ) : null}
            {notice ? (
                <p role="status" className="text-xs text-muted-foreground">
                    {notice}
                </p>
            ) : null}
            {error ? (
                <p role="alert" className="text-xs text-danger">
                    {error}
                </p>
            ) : null}
            {inviting ? (
                <InviteForm
                    routerId={routerId}
                    networkId={networkId}
                    onCancel={() => setInviting(false)}
                    onInvited={(said, problem) => {
                        setInviting(false);
                        setNotice(said);
                        setError(problem);
                        void table.list.refresh();
                    }}
                />
            ) : null}
            <div
                data-shell-scroll=""
                className="max-h-[55dvh] min-w-0 overflow-auto overscroll-contain [&>div]:w-max [&>div]:min-w-full [&>div]:overflow-visible"
            >
                <PagedTable<InviteView>
                    state={{ ...table, list: { ...table.list, items } }}
                    columns={columns}
                    estimate={52}
                    getKey={(row) => row.id}
                    empty={
                        <p className="rounded-lg border border-border px-3 py-6 text-center text-sm text-muted-foreground">
                            {t("portal.invite.none")}
                        </p>
                    }
                    noMatch={t("portal.invite.none")}
                    renderRow={(row, line: VirtualRowProps) => (
                        <tr key={row.id} {...line} className="border-t border-border align-middle hover:bg-card-hover">
                            <td className={CELL}>
                                <span className="block max-w-48 truncate" title={row.name}>
                                    {row.name || t("portal.invite.gone")}
                                </span>
                                {row.username ? (
                                    <span className="block max-w-48 truncate text-xs text-muted-foreground" title={row.username}>
                                        @{row.username}
                                    </span>
                                ) : null}
                            </td>
                            <td className={`${CELL} whitespace-nowrap`}>
                                <ui.Badge variant={TONE[row.status]}>{t(`portal.invite.status.${row.status}`)}</ui.Badge>
                            </td>
                            <td className={`${CELL} whitespace-nowrap text-xs text-muted-foreground`}>
                                {format.dateTime(row.startsAt)}
                                <span className="block">
                                    {row.endsAt === null ? t("portal.noEnd") : format.dateTime(row.endsAt)}
                                </span>
                            </td>
                            <td className={`${CELL} whitespace-nowrap text-xs`}>
                                {row.devices.length === 0
                                    ? "-"
                                    : row.devices.map((device) => (
                                          <span key={device.mac} className="flex items-center gap-1">
                                              <span className="font-mono">{device.mac}</span>
                                              {device.online ? (
                                                  <ui.Badge variant="success">{t("portal.invite.online")}</ui.Badge>
                                              ) : null}
                                          </span>
                                      ))}
                            </td>
                            <td className={ACTIONS_CELL}>
                                <div className={ACTIONS_ROW}>
                                    {row.status !== "revoked" && row.status !== "ended" ? (
                                        <ui.Button
                                            type="button"
                                            size="icon-sm"
                                            variant="ghost"
                                            aria-label={t("portal.revoke")}
                                            title={t("portal.revoke")}
                                            onClick={() => void revoke(row)}
                                        >
                                            <Ban aria-hidden />
                                        </ui.Button>
                                    ) : null}
                                </div>
                            </td>
                        </tr>
                    )}
                />
            </div>
            {confirmElement}
        </section>
    );
}
