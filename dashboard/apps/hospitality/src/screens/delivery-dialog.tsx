"use client";

/**
 * Taking a delivery by phone: the number first, so a customer who ordered
 * before is found and their address filled in one choice; then who, where,
 * when and how they pay. The same form corrects a delivery already taken.
 *
 * Nothing here is sent on its own: a new delivery's details ride with its
 * check's first round (the queued open), so it is taken even with the
 * network away; a correction is sent when saved.
 */

import { useEffect, useMemo, useState } from "react";
import { Bike } from "lucide-react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select
} from "@polaris/ui";
import { HINT, TOUCH } from "./touch";
import { Field } from "./menu-screen";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { findDeliveryCustomersAction } from "../actions/delivery";
import type { KnownCustomer } from "../lib/delivery";
import {
    addressLine,
    DELIVERY_PAYMENTS,
    searchablePhone,
    wantedAtFrom,
    type DeliveryPayment
} from "../model/delivery";
import { deliveryDetails, type DeliveryDetails } from "../model/delivery-schemas";
import { minuteText, parseMinute } from "../model/check-view";
import { parsePrice } from "../model/catalog-csv";

/** A stored time on the device's clock, as the time field shows it. */
function timeOf(iso: string | null): string {
    if (!iso) return "";
    const at = new Date(iso);
    return minuteText(at.getHours() * 60 + at.getMinutes());
}

