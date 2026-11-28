"use client";

/**
 * A venue's money settings: country, currency, tax classes and their rates,
 * whether menu prices include the tax, and cash rounding. Picking a country
 * fills everything from its preset; every field stays editable after.
 */

import { useState } from "react";
import type { VenueView } from "../lib/catalog";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { FormDialog, Field } from "./menu-screen";
import { Input, Select, Switch } from "@polaris/ui";
import { saveVenueAction } from "../actions/catalog";
import { ManagersPanel } from "./managers-panel";
import { PRESET_COUNTRIES, TAX_CLASSES, detectCountry, presetFor, type TaxClass, type TaxRates } from "../model/tax-presets";

const ROUNDING = [0, 5, 10, 50, 100] as const;

/** The country this device suggests: the Polaris time zone preference, else the browser's, else the language. */
export function useDetectedCountry(): string {
    const format = useHospitalityFormat();
    const preferred = format.preferences.timeZone;
    const zone = preferred && preferred !== "auto" ? preferred : Intl.DateTimeFormat().resolvedOptions().timeZone;
    const locales = typeof navigator === "undefined" ? [] : [...(navigator.languages ?? []), navigator.language];
    return detectCountry({ timeZone: zone, locales });
}

/** "21" or "5,5" typed -> basis points; null when it is not a rate. */
export function typedRate(text: string): number | null {
    const clean = text.trim().replace(",", ".");
    if (clean === "") return null;
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(clean)) return null;
    const bp = Math.round(Number(clean) * 100);
    return bp <= 10_000 ? bp : null;
}

function rateText(bp: number | undefined): string {
    return bp === undefined ? "" : String(bp / 100);
}

export function VenueSettingsDialog(props: { venue: VenueView; onClose: () => void; onSaved: () => void }) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const v = props.venue;
    const detected = useDetectedCountry();
    const [country, setCountry] = useState(v.country || detected);
    const [currency, setCurrency] = useState(v.currency);
    const [included, setIncluded] = useState(v.pricesIncludeTax);
    const [rounding, setRounding] = useState(v.cashRoundingCents);
    const [freeAfterPaying, setFreeAfterPaying] = useState(v.freeAfterPaying);
    const start: TaxRates = v.taxRates ?? (v.country ? {} : presetFor(v.country || detected).rates);
    const [rates, setRates] = useState<Record<TaxClass, string>>(
        () => Object.fromEntries(TAX_CLASSES.map((c) => [c, rateText(start[c])])) as Record<TaxClass, string>
    );

    const pickCountry = (code: string) => {
        setCountry(code);
        const preset = presetFor(code);
        if (preset.currency) setCurrency(preset.currency);
        setIncluded(preset.pricesIncludeTax);
        setRounding(preset.cashRoundingCents);
        setRates(Object.fromEntries(TAX_CLASSES.map((c) => [c, rateText(preset.rates[c])])) as Record<TaxClass, string>);
    };

    const parsed = TAX_CLASSES.map((c) => [c, rates[c], typedRate(rates[c])] as const);
    const badRate = parsed.some(([, text, bp]) => text.trim() !== "" && bp === null);
    const ready = /^[A-Za-z]{3}$/.test(currency.trim()) && !badRate;
    const known = (PRESET_COUNTRIES as readonly string[]).includes(country);
    const options = [
        ...PRESET_COUNTRIES.map((code) => ({ value: code, label: t(`venue.countries.${code}`) })),
        ...(country && !known ? [{ value: country, label: country }] : []),
        { value: "", label: t("venue.otherCountry") }
    ];

    return (
        <FormDialog
            title={t("venue.settings")}
            ready={ready}
            onClose={props.onClose}
            submit={() =>
                unwrap(
                    () =>
                        saveVenueAction({
                            id: v.id,
                            name: v.name,
                            businessName: v.businessName,
                            taxId: v.taxId,
                            address: v.address,
                            footer: v.footer,
                            ticketPrefix: v.ticketPrefix,
                            currency: currency.trim().toUpperCase(),
                            country,
                            pricesIncludeTax: included,
                            cashRoundingCents: rounding,
                            freeAfterPaying,
                            taxRates: Object.fromEntries(parsed.flatMap(([c, , bp]) => (bp === null ? [] : [[c, bp]])))
                        }),
                    t("errors.saveFailed")
                ).then(props.onSaved)
            }
        >
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("venue.country")}>
                    <Select value={country} onValueChange={pickCountry} options={options} />
                </Field>
                <Field label={`${t("venue.currency")} *`}>
                    <Input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} maxLength={3} autoCapitalize="characters" />
                </Field>
            </div>
            {!known ? <p className="text-sm text-muted-foreground">{t("venue.noPreset")}</p> : null}
            <fieldset className="flex flex-col gap-2">
                <legend className="text-sm font-medium">{t("venue.rates")}</legend>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {parsed.map(([c, text, bp]) => (
                        <Field key={c} label={t(`venue.classes.${c}`)}>
                            <Input
                                value={text}
                                onChange={(e) => setRates({ ...rates, [c]: e.target.value })}
                                inputMode="decimal"
                                placeholder="-"
                                aria-invalid={text.trim() !== "" && bp === null}
                                aria-describedby={`rate-${c}`}
                            />
                            <span id={`rate-${c}`} className="truncate text-xs text-muted-foreground">
                                {bp === null ? (text.trim() === "" ? t("venue.unused") : t("venue.badRate")) : format.rate(bp)}
                            </span>
                        </Field>
                    ))}
                </div>
            </fieldset>
            <label className="flex min-h-14 items-center justify-between gap-3 text-sm">
                <span className="min-w-0">
                    <span className="block font-medium">{t("venue.included")}</span>
                    <span className="block text-muted-foreground">{included ? t("venue.includedOn") : t("venue.includedOff")}</span>
                </span>
                <Switch checked={included} onChange={setIncluded} aria-label={t("venue.included")} />
            </label>
            <Field label={t("venue.rounding")}>
                <Select
                    value={String(rounding)}
                    onValueChange={(value) => setRounding(Number(value))}
                    options={ROUNDING.map((step) => ({
                        value: String(step),
                        label: step === 0 ? t("venue.roundNone") : t("venue.roundTo", { amount: format.money(step, currency.length === 3 ? currency : "EUR") })
                    }))}
                />
            </Field>
            <label className="flex min-h-14 items-center justify-between gap-3 text-sm">
                <span className="min-w-0">
                    <span className="block font-medium">{t("venue.freeAfterPaying")}</span>
                    <span className="block text-muted-foreground">{freeAfterPaying ? t("venue.freeOn") : t("venue.freeOff")}</span>
                </span>
                <Switch checked={freeAfterPaying} onChange={setFreeAfterPaying} aria-label={t("venue.freeAfterPaying")} />
            </label>
            <ManagersPanel venueId={v.id} />
        </FormDialog>
    );
}
