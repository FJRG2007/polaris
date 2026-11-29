"use client";

/**
 * Hands tables to another waiter. From a table: that one check. From the
 * floor: pick whose tables (everyone serving now is listed with how many they
 * have), then who takes them - the person on this screen, someone already
 * serving, or one of the venue's staff. The floor shows the new name at once
 * and puts the old one back if the server refuses.
 */

import { TOUCH } from "./touch";
import { UserRoundCheck } from "lucide-react";
import { unwrap, useHospitalityT } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import type { OrderView, StaffView } from "../lib/orders";
import type { HandoverTarget } from "../model/order-schemas";
import { handOverAction, readServingStaffAction } from "../actions/orders";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Skeleton, useToast } from "@polaris/ui";

/** One person serving now, and the checks they have. */
export interface Server {
    readonly key: string;
    readonly name: string;
    readonly waiterId: string | null;
    readonly staffId: string | null;
    readonly orderIds: string[];
}

/** Open checks grouped by who serves them: a staff profile, an account, or (a device's check) the name on it. */
export function serversOf(orders: readonly OrderView[]): Server[] {
    const by = new Map<string, Server>();
    for (const o of orders) {
        const key = o.staffId ? `s:${o.staffId}` : o.waiterId ? `w:${o.waiterId}` : `n:${o.waiterName}`;
        const was = by.get(key);
        by.set(key, was ? { ...was, orderIds: [...was.orderIds, o.id] } : { key, name: o.waiterName, waiterId: o.waiterId, staffId: o.staffId, orderIds: [o.id] });
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

interface Target {
    readonly key: string;
    readonly name: string;
    readonly to: HandoverTarget;
}

export function HandoverDialog(props: {
    venueId: string;
    orders: readonly OrderView[];
    /** Handing one check: no one to pick first. */
    orderIds?: string[];
    onOptimistic: (orderIds: string[], name: string | null) => void;
    onDone: () => void;
    onClose: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const servers = useMemo(() => serversOf(props.orders), [props.orders]);
    const [fromKey, setFromKey] = useState<string | null>(null);
    const [staff, setStaff] = useState<StaffView[] | null>(null);
    const [pending, setPending] = useState(false);
    useEffect(() => {
        unwrap(() => readServingStaffAction({ venueId: props.venueId }), t("errors.loadFailed"))
            .then((answer) => setStaff(answer.staff))
            .catch(() => setStaff([]));
    }, [props.venueId, t]);

    const from = props.orderIds ? null : servers.find((s) => s.key === fromKey) ?? null;
    const orderIds = props.orderIds ?? from?.orderIds ?? [];
    const current = props.orderIds ? servers.find((s) => props.orderIds!.every((id) => s.orderIds.includes(id))) : from;
    const targets: Target[] = [
        { key: "me", name: t("handover.me"), to: { kind: "me" } } satisfies Target,
        ...servers.flatMap((s): Target[] => (s.waiterId && !s.staffId ? [{ key: s.key, name: s.name, to: { kind: "waiter", id: s.waiterId } }] : [])),
        ...(staff ?? []).map((p): Target => ({ key: `s:${p.id}`, name: p.name, to: { kind: "staff", id: p.id } }))
    ].filter((x) => x.key !== current?.key);

    const give = (target: Target) => {
        if (pending || orderIds.length === 0) return;
        setPending(true);
        props.onOptimistic(orderIds, target.to.kind === "me" ? null : target.name);
        props.onClose();
        unwrap(() => handOverAction({ venueId: props.venueId, orderIds, to: target.to }), t("errors.saveFailed"))
            .then((answer) => toast.show({ title: t("handover.done", { count: answer.moved, name: target.name }) }))
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(props.onDone);
    };

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("handover.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    {!props.orderIds && !from ? (
                        <>
                            <p className="text-sm text-muted-foreground">{t("handover.whose")}</p>
                            {servers.length === 0 ? <p className="text-sm text-muted-foreground">{t("handover.none")}</p> : null}
                            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                                {servers.map((s) => (
                                    <Button key={s.key} className={`${TOUCH} justify-between`} variant="outline" size="lg" onClick={() => setFromKey(s.key)}>
                                        <span className="min-w-0 truncate" title={s.name}>{s.name || t("handover.nobody")}</span>
                                        <span className="shrink-0 tabular-nums text-muted-foreground">{t("handover.tables", { count: s.orderIds.length })}</span>
                                    </Button>
                                ))}
                            </div>
                        </>
                    ) : (
                        <>
                            <p className="truncate text-sm text-muted-foreground" title={current?.name ?? ""}>
                                {t("handover.from", { count: orderIds.length, name: current?.name || t("handover.nobody") })}
                            </p>
                            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                                {targets.map((x) => (
                                    <Button key={x.key} className={`${TOUCH} justify-start`} variant="outline" size="lg" disabled={pending} onClick={() => give(x)}>
                                        <UserRoundCheck aria-hidden />
                                        <span className="min-w-0 truncate" title={x.name}>{x.name}</span>
                                    </Button>
                                ))}
                                {staff === null ? <Skeleton className="h-12" /> : null}
                            </div>
                            {from ? (
                                <Button className={TOUCH} variant="ghost" onClick={() => setFromKey(null)}>{t("handover.back")}</Button>
                            ) : null}
                        </>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
