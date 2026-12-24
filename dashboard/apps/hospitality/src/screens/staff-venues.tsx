"use client";

/**
 * The other venues a person also works at, under their row in the staff list:
 * one profile and one PIN at each. Adding a venue to someone with a PIN asks
 * for it, so it can be checked as nobody else's there. Saves on its own.
 */

import { useState } from "react";
import { Chip } from "./pricing-panel";
import { HINT, TOUCH } from "./touch";
import { weakPin } from "../model/order-schemas";
import { unwrap, useHospitalityT } from "./i18n";
import { Button, Input, useToast } from "@polaris/ui";
import { setStaffVenuesAction } from "../actions/orders";

export function StaffVenues(props: {
    venueId: string;
    person: { id: string; name: string; hasPin: boolean; alsoVenueIds: readonly string[] };
    /** The other venues there are (not this one, none archived). */
    venues: ReadonlyArray<{ id: string; name: string }>;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [chosen, setChosen] = useState<string[]>([...props.person.alsoVenueIds]);
    const [pin, setPin] = useState("");
    const [pending, setPending] = useState(false);
    const adds = chosen.some((v) => !props.person.alsoVenueIds.includes(v));
    const changed = chosen.length !== props.person.alsoVenueIds.length || adds;
    const pinAsked = adds && props.person.hasPin;
    const ready = changed && !pending && (!pinAsked || weakPin(pin) === false);
    const toggle = (id: string) => setChosen((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all, id]));
    const save = () => {
        if (!ready) return;
        setPending(true);
        unwrap(() => setStaffVenuesAction({ venueId: props.venueId, staffId: props.person.id, alsoVenueIds: chosen, ...(pinAsked ? { pin } : {}) }), t("errors.saveFailed"))
            .then(() => {
                setPin("");
                props.onSaved();
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setPending(false));
    };
    if (props.venues.length === 0) return null;
    return (
        <fieldset className="flex min-w-0 flex-col gap-2 rounded-md border border-border px-3 py-2">
            <legend className="text-sm font-medium">{t("staff.alsoAt")}</legend>
            <div className="flex min-w-0 flex-wrap gap-2">
                {props.venues.map((v) => (
                    <Chip key={v.id} on={chosen.includes(v.id)} onClick={() => toggle(v.id)}>{v.name}</Chip>
                ))}
            </div>
            <span className={HINT}>{t("staff.alsoAtHint")}</span>
            {pinAsked ? (
                <label className="flex w-48 flex-col gap-1 text-sm">
                    <span>{t("staff.theirPin", { name: props.person.name })} *</span>
                    <Input type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} aria-required />
                </label>
            ) : null}
            <div className="flex justify-end">
                <Button type="button" className={TOUCH} variant="outline" disabled={!ready} aria-disabled={!ready} onClick={save}>
                    {t("actions.save")}
                </Button>
            </div>
        </fieldset>
    );
}
