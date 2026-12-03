"use client";

/**
 * The people who serve on the venue's shared devices: a name, a role and, when
 * the venue asks for one, a PIN. Shown in the venue settings once the venue
 * asks who is serving.
 *
 * enigma:allow-no-breach-check - a 4-8 digit staff PIN, not an account
 * password: the server refuses repeated and sequential digits and throttles
 * wrong guesses (lib/staff.ts).
 * enigma:allow-identity-password - a staff PIN has no email or username.
 */

import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { ListSkeleton } from "./skeleton-shapes";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { StaffRowEditor } from "./staff-row-editor";
import type { ServerView } from "../lib/staff";
import { weakPin } from "../model/order-schemas";
import { unwrap, useHospitalityT } from "./i18n";
import type { StaffMode } from "../model/staff-mode";
import { useCallback, useEffect, useState } from "react";
import { PIN_ROLES, type PinRole } from "../model/discount-limits";
import { Button, Input, Select, useToast } from "@polaris/ui";
import { StaffVenues } from "./staff-venues";
import { addServerAction, readServersAction, removeServerAction } from "../actions/orders";

export function StaffPanel({ venueId, mode }: { venueId: string; mode: StaffMode }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [staff, setStaff] = useState<ServerView[] | null>(null);
    const [venues, setVenues] = useState<Array<{ id: string; name: string }>>([]);
    const [name, setName] = useState("");
    const [pin, setPin] = useState("");
    const [role, setRole] = useState<PinRole>("waiter");
    const [pending, setPending] = useState(false);
    /** The person whose row is open for changes. */
    const [editing, setEditing] = useState<string | null>(null);
    const fail = (caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message });
    const load = useCallback(() => {
        unwrap(() => readServersAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => {
                setStaff(answer.staff);
                setVenues(answer.venues ?? []);
            })
            .catch((caught: Error) => {
                setStaff([]);
                toast.show({ title: t("errors.loadFailed"), body: caught.message });
            });
    }, [venueId, t, toast]);
    useEffect(load, [load]);
    const venueName = (id: string | undefined) => venues.find((v) => v.id === id)?.name ?? "";
    // The pin mode needs everyone to have one; otherwise a PIN is optional.
    const pinNeeded = mode === "pin";
    const pinOk = pin === "" ? !pinNeeded : weakPin(pin) === false;
    const ready = name.trim() !== "" && pinOk && !pending;
    const add = () => {
        if (!ready) return;
        setPending(true);
        unwrap(() => addServerAction({ venueId, name: name.trim(), role, ...(pin ? { pin } : {}) }), t("errors.saveFailed"))
            .then(() => {
                setName("");
                setPin("");
                load();
            })
            .catch(fail)
            .finally(() => setPending(false));
    };
    const remove = (s: ServerView) => {
        // Gone from the list at once; back with the reason if the server refuses.
        setStaff((all) => all?.filter((x) => x.id !== s.id) ?? null);
        unwrap(() => removeServerAction({ venueId, id: s.id }), t("errors.saveFailed")).catch((caught: Error) => {
            load();
            fail(caught);
        });
    };
    return (
        <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="mb-1 text-sm font-semibold">{t("staff.title")}</legend>
            {staff === null ? <ListSkeleton count={3} /> : null}
            {staff?.length === 0 ? <p className="text-sm text-muted-foreground">{t("staff.empty")}</p> : null}
            {staff?.map((s) =>
                editing === s.id ? (
                    <div key={s.id} className="flex min-w-0 flex-col gap-2">
                        <StaffRowEditor
                            venueId={venueId}
                            person={s}
                            pinRequired={pinNeeded}
                            onCancel={() => setEditing(null)}
                            onDone={() => {
                                setEditing(null);
                                load();
                            }}
                        />
                        <StaffVenues venueId={venueId} person={{ ...s, alsoVenueIds: s.alsoVenueIds ?? [] }} venues={venues} onSaved={load} />
                    </div>
                ) : (s.homeVenueId ?? venueId) !== venueId ? (
                    // Someone of another venue who also works here: edited at their own venue, only let go from here.
                    <div key={s.id} className={`flex min-w-0 items-center gap-3 rounded-md border border-border px-3 py-1.5 ${TOUCH_ROW}`}>
                        <span className="min-w-0 flex-1 truncate text-sm" title={s.name}>{s.name}</span>
                        <span className="min-w-0 shrink truncate text-xs text-muted-foreground">{t("staff.fromVenue", { venue: venueName(s.homeVenueId) })}</span>
                        <Button type="button" className={TOUCH} variant="ghost" size="icon" aria-label={t("staff.leave", { name: s.name })} title={t("staff.leave", { name: s.name })} onClick={() => remove(s)}>
                            <Trash2 aria-hidden />
                        </Button>
                    </div>
                ) : (
                <div key={s.id} className={`flex min-w-0 items-center gap-3 rounded-md border border-border px-3 py-1.5 ${TOUCH_ROW}`}>
                    <span className="min-w-0 flex-1 truncate text-sm" title={s.name}>{s.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{t(`managers.roles.${s.role as PinRole}`)}</span>
                    {pinNeeded && !s.hasPin ? <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">{t("staff.needsPinShort")}</span> : null}
                    <Button type="button" className={TOUCH} variant="ghost" size="icon" aria-label={t("staff.edit", { name: s.name })} title={t("staff.edit", { name: s.name })} onClick={() => setEditing(s.id)}>
                        <Pencil aria-hidden />
                    </Button>
                    <Button type="button" className={TOUCH} variant="ghost" size="icon" aria-label={t("staff.remove", { name: s.name })} onClick={() => remove(s)}>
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
                    <span>{pinNeeded ? `${t("managers.pin")} *` : t("staff.pinOptional")}</span>
                    <Input
                        type="password"
                        inputMode="numeric"
                        autoComplete="new-password"
                        maxLength={8}
                        value={pin}
                        onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
                        aria-required={pinNeeded}
                        aria-describedby="staff-pin-hint"
                    />
                </label>
                <Button type="button" className={TOUCH} variant="outline" disabled={!ready} aria-disabled={!ready} onClick={add}>
                    <Plus aria-hidden /> {t("staff.add")}
                </Button>
            </div>
            <span id="staff-pin-hint" className={HINT}>
                {pin !== "" && weakPin(pin) ? t("managers.pinWeak") : t("managers.pinHint")}
            </span>
        </fieldset>
    );
}
