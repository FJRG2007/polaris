"use client";

/**
 * The venue's people with a PIN, typed on a shared device to approve a step:
 * a manager approves voids, refunds, walk-outs and any discount; a cashier,
 * waiter or bar PIN a discount up to its role's cap. Add one with a name, a
 * role and a PIN, remove one; the PIN itself is never shown again.
 *
 * enigma:allow-no-breach-check - a 4-8 digit approval PIN, not an account
 * password: no breach list applies; the server refuses repeated and
 * sequential digits and throttles wrong guesses (lib/approval.ts).
 * enigma:allow-identity-password - a staff PIN has no email or username.
 */

import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { ListSkeleton } from "./skeleton-shapes";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { StaffRowEditor } from "./staff-row-editor";
import type { ManagerView } from "../lib/staff";
import { weakPin } from "../model/order-schemas";
import { unwrap, useHospitalityT } from "./i18n";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Select, useToast } from "@polaris/ui";
import { PIN_ROLES, type PinRole } from "../model/discount-limits";
import { addManagerAction, readManagersAction, removeManagerAction } from "../actions/orders";

export function ManagersPanel({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [managers, setManagers] = useState<ManagerView[] | null>(null);
    const [name, setName] = useState("");
    const [pin, setPin] = useState("");
    const [role, setRole] = useState<PinRole>("manager");
    const [pending, setPending] = useState(false);
    /** The person whose row is open for changes. */
    const [editing, setEditing] = useState<string | null>(null);
    const fail = (caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message });
    const load = useCallback(() => {
        unwrap(() => readManagersAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => setManagers(answer.managers))
            .catch((caught: Error) => {
                setManagers([]);
                toast.show({ title: t("errors.loadFailed"), body: caught.message });
            });
    }, [venueId, t, toast]);
    useEffect(load, [load]);
    const ready = name.trim() !== "" && weakPin(pin) === false && !pending;
    const add = () => {
        if (!ready) return;
        setPending(true);
        unwrap(() => addManagerAction({ venueId, name: name.trim(), pin, role }), t("errors.saveFailed"))
            .then(() => { setName(""); setPin(""); load(); })
            .catch(fail)
            .finally(() => setPending(false));
    };
    const remove = (m: ManagerView) => {
        // Gone from the list at once; back with the reason if the server refuses.
        setManagers((all) => all?.filter((x) => x.id !== m.id) ?? null);
        unwrap(() => removeManagerAction({ venueId, id: m.id }), t("errors.saveFailed")).catch((caught: Error) => { load(); fail(caught); });
    };
    return (
        <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
            <legend className="mb-1 text-sm font-semibold">{t("managers.title")}</legend>
            <p className={HINT}>{t("managers.hint")}</p>
            {managers === null ? <ListSkeleton count={2} /> : null}
            {managers?.length === 0 ? <p className="text-sm text-muted-foreground">{t("managers.empty")}</p> : null}
            {managers?.map((m) =>
                editing === m.id ? (
                    <StaffRowEditor
                        key={m.id}
                        venueId={venueId}
                        person={{ ...m, hasPin: true }}
                        pinRequired
                        onCancel={() => setEditing(null)}
                        onDone={() => {
                            setEditing(null);
                            load();
                        }}
                    />
                ) : (
                <div key={m.id} className={`flex min-w-0 items-center gap-3 rounded-md border border-border px-3 py-1.5 ${TOUCH_ROW}`}>
                    <span className="min-w-0 flex-1 truncate text-sm" title={m.name}>{m.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{t(`managers.roles.${m.role}`)}</span>
                    <Button type="button" className={TOUCH} variant="ghost" size="icon" aria-label={t("staff.edit", { name: m.name })} title={t("staff.edit", { name: m.name })} onClick={() => setEditing(m.id)}>
                        <Pencil aria-hidden />
                    </Button>
                    <Button type="button" className={TOUCH} variant="ghost" size="icon" aria-label={t("managers.remove", { name: m.name })} onClick={() => remove(m)}>
                        <Trash2 aria-hidden />
                    </Button>
                </div>
                )
            )}
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <label className="flex min-w-48 flex-1 basis-48 flex-col gap-1 text-sm">
                    <span>{t("managers.name")} *</span>
                    <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-required />
                </label>
                <label className="flex w-36 flex-col gap-1 text-sm">
                    <span>{t("managers.role")}</span>
                    <Select value={role} onValueChange={(r) => setRole(r as PinRole)} options={PIN_ROLES.map((r) => ({ value: r, label: t(`managers.roles.${r}`) }))} />
                </label>
                <label className="flex w-32 flex-col gap-1 text-sm">
                    <span>{t("managers.pin")} *</span>
                    <Input type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} aria-required aria-describedby="manager-pin-hint" />
                </label>
                <Button type="button" className={TOUCH} variant="outline" disabled={!ready} aria-disabled={!ready} onClick={add}>
                    <Plus aria-hidden /> {t("managers.add")}
                </Button>
            </div>
            <span id="manager-pin-hint" className="text-xs text-muted-foreground">{pin !== "" && weakPin(pin) ? t("managers.pinWeak") : t("managers.pinHint")}</span>
        </fieldset>
    );
}
