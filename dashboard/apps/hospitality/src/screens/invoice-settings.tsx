"use client";

/**
 * The venue's invoicing, in its settings: the legal name, tax id and address
 * every full invoice carries, the prefix of the invoice series, and how long a
 * customer may ask for one from the receipt's QR (by default until the end of
 * the month after paying, `model/invoices`). The till can always issue one.
 */

import { issuerTaxIdValid, normalizeIssuerTaxId } from "../model/business-data";
import { z } from "zod";
import { Input, Select } from "@polaris/ui";
import { useHospitalityT } from "./i18n";
import { Field } from "./menu-screen";
import { invoiceNumber, rectifyingPrefix } from "../model/invoices";

export interface InvoiceSettings {
    readonly businessName: string;
    readonly taxId: string;
    readonly address: string;
    /** Printed under the address on every ticket. */
    readonly phone: string;
    readonly email: string;
    readonly website: string;
    readonly invoicePrefix: string;
    /** Null: until the end of the month after paying; 0: never online. */
    readonly invoiceRequestDays: number | null;
}

/** The windows offered; a venue saved with another keeps it as an option. */
const WINDOWS = [7, 15, 30, 90] as const;

/** A series prefix as typed: capitals and digits, up to three. */
export function typedPrefix(text: string): string | null {
    const clean = text.trim().toUpperCase();
    return /^[A-Z0-9]{1,3}$/.test(clean) ? clean : null;
}

export function InvoiceSettingsFields(props: { value: InvoiceSettings; onChange: (next: InvoiceSettings) => void; ticketPrefix: string; country: string; savedTaxId: string }) {
    const t = useHospitalityT();
    const v = props.value;
    const set = (patch: Partial<InvoiceSettings>) => props.onChange({ ...v, ...patch });
    const prefix = typedPrefix(v.invoicePrefix);
    const clash = prefix !== null && (prefix === props.ticketPrefix || rectifyingPrefix(prefix) === props.ticketPrefix);
    const year = new Date().getFullYear();
    const days = [...WINDOWS, ...(v.invoiceRequestDays && !(WINDOWS as readonly number[]).includes(v.invoiceRequestDays) ? [v.invoiceRequestDays] : [])].sort((a, b) => a - b);
    const options = [
        { value: "default", label: t("invoice.settings.windows.default") },
        ...days.map((d) => ({ value: String(d), label: t("invoice.settings.windows.days", { count: d }) })),
        { value: "0", label: t("invoice.settings.windows.off") }
    ];
    const emailOk = contactEmailValid(v.email);
    const taxIdOk = taxIdAccepted(v.taxId, props.savedTaxId, props.country);
    const missing = !(v.businessName.trim() && v.taxId.trim() && v.address.trim());
    return (
        <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
            <legend className="mb-1 text-sm font-semibold">{t("invoice.settings.title")}</legend>
            {missing ? <p className="text-xs text-muted-foreground">{t("invoice.settings.missing")}</p> : null}
            <Field label={t("invoice.settings.legalName")}>
                <Input id="venue-legal-name" value={v.businessName} maxLength={120} autoComplete="organization" onChange={(e) => set({ businessName: e.target.value })} />
            </Field>
            <div className="grid min-w-0 grid-cols-2 gap-3">
                <Field label={t("invoice.settings.taxId")}>
                    <Input
                        id="venue-tax-id"
                        value={v.taxId}
                        maxLength={32}
                        autoComplete="off"
                        onChange={(e) => set({ taxId: e.target.value })}
                        aria-invalid={!issuerTaxIdValid(v.taxId, props.country) || undefined}
                        aria-describedby={issuerTaxIdValid(v.taxId, props.country) ? undefined : "venue-tax-id-hint"}
                    />
                </Field>
                <Field label={t("invoice.settings.prefix")}>
                    <Input
                        value={v.invoicePrefix}
                        maxLength={3}
                        autoCapitalize="characters"
                        onChange={(e) => set({ invoicePrefix: e.target.value.toUpperCase() })}
                        aria-invalid={prefix === null || clash || undefined}
                        aria-describedby="invoice-prefix-hint"
                    />
                </Field>
            </div>
            {issuerTaxIdValid(v.taxId, props.country) ? null : (
                <p id="venue-tax-id-hint" className={taxIdOk ? "text-xs text-muted-foreground" : "text-xs text-danger-ink"}>
                    {t("invoice.errors.taxId")}
                </p>
            )}
            <p id="invoice-prefix-hint" className="text-xs text-muted-foreground">
                {clash
                    ? t("invoice.samePrefix")
                    : prefix
                      ? t("invoice.settings.prefixHint", { full: invoiceNumber(prefix, year, 1), rectifying: invoiceNumber(rectifyingPrefix(prefix), year, 1) })
                      : t("invoice.errors.check")}
            </p>
            <Field label={t("invoice.settings.address")}>
                <Input id="venue-address" value={v.address} maxLength={240} autoComplete="street-address" onChange={(e) => set({ address: e.target.value })} />
            </Field>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t("invoice.settings.phone")}>
                    <Input id="venue-phone" type="tel" value={v.phone} maxLength={40} autoComplete="tel" onChange={(e) => set({ phone: e.target.value })} />
                </Field>
                <Field label={t("invoice.settings.email")}>
                    <Input
                        id="venue-email"
                        type="email"
                        value={v.email}
                        maxLength={160}
                        autoComplete="email"
                        onChange={(e) => set({ email: e.target.value })}
                        aria-invalid={!emailOk || undefined}
                        aria-describedby={emailOk ? undefined : "venue-email-hint"}
                    />
                </Field>
            </div>
            {emailOk ? null : (
                <p id="venue-email-hint" className="text-xs text-danger-ink">
                    {t("invoice.settings.badEmail")}
                </p>
            )}
            <Field label={t("invoice.settings.website")}>
                <Input id="venue-website" type="url" value={v.website} maxLength={200} autoComplete="url" onChange={(e) => set({ website: e.target.value })} />
            </Field>
            <Field label={t("invoice.settings.window")}>
                <Select
                    value={v.invoiceRequestDays === null ? "default" : String(v.invoiceRequestDays)}
                    onValueChange={(value) => set({ invoiceRequestDays: value === "default" ? null : Number(value) })}
                    options={options}
                />
            </Field>
            <p className="text-xs text-muted-foreground">{t("invoice.settings.windowHint")}</p>
        </fieldset>
    );
}

/** The contact email as stored: trimmed and lowercased. */
export function contactEmail(text: string): string {
    return text.trim().toLowerCase();
}

/** Empty, or an address the server will take. */
export function contactEmailValid(text: string): boolean {
    const clean = contactEmail(text);
    return clean === "" || z.string().email().safeParse(clean).success;
}

/** Whether the invoicing fields can be saved as they stand. */
/** A tax id the server will take: a valid one, or the stored one left as it was. */
function taxIdAccepted(typed: string, saved: string, country: string): boolean {
    return issuerTaxIdValid(typed, country) || normalizeIssuerTaxId(typed, country) === normalizeIssuerTaxId(saved, country);
}

export function invoiceSettingsReady(value: InvoiceSettings, ticketPrefix: string, country = "", savedTaxId = ""): boolean {
    if (!taxIdAccepted(value.taxId, savedTaxId, country)) return false;
    if (!contactEmailValid(value.email)) return false;
    const prefix = typedPrefix(value.invoicePrefix);
    return prefix !== null && prefix !== ticketPrefix && rectifyingPrefix(prefix) !== ticketPrefix;
}
