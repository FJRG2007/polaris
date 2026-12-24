"use client";

/**
 * Where a venue is and what it charges in, as Settings and "New venue" both
 * ask it: the country, the tax region inside it where the country has more
 * than one (model/tax-regions), and the currency.
 *
 * The currency is chosen from Polaris' own list of currencies - the one an
 * account's display settings offer (`CURRENCIES` in @polaris/core) - named in
 * the reader's language, never typed. A venue whose currency is not on that
 * list keeps it as an entry of its own, so opening Settings never changes it.
 */

import { Field } from "./menu-screen";
import { CURRENCIES } from "@polaris/core";
import { CountryFlag, Select } from "@polaris/ui";
import { useHospitalityLocale, useHospitalityT } from "./i18n";
import { PICKER_COUNTRIES, codeForCountry, countryOf, regionsOf } from "../model/tax-regions";

/** "Euro" for EUR in the reader's language; the code itself where the browser has no name for it. */
export function currencyName(code: string, locale: string): string {
    try {
        return new Intl.DisplayNames([locale], { type: "currency" }).of(code) ?? code;
    } catch {
        return code;
    }
}

/** The currency picker's entries: Polaris' list, plus `current` when it is not on it. */
export function currencyOptions(current: string, locale: string): Array<{ value: string; label: string }> {
    const codes: string[] = CURRENCIES.map((entry) => entry.code);
    const own = current.trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(own) && !codes.includes(own)) codes.push(own);
    return codes.map((code) => ({ value: code, label: `${code} - ${currencyName(code, locale)}` }));
}

export function CurrencyField(props: { value: string; onChange: (code: string) => void; required?: boolean }) {
    const t = useHospitalityT();
    const locale = useHospitalityLocale();
    return (
        <Field label={`${t("venue.currency")}${props.required ? " *" : ""}`}>
            <Select
                value={props.value}
                onValueChange={props.onChange}
                options={currencyOptions(props.value, locale)}
                placeholder={t("venue.pickCurrency")}
                aria-label={t("venue.currency")}
            />
        </Field>
    );
}

/** The country and, where it has several, its tax region; `onChange` gets the code to store ("ES-CN"). */
export function TaxPlaceFields(props: { value: string; onChange: (code: string) => void }) {
    const t = useHospitalityT();
    const country = countryOf(props.value);
    const known = (PICKER_COUNTRIES as readonly string[]).includes(country);
    const countries = [
        ...PICKER_COUNTRIES.map((code) => ({ value: code, label: t(`venue.countries.${code}`), icon: <CountryFlag code={code} /> })),
        // A code saved by hand or by an older screen is kept as it is.
        ...(country && !known ? [{ value: country, label: country, icon: <CountryFlag code={country} /> }] : []),
        { value: "", label: t("venue.otherCountry"), icon: <CountryFlag code={null} /> }
    ];
    const regions = regionsOf(country);
    return (
        <>
            <Field label={t("venue.country")}>
                <Select
                    value={country}
                    onValueChange={(next) => props.onChange(codeForCountry(next, props.value))}
                    options={countries}
                    aria-label={t("venue.country")}
                />
            </Field>
            {regions.length > 1 ? (
                <Field label={t("venue.taxRegion")}>
                    <Select
                        value={regions.some((r) => r.code === props.value) ? props.value : regions[0]!.code}
                        onValueChange={props.onChange}
                        options={regions.map((r) => ({ value: r.code, label: t(`venue.regions.${r.code}`, { tax: r.tax }) }))}
                        aria-label={t("venue.taxRegion")}
                    />
                </Field>
            ) : null}
        </>
    );
}
