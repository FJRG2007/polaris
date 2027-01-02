"use client";

/**
 * The top of the Clients list: a box that picks everything, and, once anything is
 * picked, how many and what can be done to them all.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { usePolicies } from "./policy-dialog";
import { TimeoutDialog } from "./timeout-dialog";
import type { useBulkClients } from "./use-bulk-clients";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RowActionsMenu, type RowAction } from "@/components/row-menu";
import type { BulkAction } from "@/lib/router/equipment/clients/bulk-shapes";
import {
    Ban,
    Check,
    Clock,
    Download,
    Loader2,
    Pin,
    ShieldCheck,
    ShieldX,
    Trash2,
    Undo2,
    Unplug,
    Users,
    X
} from "lucide-react";

const NO_POLICY = "none";

type Bulk = ReturnType<typeof useBulkClients>;

export function BulkBar({
    bulk,
    routerId,
    matching,
    confirm
}: {
    bulk: Bulk;
    routerId: string;
    /** Everything the filters match, over all pages. */
    matching: number;
    confirm: (options: {
        title: string;
        description?: string;
        confirmLabel?: string;
        danger?: boolean;
    }) => Promise<boolean>;
}) {
    const t = useTranslations("router");
    const [timing, setTiming] = useState(false);
    const [assigning, setAssigning] = useState(false);
    const count = bulk.selected.size;

    if (!bulk.selecting)
        return (
            <label className="flex min-w-0 items-center gap-3 border-b border-border px-3 py-2 text-xs text-muted-foreground">
                <ui.Checkbox
                    checked={false}
                    onChange={() => void bulk.selectAll()}
                    aria-label={t("devices.bulk.selectAll", { count: matching })}
                />
                <span className="min-w-0 truncate">
                    {t("devices.bulk.selectAll", { count: matching })}
                </span>
            </label>
        );

    type Kind = "block" | "kick" | "refuse" | "forget" | "release";

    /** The yes a change that takes something away needs, naming what it is taken from. */
    async function sure(kind: Kind): Promise<boolean> {
        return confirm({
            title: t(`devices.bulk.confirm.${kind}.title`, { count }),
            description: `${t(`devices.bulk.confirm.${kind}.body`)}\n${bulk.named()}`,
            confirmLabel: t(`devices.bulk.confirm.${kind}.action`),
            danger: true
        });
    }

    async function ask(kind: Kind, action: BulkAction, patch: Parameters<Bulk["run"]>[1]) {
        if (await sure(kind)) await bulk.run(action, patch);
    }

    const icon = "size-3.5";
    const item = (
        key: string,
        label: string,
        Icon: typeof Ban,
        onSelect: () => void,
        danger = false
    ): RowAction => ({
        key,
        label,
        icon: <Icon className={icon} aria-hidden />,
        onSelect,
        danger,
        disabled: bulk.busy
    });
    const menu: RowAction[] = [
        item("unblock", t("devices.actions.unblock"), ShieldCheck, () => {
            void bulk.run({ type: "block", blocked: false }, { patch: { blocked: false } });
        }),
        item(
            "kick",
            t("devices.kick.action"),
            Unplug,
            () => void ask("kick", { type: "kick" }, { patch: {} }),
            true
        ),
        item("timeout", t("devices.timeout.action"), Clock, () => setTiming(true), true),
        item("timeoutEnd", t("devices.timeout.end"), Undo2, () => {
            void bulk.run({ type: "timeout", minutes: null }, { patch: { timeoutUntil: null } });
        }),
        item("policy", t("devices.access.policy"), Users, () => setAssigning(true)),
        item("approve", t("devices.bulk.approve"), Check, () => {
            void bulk.run({ type: "access", decision: "approve" }, { patch: {} });
        }),
        item(
            "refuse",
            t("devices.bulk.refuse"),
            ShieldX,
            () => void ask("refuse", { type: "access", decision: "deny" }, { patch: {} }),
            true
        ),
        item("fix", t("devices.actions.fixedMake"), Pin, () => {
            void bulk.run({ type: "fixed", fixed: true }, { patch: { fixed: true } });
        }),
        item(
            "release",
            t("devices.actions.fixedRelease"),
            Pin,
            () => void ask("release", { type: "fixed", fixed: false }, { patch: { fixed: false } })
        ),
        item(
            "forget",
            t("devices.bulk.forget"),
            Trash2,
            () => void ask("forget", { type: "forget" }, { patch: {}, gone: true }),
            true
        ),
        item("export", t("devices.bulk.export"), Download, () => void bulk.exportCsv())
    ];

    return (
        <div
            role="toolbar"
            aria-label={t("devices.bulk.selected", { count })}
            className="sticky top-0 z-10 flex min-w-0 flex-wrap items-center gap-2 rounded-t-lg border-b border-border bg-background px-3 py-1.5"
        >
            <ui.Button
                size="icon"
                variant="ghost"
                aria-label={t("devices.bulk.clear")}
                title={t("devices.bulk.clear")}
                onClick={bulk.clear}
            >
                <X className="size-4 shrink-0" aria-hidden />
            </ui.Button>
            <span className="min-w-0 truncate text-xs tabular-nums" role="status">
                {t("devices.bulk.selected", { count })}
            </span>
            {count < matching ? (
                <ui.Button size="sm" variant="secondary" onClick={() => void bulk.selectAll()}>
                    {t("devices.bulk.selectAll", { count: matching })}
                </ui.Button>
            ) : null}
            <span className="ms-auto flex shrink-0 items-center gap-1">
                {bulk.busy ? (
                    <Loader2
                        className="size-4 animate-spin"
                        aria-label={t("devices.actions.working")}
                    />
                ) : null}
                <ui.Button
                    size="sm"
                    variant="outline"
                    disabled={bulk.busy}
                    onClick={() =>
                        void ask(
                            "block",
                            { type: "block", blocked: true },
                            { patch: { blocked: true, timeoutUntil: null } }
                        )
                    }
                >
                    <Ban className="size-4" aria-hidden />
                    {t("devices.bulk.block")}
                </ui.Button>
                <RowActionsMenu
                    title={t("devices.bulk.selected", { count })}
                    label={t("devices.bulk.more_actions")}
                    actions={menu}
                />
            </span>
            {timing ? (
                <TimeoutDialog
                    client={{ mac: "", name: "", self: false }}
                    title={t("devices.bulk.confirm.timeout.title", { count })}
                    body={`${t("devices.timeout.body")} ${bulk.named()}`}
                    onClose={() => setTiming(false)}
                    onConfirm={(minutes) => {
                        setTiming(false);
                        const until = new Date(Date.now() + minutes * 60_000).toISOString();
                        void bulk.run(
                            { type: "timeout", minutes },
                            { patch: { timeoutUntil: until } }
                        );
                    }}
                />
            ) : null}
            {assigning ? (
                <PolicyPick
                    routerId={routerId}
                    title={t("devices.bulk.confirm.policy.title", { count })}
                    names={bulk.named()}
                    onClose={() => setAssigning(false)}
                    onPick={(policy) => {
                        setAssigning(false);
                        void bulk.run(
                            { type: "policy", policyId: policy?.id ?? null },
                            { patch: { policy } }
                        );
                    }}
                />
            ) : null}
        </div>
    );
}

