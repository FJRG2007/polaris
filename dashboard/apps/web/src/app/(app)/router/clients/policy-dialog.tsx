"use client";

/**
 * The router's device policies: a name, what its devices may reach and when, and a
 * speed cap. A device is given one from its own sheet; here they are made, changed
 * and removed. Changing or removing one is written to every member at once.
 */

import { removingRow, cn } from "@polaris/ui";
import * as reads from "../reads";
import { useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Field } from "../router-field";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { RestrictionFields } from "./restriction-fields";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PolicyView } from "@/lib/router/equipment/clients/policies";
import { draftOf, limitOf, restrictionOf, type Draft } from "./restriction-draft";

/** The router's policies, stale-while-revalidate like every read on this screen. */
export function usePolicies(routerId: string) {
    const t = useTranslations("router");
    return useVpnRead(
        `router:policies:${routerId}`,
        () => reads.listPoliciesAction(routerId),
        t("errors.generic")
    );
}

/** A policy in a sentence: what it keeps its devices from, and the cap. */
export function PolicySummary({ policy }: { policy: PolicyView }) {
    const t = useTranslations("router");
    const parts: string[] = [];
    if (policy.restriction) {
        parts.push(
            t(`devices.policies.summary.${policy.restriction.scope}`, {
                count: policy.restriction.destinations.length
            })
        );
        const schedule = policy.restriction.schedule;
        if (schedule)
            parts.push(
                t("devices.access.window", {
                    from: schedule.from,
                    to: schedule.to,
                    days:
                        schedule.days.length === 7
                            ? t("devices.access.everyDay")
                            : schedule.days
                                  .map((day) => t(`devices.access.dayNames.${day}`))
                                  .join(", ")
                })
            );
    }
    if (policy.limit)
        parts.push(t("devices.actions.limitNow", { down: policy.limit.down, up: policy.limit.up }));
    return (
        <span className="min-w-0 break-words text-xs text-muted-foreground">
            {parts.join(" - ") || t("devices.policies.nothing")}
        </span>
    );
}

export function PoliciesDialog({
    routerId,
    open,
    onClose,
    onChanged
}: {
    routerId: string;
    open: boolean;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useTranslations("router");
    return (
        <ui.Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
            <ui.DialogContent className="max-w-xl">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("devices.policies.title")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("devices.policies.intro")}</ui.DialogDescription>
                </ui.DialogHeader>
                {open ? <Body routerId={routerId} onChanged={onChanged} /> : null}
            </ui.DialogContent>
        </ui.Dialog>
    );
}

type Editing = { id: string | null; name: string; draft: Draft };

