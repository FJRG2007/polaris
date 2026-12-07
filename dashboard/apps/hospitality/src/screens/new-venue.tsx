"use client";

/**
 * "New venue", opened from the venue picker in the app bar (`?new=venue` on
 * any hospitality screen, a manager only). A name and a
 * country (with its tax region where it has several) are all it asks: the currency and taxes come from the country, and
 * a first room of tables is laid so the venue can take orders at once. Saved,
 * the screen moves to the new venue and keeps it as this person's pick.
 */

import { useRef, useState } from "react";
import { Input } from "@polaris/ui";
import { useDetectedCountry } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { FormDialog, Field } from "./menu-screen";
import { createVenueAction } from "../actions/catalog";
import { TaxPlaceFields } from "./place-fields";
import { NEW_VENUE_PARAM } from "../model/venue-choice";
import { usePathname, useRouter } from "next/navigation";
import { rememberVenue, venueHref } from "./venue-choice";

export function NewVenueDialog() {
    const t = useHospitalityT();
    const router = useRouter();
    const pathname = usePathname();
    const detected = useDetectedCountry();
    const [name, setName] = useState("");
    const [country, setCountry] = useState<string | null>(null);
    const created = useRef<string | null>(null);
    const picked = country ?? detected;
    const close = () => {
        const params = new URLSearchParams(window.location.search);
        params.delete(NEW_VENUE_PARAM);
        const left = params.toString();
        router.replace(created.current ? venueHref(pathname, left, created.current) : left ? `${pathname}?${left}` : pathname);
    };
    return (
        <FormDialog
            title={t("venue.new")}
            ready={name.trim().length > 0}
            submitLabel={t("venue.create")}
            onClose={close}
            submit={() =>
                unwrap(() => createVenueAction({ name: name.trim(), country: picked }), t("errors.saveFailed")).then((answer) => {
                    created.current = answer.id;
                    rememberVenue(answer.id);
                })
            }
        >
            <Field label={`${t("venue.name")} *`}>
                <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} autoFocus required />
            </Field>
            <TaxPlaceFields value={picked} onChange={setCountry} />
            <p className="text-sm text-muted-foreground">{t("venue.newHint")}</p>
        </FormDialog>
    );
}
