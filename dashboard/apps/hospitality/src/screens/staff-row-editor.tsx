"use client";

/**
 * Someone on the staff changed in place, inside their own row: name, role and
 * a new PIN. Inline rather than a dialog, because the staff lists already sit
 * inside the venue settings dialog. A blank PIN keeps theirs; Save stays off
 * until something differs from what the row showed.
 *
 * enigma:allow-no-breach-check - a 4-8 digit staff PIN, not an account
 * password: the server refuses repeated and sequential digits, refuses one
 * someone else has, and throttles wrong guesses (lib/staff.ts).
 * enigma:allow-identity-password - a staff PIN has no email or username.
 */

import { useId, useState } from "react";
import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { weakPin } from "../model/order-schemas";
import { unwrap, useHospitalityT } from "./i18n";
import { editStaffAction } from "../actions/orders";
import { PIN_ROLES, type PinRole } from "../model/discount-limits";
import { Button, Checkbox, Input, Select, useToast } from "@polaris/ui";

export interface EditablePerson {
    readonly id: string;
    readonly name: string;
    readonly role: string;
    readonly hasPin: boolean;
}

/** A role the PIN screens offer; anything else (an old "kitchen" row) is shown as a waiter until changed. */
function asPinRole(role: string): PinRole {
    return (PIN_ROLES as readonly string[]).includes(role) ? (role as PinRole) : "waiter";
}

export function StaffRowEditor(props: {
    venueId: string;
    person: EditablePerson;
    /** The venue asks everyone for a PIN (or this is the PIN list): theirs cannot be taken away here. */
    pinRequired: boolean;
    onDone: () => void;
    onCancel: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const hintId = useId();
    const person = props.person;
    const [name, setName] = useState(person.name);
    const [role, setRole] = useState<PinRole>(asPinRole(person.role));
    const [pin, setPin] = useState("");
    const [clearPin, setClearPin] = useState(false);
    const [pending, setPending] = useState(false);
    // Someone without a PIN where one is required has to get one now.
    const pinNeeded = props.pinRequired && !person.hasPin;
    const pinOk = pin === "" ? !pinNeeded : weakPin(pin) === false;
    const changed = name.trim() !== person.name || role !== person.role || pin !== "" || clearPin;
    const ready = name.trim() !== "" && pinOk && changed && !pending;
    const save = () => {
        if (!ready) return;
        setPending(true);
        unwrap(
            () => editStaffAction({ venueId: props.venueId, id: person.id, name: name.trim(), role, ...(pin ? { pin } : {}), clearPin }),
            t("errors.saveFailed")
        )
            .then(props.onDone)
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setPending(false));
    };
    return (
        // Not a form: the list sits inside the venue settings' own form, and Enter here saves this row, not that.
        <div
            role="group"
            className={`flex min-w-0 flex-col gap-2 rounded-md border border-primary/40 px-3 py-2 ${TOUCH_ROW}`}
            aria-label={t("staff.editTitle", { name: person.name })}
            onKeyDown={(event) => {
                if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
                event.preventDefault();
                save();
            }}
        >
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <label className="flex min-w-40 flex-1 basis-40 flex-col gap-1 text-sm">
                    <span>{t("managers.name")} *</span>
                    <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-required autoFocus />
                </label>
                <label className="flex w-36 flex-col gap-1 text-sm">
                    <span>{t("managers.role")}</span>
                    <Select value={role} onValueChange={(r) => setRole(r as PinRole)} options={PIN_ROLES.map((r) => ({ value: r, label: t(`managers.roles.${r}`) }))} />
                </label>
                <label className="flex w-36 flex-col gap-1 text-sm">
                    <span>{pinNeeded ? `${t("managers.pin")} *` : person.hasPin ? t("staff.newPin") : t("staff.pinOptional")}</span>
                    <Input
                        type="password"
                        inputMode="numeric"
                        autoComplete="new-password"
                        maxLength={8}
                        value={pin}
                        disabled={clearPin}
                        placeholder={person.hasPin ? t("staff.pinKept") : undefined}
                        onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
                        aria-required={pinNeeded}
                        aria-invalid={(pin !== "" && weakPin(pin) === true) || undefined}
                        aria-describedby={hintId}
                    />
                </label>
            </div>
            <span id={hintId} className={HINT}>
                {pin !== "" && weakPin(pin) ? t("managers.pinWeak") : t("managers.pinHint")}
            </span>
            {person.hasPin && !props.pinRequired ? (
                <label className="flex min-w-0 items-center gap-2 text-sm">
                    <Checkbox
                        checked={clearPin}
                        onChange={(e) => {
                            setClearPin(e.target.checked);
                            if (e.target.checked) setPin("");
                        }}
                    />
                    <span className="min-w-0">{t("staff.clearPin")}</span>
                </label>
            ) : null}
            <div className="flex min-w-0 flex-wrap justify-end gap-2">
                <Button type="button" className={TOUCH} variant="ghost" onClick={props.onCancel}>
                    {t("actions.cancel")}
                </Button>
                <Button type="button" className={TOUCH} aria-disabled={!ready} disabled={!ready} onClick={save}>
                    {t("actions.save")}
                </Button>
            </div>
        </div>
    );
}
