"use client";

/**
 * The customer's tax details for a full invoice, the same fields on the till
 * and on the guest's phone. The words come in already translated (the guest's
 * receipt page hands them down from the server), and every check is the
 * server's own (`model/invoice-schemas`), so what the form lets through is
 * what the server takes.
 */

import { CountryFlag, Input, Select } from "@polaris/ui";
import { customerProblems, type CustomerInput } from "../model/invoice-schemas";

/** Spain first, then the rest of the EU and the countries a guest at a Spanish venue most often bills from. */
const COUNTRIES = ["ES", "PT", "FR", "IT", "DE", "AT", "BE", "BG", "CY", "CZ", "DK", "EE", "FI", "GR", "HR", "HU", "IE", "LT", "LU", "LV", "MT", "NL", "PL", "RO", "SE", "SI", "SK", "AD", "GB", "CH", "NO", "US", "MX", "AR", "CO", "CL", "MA"];

export type CustomerDraft = Required<Omit<CustomerInput, "email">> & { email: string };

export const EMPTY_CUSTOMER: CustomerDraft = { name: "", taxId: "", address: "", postcode: "", city: "", country: "ES", email: "" };

export interface CustomerWords {
    readonly name: string;
    readonly taxId: string;
    readonly address: string;
    readonly postcode: string;
    readonly city: string;
    readonly country: string;
    readonly email: string;
    /** Each `invoice.errors.*` key's sentence. */
    readonly errors: Readonly<Record<string, string>>;
}

function countryName(code: string, locale: string): string {
    try {
        return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
    } catch {
        return code;
    }
}

/** The fields' problems as sentences, or none while the form was never sent. */
export function shownProblems(draft: CustomerDraft, tried: boolean, words: CustomerWords): Partial<Record<keyof CustomerDraft, string>> {
    if (!tried) return {};
    const keys = customerProblems(draft);
    return Object.fromEntries(Object.entries(keys).map(([field, key]) => [field, words.errors[key ?? ""] ?? words.errors["invoice.errors.check"] ?? ""]));
}

export function CustomerFields(props: { value: CustomerDraft; onChange: (next: CustomerDraft) => void; words: CustomerWords; locale: string; tried: boolean; disabled?: boolean }) {
    const { value, words } = props;
    const problems = shownProblems(value, props.tried, words);
    const set = (field: keyof CustomerDraft) => (event: { target: { value: string } }) => props.onChange({ ...value, [field]: event.target.value });
    const options = COUNTRIES.map((code) => ({ value: code, label: countryName(code, props.locale), icon: <CountryFlag code={code} /> }));
    const text = (field: Exclude<keyof CustomerDraft, "country">, extra: { autoComplete: string; maxLength: number; inputMode?: "text" | "email" | "numeric"; wide?: boolean }) => (
        <div className={extra.wide ? "flex min-w-0 flex-col gap-1 text-sm sm:col-span-2" : "flex min-w-0 flex-col gap-1 text-sm"}>
            <label className="flex min-w-0 flex-col gap-1">
                <span className="font-medium">{words[field]}</span>
                <Input
                    value={value[field]}
                    onChange={set(field)}
                    autoComplete={extra.autoComplete}
                    maxLength={extra.maxLength}
                    inputMode={extra.inputMode}
                    disabled={props.disabled}
                    aria-invalid={problems[field] ? true : undefined}
                    aria-describedby={problems[field] ? `invoice-${field}-problem` : undefined}
                />
            </label>
            {problems[field] ? <span id={`invoice-${field}-problem`} className="text-xs text-danger-ink">{problems[field]}</span> : null}
        </div>
    );
    return (
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            {text("name", { autoComplete: "organization", maxLength: 120, wide: true })}
            {text("taxId", { autoComplete: "off", maxLength: 32 })}
            <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span className="font-medium">{words.country}</span>
                <Select value={value.country} onValueChange={(country) => props.onChange({ ...value, country })} options={options} disabled={props.disabled} />
            </label>
            {text("address", { autoComplete: "street-address", maxLength: 200, wide: true })}
            {text("postcode", { autoComplete: "postal-code", maxLength: 16, inputMode: value.country === "ES" ? "numeric" : "text" })}
            {text("city", { autoComplete: "address-level2", maxLength: 80 })}
            {text("email", { autoComplete: "email", maxLength: 200, inputMode: "email", wide: true })}
        </div>
    );
}