export function DeliveryDialog(props: {
    venueId: string;
    /** Set when correcting a delivery already taken. */
    initial?: DeliveryDetails | null;
    onClose: () => void;
    onDone: (details: DeliveryDetails) => void;
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const start = props.initial;
    const [phone, setPhone] = useState(start?.phone ?? "");
    const [name, setName] = useState(start?.name ?? "");
    const [street, setStreet] = useState(start?.street ?? "");
    const [number, setNumber] = useState(start?.number ?? "");
    const [floor, setFloor] = useState(start?.floor ?? "");
    const [postcode, setPostcode] = useState(start?.postcode ?? "");
    const [city, setCity] = useState(start?.city ?? "");
    const [notes, setNotes] = useState(start?.notes ?? "");
    const [timed, setTimed] = useState(Boolean(start?.wantedAt));
    const [time, setTime] = useState(timeOf(start?.wantedAt ?? null));
    const [payment, setPayment] = useState<DeliveryPayment>(start?.payment ?? "cash");
    const [changeFor, setChangeFor] = useState(
        start?.changeFor ? format.typed(start.changeFor) : ""
    );
    const [known, setKnown] = useState<KnownCustomer[] | null>(null);
    const [looking, setLooking] = useState(false);

    // A repeat customer: looked up once the number has three digits, a moment after the last key.
    useEffect(() => {
        if (start || !searchablePhone(phone)) {
            setKnown(null);
            return;
        }
        let live = true;
        setLooking(true);
        const timer = window.setTimeout(() => {
            unwrap(
                () => findDeliveryCustomersAction({ venueId: props.venueId, phone }),
                t("errors.loadFailed")
            )
                .then((answer) => live && setKnown(answer.customers))
                .catch(() => live && setKnown(null))
                .finally(() => live && setLooking(false));
        }, 350);
        return () => {
            live = false;
            window.clearTimeout(timer);
        };
    }, [phone, props.venueId, start, t]);

    const use = (c: KnownCustomer) => {
        setName((was) => was || c.name);
        setStreet(c.street);
        setNumber(c.number);
        setFloor(c.floor);
        setPostcode(c.postcode);
        setCity(c.city);
        setNotes((was) => was || c.notes);
    };

    const minute = timed ? parseMinute(time) : null;
    const change = payment === "cash" && changeFor.trim() !== "" ? parsePrice(changeFor) : 0;
    const draft = useMemo(
        () =>
            deliveryDetails.safeParse({
                name,
                phone,
                street,
                number,
                floor,
                postcode,
                city,
                notes,
                wantedAt: minute === null ? null : wantedAtFrom(minute, new Date()).toISOString(),
                payment,
                changeFor: change ?? 0
            }),
        [name, phone, street, number, floor, postcode, city, notes, minute, payment, change]
    );
    const problem = !name.trim()
        ? t("delivery.form.needName")
        : !street.trim()
          ? t("delivery.form.needAddress")
          : timed && minute === null
            ? t("delivery.form.badTime")
            : change === null
              ? t("errors.checkInput")
              : null;
    const ready = draft.success && problem === null;

    const submit = () => {
        if (!ready || !draft.success) return;
        props.onDone(draft.data);
    };

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">
                        {start ? t("delivery.form.editTitle") : t("delivery.form.title")}
                    </DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(e) => (e.preventDefault(), submit())}
                >
                    <Field label={t("delivery.form.phone")}>
                        <Input
                            type="tel"
                            inputMode="tel"
                            maxLength={30}
                            autoComplete="off"
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            autoFocus={!start}
                        />
                    </Field>
                    {start || !searchablePhone(phone) ? null : looking && known === null ? (
                        <p className={HINT}>{t("delivery.form.searching")}</p>
                    ) : known && known.length === 0 ? (
                        <p className={HINT}>{t("delivery.form.noneKnown")}</p>
                    ) : known ? (
                        <Field label={t("delivery.form.known")}>
                            <Select
                                aria-label={t("delivery.form.known")}
                                placeholder={t("delivery.form.knownHint")}
                                value=""
                                onValueChange={(v) => {
                                    const found = known[Number(v)];
                                    if (found) use(found);
                                }}
                                options={known.map((c, i) => ({
                                    value: String(i),
                                    label: `${c.name} - ${addressLine(c)}`
                                }))}
                            />
                        </Field>
                    ) : null}
                    <Field label={`${t("delivery.form.name")} *`}>
                        <Input
                            value={name}
                            maxLength={60}
                            autoComplete="off"
                            onChange={(e) => setName(e.target.value)}
                            aria-required
                        />
                    </Field>
                    <div className="flex min-w-0 flex-wrap gap-3">
                        <div className="min-w-0 flex-1 basis-48">
                            <Field label={`${t("delivery.form.street")} *`}>
                                <Input
                                    value={street}
                                    maxLength={120}
                                    autoComplete="off"
                                    onChange={(e) => setStreet(e.target.value)}
                                    aria-required
                                />
                            </Field>
                        </div>
                        <div className="w-24">
                            <Field label={t("delivery.form.number")}>
                                <Input
                                    value={number}
                                    maxLength={20}
                                    autoComplete="off"
                                    onChange={(e) => setNumber(e.target.value)}
                                />
                            </Field>
                        </div>
                    </div>
                    <div className="flex min-w-0 flex-wrap gap-3">
                        <div className="min-w-0 flex-1 basis-32">
                            <Field label={t("delivery.form.floor")}>
                                <Input
                                    value={floor}
                                    maxLength={40}
                                    autoComplete="off"
                                    onChange={(e) => setFloor(e.target.value)}
                                />
                            </Field>
                        </div>
                        <div className="w-28">
                            <Field label={t("delivery.form.postcode")}>
                                <Input
                                    value={postcode}
                                    maxLength={12}
                                    inputMode="numeric"
                                    autoComplete="off"
                                    onChange={(e) => setPostcode(e.target.value)}
                                />
                            </Field>
                        </div>
                        <div className="min-w-0 flex-1 basis-32">
                            <Field label={t("delivery.form.city")}>
                                <Input
                                    value={city}
                                    maxLength={60}
                                    autoComplete="off"
                                    onChange={(e) => setCity(e.target.value)}
                                />
                            </Field>
                        </div>
                    </div>
                    <Field label={t("delivery.form.notes")}>
                        <Input
                            value={notes}
                            maxLength={300}
                            autoComplete="off"
                            onChange={(e) => setNotes(e.target.value)}
                        />
                    </Field>
                    <fieldset className="flex min-w-0 flex-col gap-1 text-sm">
                        <legend className="font-medium">{t("delivery.form.when")}</legend>
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <Button
                                type="button"
                                className={TOUCH}
                                variant={timed ? "outline" : "secondary"}
                                aria-pressed={!timed}
                                onClick={() => setTimed(false)}
                            >
                                {t("delivery.form.asap")}
                            </Button>
                            <Button
                                type="button"
                                className={TOUCH}
                                variant={timed ? "secondary" : "outline"}
                                aria-pressed={timed}
                                onClick={() => setTimed(true)}
                            >
                                {t("delivery.form.at")}
                            </Button>
                            {timed ? (
                                <Input
                                    className="w-24"
                                    value={time}
                                    inputMode="numeric"
                                    maxLength={5}
                                    placeholder="21:30"
                                    aria-label={t("delivery.form.time")}
                                    aria-invalid={minute === null}
                                    onChange={(e) => setTime(e.target.value)}
                                />
                            ) : null}
                        </div>
                    </fieldset>
                    <fieldset className="flex min-w-0 flex-col gap-1 text-sm">
                        <legend className="font-medium">{t("delivery.form.payment")}</legend>
                        <div className="flex min-w-0 flex-wrap gap-2">
                            {DELIVERY_PAYMENTS.map((p) => (
                                <Button
                                    key={p}
                                    type="button"
                                    className={TOUCH}
                                    variant={payment === p ? "secondary" : "outline"}
                                    aria-pressed={payment === p}
                                    onClick={() => setPayment(p)}
                                >
                                    {t(`delivery.payments.${p}`)}
                                </Button>
                            ))}
                        </div>
                    </fieldset>
                    {payment === "cash" ? (
                        <Field label={t("delivery.form.changeFor")}>
                            <Input
                                className="w-32"
                                value={changeFor}
                                inputMode="decimal"
                                maxLength={10}
                                placeholder="0"
                                aria-invalid={change === null}
                                onChange={(e) => setChangeFor(e.target.value)}
                            />
                            <span className={HINT}>{t("delivery.form.changeHint")}</span>
                        </Field>
                    ) : null}
                    {problem && (name || street) ? (
                        <p className="text-sm text-danger" role="status">
                            {problem}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="outline" onClick={props.onClose}>
                            {t("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            data-primary-action
                            disabled={!ready}
                            aria-disabled={!ready}
                        >
                            <Bike aria-hidden />
                            {start ? t("delivery.form.save") : t("delivery.form.start")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