function Body({ routerId, onChanged }: { routerId: string; onChanged: () => void }) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const policies = usePolicies(routerId);
    const [confirm, confirmElement] = useConfirm();
    const [editing, setEditing] = useState<Editing | null>(null);
    const [busy, setBusy] = useState(false);
    const items = policies.data?.items ?? null;

    const restriction = editing ? restrictionOf(editing.draft) : null;
    const limit = editing ? limitOf(editing.draft) : null;
    const name = editing?.name.trim() ?? "";
    const ready = editing !== null && name !== "" && restriction?.ok === true && limit?.ok === true;

    const [removingId, setRemovingId] = useState<string | null>(null);
    async function run(call: () => Promise<{ error?: string }>, done: string): Promise<boolean> {
        setBusy(true);
        const answer = await call().catch(() => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) {
            await confirm({ title: answer.error, alert: true });
            return false;
        }
        toast.show({ title: done });
        policies.reload();
        onChanged();
        return true;
    }

    async function save() {
        if (!editing || !restriction?.ok || !limit?.ok) return;
        const members = items?.find((one) => one.id === editing.id)?.members ?? 0;
        // Every member follows at once, the operator's own device included: say so first.
        if (members > 0) {
            const yes = await confirm({
                title: t("devices.policies.changeTitle", { name }),
                description: t(
                    restriction.value
                        ? "devices.policies.changeBodyCut"
                        : "devices.policies.changeBody",
                    { count: members }
                ),
                confirmLabel: t("devices.policies.save"),
                danger: restriction.value !== null
            });
            if (!yes) return;
        }
        const saved = await run(
            () =>
                actions.savePolicyAction({
                    routerId,
                    id: editing.id ?? undefined,
                    name,
                    restriction: restriction.value,
                    limit: limit.value,
                    confirmSelf: members > 0
                }),
            t("devices.policies.saved")
        );
        if (saved) setEditing(null);
    }

    async function remove(policy: PolicyView) {
        await confirm({
            title: t("devices.policies.deleteTitle", { name: policy.name }),
            description: t("devices.policies.deleteBody", { count: policy.members }),
            confirmLabel: t("devices.policies.delete"),
            danger: true,
            run: async () => {
                setRemovingId(policy.id);
                await run(
                    () => actions.deletePolicyAction({ routerId, id: policy.id }),
                    t("devices.policies.deleted")
                );
                setRemovingId(null);
            }
        });
    }

    return (
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
            {confirmElement}
            {editing ? (
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (ready && !busy) void save();
                    }}
                >
                    <Field id="policy-name" label={t("devices.policies.name")}>
                        <ui.Input
                            id="policy-name"
                            value={editing.name}
                            maxLength={40}
                            autoFocus
                            placeholder={t("devices.policies.namePlaceholder")}
                            onChange={(event) =>
                                setEditing({ ...editing, name: event.target.value })
                            }
                        />
                    </Field>
                    <RestrictionFields
                        id="policy"
                        draft={editing.draft}
                        disabled={busy}
                        onChange={(draft) => setEditing({ ...editing, draft })}
                        limitTitle={t("devices.policies.limitTitle")}
                        limitHint={t("devices.policies.limitHint")}
                    />
                    {limit?.ok && limit.value ? (
                        <p className="text-xs text-muted-foreground">
                            {t("devices.policies.capCeiling", {
                                used: policies.data?.capped ?? 0,
                                max: policies.data?.cappedMax ?? 0
                            })}
                        </p>
                    ) : null}
                    <div className="flex min-w-0 flex-wrap justify-end gap-2">
                        <ui.Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() => setEditing(null)}
                        >
                            {t("devices.policies.cancel")}
                        </ui.Button>
                        <ui.Button
                            type="submit"
                            size="sm"
                            disabled={!ready || busy}
                            aria-disabled={!ready || busy}
                        >
                            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                            {t("devices.policies.save")}
                        </ui.Button>
                    </div>
                </form>
            ) : (
                <>
                    {items === null ? (
                        policies.error === null ? (
                            <div className="flex flex-col gap-2">
                                <ui.Skeleton className="h-12 w-full" />
                                <ui.Skeleton className="h-12 w-full" />
                            </div>
                        ) : (
                            <p role="alert" className="text-sm text-danger">
                                {policies.error}
                            </p>
                        )
                    ) : items.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            {t("devices.policies.empty")}
                        </p>
                    ) : (
                        <ul className="flex min-h-0 min-w-0 flex-col divide-y divide-border overflow-y-auto overscroll-contain rounded-lg border border-border">
                            {items.map((policy) => (
                                <li
                                    key={policy.id}
                                    inert={removingId === policy.id || undefined}
                                    className={cn(
                                        "flex min-w-0 items-center gap-2 px-3 py-2",
                                        removingId === policy.id && removingRow
                                    )}
                                >
                                    <button
                                        type="button"
                                        className="flex min-w-0 flex-1 flex-col text-start"
                                        onClick={() =>
                                            setEditing({
                                                id: policy.id,
                                                name: policy.name,
                                                draft: draftOf(policy.restriction, policy.limit)
                                            })
                                        }
                                    >
                                        <span
                                            className="min-w-0 truncate text-sm font-medium"
                                            title={policy.name}
                                        >
                                            {policy.name}
                                        </span>
                                        <PolicySummary policy={policy} />
                                        <span className="text-xs text-muted-foreground">
                                            {t("devices.policies.members", {
                                                count: policy.members
                                            })}
                                        </span>
                                    </button>
                                    <ui.Button
                                        type="button"
                                        size="icon-sm"
                                        variant="ghost"
                                        aria-label={t("devices.policies.delete")}
                                        disabled={busy}
                                        onClick={() => void remove(policy)}
                                    >
                                        <Trash2 className="size-4" aria-hidden />
                                    </ui.Button>
                                </li>
                            ))}
                        </ul>
                    )}
                    <div className="flex justify-end">
                        <ui.Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                                setEditing({ id: null, name: "", draft: draftOf(null, null) })
                            }
                        >
                            <Plus className="size-4" aria-hidden />
                            {t("devices.policies.new")}
                        </ui.Button>
                    </div>
                </>
            )}
        </div>
    );
}