function PolicyPick({
    routerId,
    title,
    names,
    onClose,
    onPick
}: {
    routerId: string;
    title: string;
    names: string;
    onClose: () => void;
    onPick: (policy: { id: string; name: string } | null) => void;
}) {
    const t = useTranslations("router");
    const policies = usePolicies(routerId);
    const [chosen, setChosen] = useState(NO_POLICY);
    const items = policies.data?.items ?? [];
    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-w-md">
                <ui.DialogHeader>
                    <ui.DialogTitle>{title}</ui.DialogTitle>
                    <ui.DialogDescription>{names}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <ui.Select
                        aria-label={t("devices.access.policy")}
                        value={chosen}
                        onValueChange={setChosen}
                        options={[
                            { value: NO_POLICY, label: t("devices.access.policyNone") },
                            ...items.map((one) => ({ value: one.id, label: one.name }))
                        ]}
                    />
                    <ui.DialogFooter>
                        <ui.Button variant="ghost" onClick={onClose}>
                            {t("cancel")}
                        </ui.Button>
                        <ui.Button
                            onClick={() => {
                                const found = items.find((one) => one.id === chosen);
                                onPick(found ? { id: found.id, name: found.name } : null);
                            }}
                        >
                            {t("apply")}
                        </ui.Button>
                    </ui.DialogFooter>
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
