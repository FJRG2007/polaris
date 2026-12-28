"use client";

/**
 * A venue's settings: its name and ticket footer, country, currency, tax
 * classes and their rates, whether menu prices include the tax, and cash
 * rounding. Picking a country fills everything from its preset; every field
 * stays editable after. Also
 * the venue's own ways to pay and its tipping, its invoicing, and its digital menu by QR.
 * Its contact details and logo print on every receipt; the logo is turned into
 * printer dots here, where the browser can decode it, and saved with the venue.
 * Drawn as a dialog (the menu's "...") or as the Settings pages of the rail.
 */

import { normalizeIssuerTaxId } from "../model/business-data";
import { ExtrasPanel } from "./extras-panel";
import { Fragment, useState, type ReactNode } from "react";
import type { MenuView, VenueView } from "../lib/catalog";
import { useDetectedCountry, useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { FormDialog, Field } from "./menu-screen";
import { TOUCH, TOUCH_TALL } from "./touch";
import { Plus, X } from "lucide-react";
import {
    Button,
    FloatingSaveBar,
    Input,
    Select,
    Switch,
    Textarea,
    cn,
    useToast
} from "@polaris/ui";
import { LIMIT_ROLES, type LimitRole } from "../model/discount-limits";
import { saveVenueAction } from "../actions/catalog";
import { announceVenueSaved } from "./venue-events";
import { CurrencyField, TaxPlaceFields } from "./place-fields";
import { ManagersPanel } from "./managers-panel";
import { ViewPrefsFields } from "./view-menu";
import { StaffPanel } from "./staff-panel";
import { STAFF_MODES, type StaffMode } from "../model/staff-mode";
import { PrintersPanel } from "./printers-panel";
import { KitchenSplitPanel } from "./kitchen-split-panel";
import { TicketTemplatesPanel } from "./ticket-templates-panel";
import { CashDrawerPanel } from "./cash-drawer-panel";
import { CustomerScreenPanel } from "./customer-screen-panel";
import { ServicePanel } from "./service-settings";
import { RoomsPanel } from "./rooms-settings";
import { PictureField } from "./picture-field";
import {
    LOGO_PAPERS,
    ditherToRaster,
    grayOf,
    logoSize,
    type LogoRasters
} from "../model/logo-raster";
import {
    InvoiceSettingsFields,
    contactEmail,
    invoiceSettingsReady,
    typedPrefix,
    type InvoiceSettings
} from "./invoice-settings";
import { MenuLinkPanel } from "./menu-link-panel";
import { BookingLinkPanel } from "./booking-link-panel";
import { SelfOrderPanel } from "./self-order-settings";
import { TendersEditor, TipPoolEditor, TipsEditor } from "./payment-settings";
import { readTipPool, type TipPool } from "../model/tip-pool";
import { tendersProblem, typedPercents, type Tender } from "../model/tenders";
import {
    PRESET_COUNTRIES,
    TAX_CLASSES,
    presetFor,
    type TaxClass,
    type TaxRates
} from "../model/tax-presets";
import { FOOTER_LINES, FOOTER_MAX, footerFits, normalFooter } from "../model/schemas";
import { SETTINGS_PAGES, type SettingsPage } from "../model/settings-sections";
import { GiftCardsPanel } from "./gift-cards-panel";
import { PosImportPanel } from "./pos-import-panel";

const ROUNDING = [0, 5, 10, 50, 100] as const;

/** A stored logo in printer dots for every paper width, drawn from the picture itself. */
async function rasterizeLogo(url: string): Promise<LogoRasters> {
    const image = new Image();
    image.src = url;
    await image.decode();
    const entries = LOGO_PAPERS.map((paper) => {
        const { width, height } = logoSize(image.naturalWidth, image.naturalHeight, paper);
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("canvas");
        context.drawImage(image, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height).data;
        return [paper, ditherToRaster(grayOf(pixels, width, height), width, height)] as const;
    });
    return Object.fromEntries(entries) as LogoRasters;
}

/** The dialog's order, all pages at once. */
const DIALOG_ORDER: readonly SettingsPage[] = [
    "device",
    "venue",
    "taxes",
    "service",
    "payments",
    "invoicing",
    "staff",
    "printers",
    "guests"
];
/** The pages with fields that Save sends; the others save on their own (printers, links) or apply at once (this device). */
const SAVED_PAGES: ReadonlySet<SettingsPage> = new Set([
    "venue",
    "taxes",
    "service",
    "payments",
    "invoicing",
    "staff"
]);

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

export function VenueSettingsDialog(props: {
    venue: VenueView;
    assignOrg?: AssignOrg;
    onClose: () => void;
    onSaved: () => void;
}) {
    return <VenueSettings venue={props.venue} assignOrg={props.assignOrg} onClose={props.onClose} onSaved={props.onSaved} />;
}

/**
 * The same settings as pages, one per part with the list of pages beside them:
 * the rail's Settings entry opens them without the menu's "...". What is typed
 * on one page is kept while another is open, and Save sends it all.
 */
export function VenueSettingsPage(props: {
    venue: VenueView;
    assignOrg?: AssignOrg;
    onSaved: () => void;
    page?: SettingsPage;
}) {
    return (
        <VenueSettings
            venue={props.venue}
            assignOrg={props.assignOrg}
            onSaved={props.onSaved}
            page={props.page ?? SETTINGS_PAGES[0]}
        />
    );
}

/** The "belongs to" choice for no organization (an option's value cannot be empty). */
const NO_ORG = "none";

/** The open organization a manager of its venues may assign this one to (MenuView.assignOrg). */
type AssignOrg = MenuView["assignOrg"];

function VenueSettings(props: {
    venue: VenueView;
    assignOrg?: AssignOrg;
    onSaved: () => void;
    onClose?: () => void;
    page?: SettingsPage;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const v = props.venue;
    const detected = useDetectedCountry();
    const [name, setName] = useState(v.name);
    const [orgId, setOrgId] = useState<string | null>(v.orgId ?? null);
    // Only a manager of the open organization's venues is offered the choice; a venue already in it is listed only there.
    const assignOrg = props.assignOrg ?? null;
    const [footer, setFooter] = useState(v.footer);
    // A copy from an older server has no logo: the field is not shown and Save leaves the stored one alone.
    const logoKnown = typeof v.logo === "string";
    const [logo, setLogo] = useState(v.logo ?? "");
    const [logoRaster, setLogoRaster] = useState<LogoRasters | null>(null);
    const [drawing, setDrawing] = useState(false);
    const pickLogo = (url: string) => {
        setLogo(url);
        setLogoRaster(null);
        if (!url) return;
        setDrawing(true);
        rasterizeLogo(url)
            .then(setLogoRaster)
            .catch(() => {
                setLogo(v.logo ?? "");
                toast.show({ title: t("errors.saveFailed"), body: t("venue.logoFailed") });
            })
            .finally(() => setDrawing(false));
    };
    const footerText = normalFooter(footer);
    const footerOk = footerFits(footerText);
    const [country, setCountry] = useState(v.country || detected);
    const [currency, setCurrency] = useState(v.currency);
    const [included, setIncluded] = useState(v.pricesIncludeTax);
    const [rounding, setRounding] = useState(v.cashRoundingCents);
    const [voidReasons, setVoidReasons] = useState<string[]>(v.voidReasons);
    const [compReasons, setCompReasons] = useState<string[]>(v.compReasons);
    const [staffMode, setStaffMode] = useState<StaffMode>(v.staffMode);
    const [caps, setCaps] = useState<Record<LimitRole, string>>(
        () =>
            Object.fromEntries(
                LIMIT_ROLES.map((r) => [
                    r,
                    v.discountLimits[r] ? rateText(v.discountLimits[r]) : ""
                ])
            ) as Record<LimitRole, string>
    );
    // A venue drawn from what an older server sent has no payment settings: they are neither shown nor saved,
    // so a save from it never switches off the tips the venue has.
    const payments =
        Array.isArray(v.tenders) &&
        typeof v.tipsEnabled === "boolean" &&
        Array.isArray(v.tipPercents);
    const [tenders, setTenders] = useState<Tender[]>(payments ? v.tenders : []);
    const [savedTenders] = useState<ReadonlySet<string>>(() => new Set(tenders.map((x) => x.id)));
    const [tipsEnabled, setTipsEnabled] = useState(payments && v.tipsEnabled);
    const [tipText, setTipText] = useState(payments ? v.tipPercents.join(", ") : "");
    const tipPercents = typedPercents(tipText);
    // A copy from before pools were a setting has none: not pooled, as the venue was.
    const [tipPool, setTipPool] = useState<TipPool | null>(() => readTipPool(v.tipPool));
    // A venue drawn from what an older server sent has no invoice series: it is neither shown as changed nor saved.
    const invoicing = typeof v.invoicePrefix === "string";
    const [invoice, setInvoice] = useState<InvoiceSettings>(() => ({
        businessName: v.businessName,
        taxId: v.taxId,
        address: v.address,
        phone: v.phone ?? "",
        email: v.email ?? "",
        website: v.website ?? "",
        invoicePrefix: v.invoicePrefix ?? "F",
        invoiceRequestDays: v.invoiceRequestDays ?? null
    }));
    const start: TaxRates = v.taxRates ?? (v.country ? {} : presetFor(v.country || detected).rates);
    const [rates, setRates] = useState<Record<TaxClass, string>>(
        () =>
            Object.fromEntries(TAX_CLASSES.map((c) => [c, rateText(start[c])])) as Record<
                TaxClass,
                string
            >
    );

    const pickCountry = (code: string) => {
        setCountry(code);
        const preset = presetFor(code);
        if (preset.currency) setCurrency(preset.currency);
        setIncluded(preset.pricesIncludeTax);
        setRounding(preset.cashRoundingCents);
        setRates(
            Object.fromEntries(TAX_CLASSES.map((c) => [c, rateText(preset.rates[c])])) as Record<
                TaxClass,
                string
            >
        );
    };

    const parsed = TAX_CLASSES.map((c) => [c, rates[c], typedRate(rates[c])] as const);
    const badRate = parsed.some(([, text, bp]) => text.trim() !== "" && bp === null);
    const capped = LIMIT_ROLES.map(
        (r) => [r, caps[r], caps[r].trim() === "" ? 0 : typedRate(caps[r])] as const
    );
    const badCap = capped.some(([, , bp]) => bp === null);
    const ready =
        name.trim() !== "" &&
        footerOk &&
        /^[A-Za-z]{3}$/.test(currency.trim()) &&
        !badRate &&
        !badCap &&
        !drawing &&
        tendersProblem(tenders) === null &&
        (!tipsEnabled || (tipPercents !== null && tipPool !== null)) &&
        (!invoicing || invoiceSettingsReady(invoice, v.ticketPrefix, country, v.taxId));
    const known = (PRESET_COUNTRIES as readonly string[]).includes(country);

    // What Save sends, built once: the page compares it with what was last saved.
    const body = {
        id: v.id,
        name: name.trim(),
        businessName: invoice.businessName.trim(),
        taxId: normalizeIssuerTaxId(invoice.taxId, country),
        address: invoice.address.trim(),
        // Sent only when the server gave them, so a cached copy never wipes what is stored.
        ...(typeof v.phone === "string" ? { phone: invoice.phone.trim() } : {}),
        ...(typeof v.email === "string" ? { email: contactEmail(invoice.email) } : {}),
        ...(typeof v.website === "string" ? { website: invoice.website.trim() } : {}),
        // Only a changed logo is sent, with its dots: the stored ones stay with the logo they were made from.
        ...(logoKnown && logo !== v.logo ? { logo, logoRaster } : {}),
        footer: footerText,
        ticketPrefix: v.ticketPrefix,
        ...(orgId !== (v.orgId ?? null) ? { orgId } : {}),
        ...(invoicing
            ? {
                  invoicePrefix: typedPrefix(invoice.invoicePrefix) ?? "F",
                  invoiceRequestDays: invoice.invoiceRequestDays
              }
            : {}),
        currency: currency.trim().toUpperCase(),
        country,
        pricesIncludeTax: included,
        cashRoundingCents: rounding,
        voidReasons,
        compReasons,
        staffMode,
        discountLimits: Object.fromEntries(capped.map(([r, , bp]) => [r, bp ?? 0])),
        ...(payments
            ? {
                  tenders: tenders.map((x) => ({ ...x, name: x.name.trim() })),
                  tipsEnabled,
                  // Tips off and the field left half typed: the venue keeps the ones it had.
                  tipPercents: tipPercents ?? v.tipPercents,
                  ...(tipPool ? { tipPool } : {})
              }
            : {}),
        taxRates: Object.fromEntries(parsed.flatMap(([c, , bp]) => (bp === null ? [] : [[c, bp]])))
    };
    const submit = () =>
        unwrap(() => saveVenueAction(body), t("errors.saveFailed")).then(() => {
            // The app bar's venue picker names it the new way at once (BUG-0331).
            announceVenueSaved({ id: v.id, name: body.name });
            props.onSaved();
        });

    // One part per settings page; the dialog draws them all, the page the one it is on.
    const parts: Record<SettingsPage, ReactNode> = {
        venue: (
            <>
                <fieldset className="flex min-w-0 flex-col gap-3">
                    <legend className="mb-1 text-sm font-semibold">{t("venue.ticket")}</legend>
                    <Field label={`${t("venue.name")} *`}>
                        <Input
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            maxLength={80}
                            required
                            aria-describedby="venue-name-hint"
                        />
                        <span id="venue-name-hint" className="text-xs text-muted-foreground">
                            {t("venue.nameHint")}
                        </span>
                    </Field>
                    {assignOrg ? (
                        <Field label={t("venues.belongsTo")}>
                            <Select
                                value={orgId ?? NO_ORG}
                                onValueChange={(value) => setOrgId(value === NO_ORG ? null : value)}
                                options={[
                                    { value: NO_ORG, label: t("venues.noOrg") },
                                    { value: assignOrg.id, label: assignOrg.name || assignOrg.id }
                                ]}
                            />
                        </Field>
                    ) : null}
                    {logoKnown ? (
                        <div className="flex min-w-0 flex-col gap-1 text-sm" role="group" aria-labelledby="venue-logo-label" aria-describedby="venue-logo-hint" aria-busy={drawing}>
                            <span id="venue-logo-label" className="font-medium">
                                {t("venue.logo")}
                            </span>
                            <PictureField id="venue-logo" value={logo} onChange={pickLogo} query={name} fit="contain" />
                            <span id="venue-logo-hint" className="text-xs text-muted-foreground">
                                {t("venue.logoHint")}
                            </span>
                        </div>
                    ) : null}
                    <Field label={t("venue.footer")}>
                        <Textarea
                            value={footer}
                            onChange={(e) => setFooter(e.target.value)}
                            maxLength={FOOTER_MAX}
                            rows={3}
                            placeholder={t("venue.footerPlaceholder")}
                            aria-invalid={!footerOk}
                            aria-describedby="venue-footer-hint"
                        />
                        <span
                            id="venue-footer-hint"
                            className={cn(
                                "flex min-w-0 justify-between gap-2 text-xs",
                                footerOk ? "text-muted-foreground" : "text-danger"
                            )}
                        >
                            <span className="min-w-0">
                                {footerOk
                                    ? t("venue.footerHint", { lines: FOOTER_LINES })
                                    : t("venue.footerTooLong", {
                                          lines: FOOTER_LINES,
                                          max: FOOTER_MAX
                                      })}
                            </span>
                            <span className="shrink-0 tabular-nums">
                                {footerText.length}/{FOOTER_MAX}
                            </span>
                        </span>
                    </Field>
                </fieldset>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <TaxPlaceFields value={country} onChange={pickCountry} />
                    <CurrencyField value={currency} onChange={setCurrency} required />
                </div>
                {!known ? (
                    <p className="text-sm text-muted-foreground">{t("venue.noPreset")}</p>
                ) : null}
            </>
        ),
        device: (
            <>
                <fieldset className="flex min-w-0 flex-col gap-2 border-b pb-4">
                    <legend className="mb-2 text-sm font-semibold">{t("view.title")}</legend>
                    <ViewPrefsFields />
                </fieldset>
            </>
        ),
        taxes: (
            <>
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
                                <span
                                    id={`rate-${c}`}
                                    className="truncate text-xs text-muted-foreground"
                                >
                                    {bp === null
                                        ? text.trim() === ""
                                            ? t("venue.unused")
                                            : t("venue.badRate")
                                        : format.rate(bp)}
                                </span>
                            </Field>
                        ))}
                    </div>
                </fieldset>
                <label
                    className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}
                >
                    <span className="min-w-0">
                        <span className="block font-medium">{t("venue.included")}</span>
                        <span className="block text-muted-foreground">
                            {included ? t("venue.includedOn") : t("venue.includedOff")}
                        </span>
                    </span>
                    <Switch
                        checked={included}
                        onChange={setIncluded}
                        aria-label={t("venue.included")}
                    />
                </label>
                <Field label={t("venue.rounding")}>
                    <Select
                        value={String(rounding)}
                        onValueChange={(value) => setRounding(Number(value))}
                        options={ROUNDING.map((step) => ({
                            value: String(step),
                            label:
                                step === 0
                                    ? t("venue.roundNone")
                                    : t("venue.roundTo", {
                                          amount: format.money(
                                              step,
                                              currency.length === 3 ? currency : "EUR"
                                          )
                                      })
                        }))}
                    />
                </Field>
            </>
        ),
        service: (
            <>
                <ReasonsEditor
                    label={t("reasons.voidList")}
                    value={voidReasons}
                    onChange={setVoidReasons}
                />
                <ReasonsEditor
                    label={t("reasons.compList")}
                    value={compReasons}
                    onChange={setCompReasons}
                />
                <fieldset className="flex flex-col gap-2">
                    <legend className="text-sm font-medium">{t("limits.title")}</legend>
                    <p className="text-xs text-muted-foreground">{t("limits.hint")}</p>
                    <div className="grid grid-cols-3 gap-3">
                        {capped.map(([r, text, bp]) => (
                            <Field key={r} label={t(`limits.roles.${r}`)}>
                                <Input
                                    value={text}
                                    onChange={(e) => setCaps({ ...caps, [r]: e.target.value })}
                                    inputMode="decimal"
                                    placeholder="0"
                                    aria-invalid={bp === null}
                                    aria-describedby={`cap-${r}`}
                                />
                                <span
                                    id={`cap-${r}`}
                                    className="truncate text-xs text-muted-foreground"
                                >
                                    {bp === null
                                        ? t("venue.badRate")
                                        : bp === 0
                                          ? t("limits.none")
                                          : format.rate(bp)}
                                </span>
                            </Field>
                        ))}
                    </div>
                </fieldset>
            </>
        ),
        payments: (
            <>
                {payments ? (
                    <>
                        <TendersEditor value={tenders} saved={savedTenders} onChange={setTenders} />
                        <TipsEditor
                            enabled={tipsEnabled}
                            percents={tipText}
                            valid={tipPercents !== null}
                            onEnabled={setTipsEnabled}
                            onPercents={setTipText}
                        />
                        {tipsEnabled ? (
                            <TipPoolEditor
                                value={tipPool ?? readTipPool(v.tipPool)}
                                onChange={setTipPool}
                            />
                        ) : null}
                    </>
                ) : null}
                {/* Saves on its own, switch by switch: outside the page's Save. */}
                <CashDrawerPanel venueId={v.id} />
                <CustomerScreenPanel venueId={v.id} />
            </>
        ),
        invoicing: (
            <>
                <InvoiceSettingsFields
                    country={country}
                    savedTaxId={v.taxId}
                    value={invoice}
                    onChange={setInvoice}
                    ticketPrefix={v.ticketPrefix}
                />
            </>
        ),
        staff: (
            <>
                <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
                    <legend className="mb-1 text-sm font-semibold">{t("staff.modeTitle")}</legend>
                    <Field label={t("staff.mode")}>
                        <Select
                            value={staffMode}
                            onValueChange={(m) => setStaffMode(m as StaffMode)}
                            options={STAFF_MODES.map((m) => ({
                                value: m,
                                label: t(`staff.modes.${m}`)
                            }))}
                        />
                    </Field>
                    <p className="text-xs text-muted-foreground">
                        {t(`staff.modeHints.${staffMode}`)}
                    </p>
                    {staffMode !== "none" ? <StaffPanel venueId={v.id} mode={staffMode} /> : null}
                </fieldset>
                <ManagersPanel venueId={v.id} />
            </>
        ),
        // Steps and stations save on their own (switch by switch, station by station): no Save, and not in the dialog, whose station editor would stack a second dialog.
        stations: <ServicePanel venueId={v.id} />,
        // Shared option groups and sold-out options save on their own, item by item.
        extras: <ExtrasPanel venueId={v.id} />,
        // Rooms save switch by switch and open a move dialog of their own: a page, not part of the dialog.
        rooms: <RoomsPanel venueId={v.id} venueName={v.name} />,
        printers: (
            <>
                <PrintersPanel venueId={v.id} />
                <KitchenSplitPanel venueId={v.id} />
                <TicketTemplatesPanel venueId={v.id} />
            </>
        ),
        gifts: <GiftCardsPanel venueId={v.id} venueName={v.name} currency={v.currency} />,
        import: <PosImportPanel venueId={v.id} currency={v.currency} />,
        guests: (
            <>
                <MenuLinkPanel venueId={v.id} venueName={v.name} />
                <SelfOrderPanel venueId={v.id} venueName={v.name} />
                <BookingLinkPanel venueId={v.id} venueName={v.name} />
            </>
        )
    };
    // The dialog keeps its order: this device's view first, it is what a bar owner opens settings looking for.
    const fields = DIALOG_ORDER.map((page) => <Fragment key={page}>{parts[page]}</Fragment>);

    return props.onClose ? (
        <FormDialog
            title={t("venue.settings")}
            ready={ready}
            onClose={props.onClose}
            submit={submit}
        >
            {fields}
        </FormDialog>
    ) : (
        // The list of pages is Polaris' rail while Settings is open (the manifest's `subapps`), not a second one here.
        <SettingsForm
            ready={ready}
            body={body}
            submit={submit}
            saves={SAVED_PAGES.has(props.page ?? SETTINGS_PAGES[0])}
        >
            {parts[props.page ?? SETTINGS_PAGES[0]]}
        </SettingsForm>
    );
}

/**
 * The settings page's frame: the fields, and Save pinned under them, usable
 * once something differs from what was last saved (the panels inside save on
 * their own and are not part of it). A page with nothing Save sends shows Save
 * only while another page has a change waiting.
 */
function SettingsForm(props: {
    ready: boolean;
    body: object;
    submit: () => Promise<unknown>;
    saves: boolean;
    children: ReactNode;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const current = JSON.stringify(props.body);
    const [saved, setSaved] = useState(current);
    const [pending, setPending] = useState(false);
    const changed = current !== saved;
    const can = props.ready && changed && !pending;
    return (
        <form
            className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-3 px-4 pt-6 sm:px-6"
            onSubmit={(event) => {
                event.preventDefault();
                if (!can) return;
                setPending(true);
                props
                    .submit()
                    .then(() => {
                        setSaved(current);
                        toast.show({ title: t("venue.saved") });
                    })
                    .catch((caught: Error) =>
                        toast.show({ title: t("errors.saveFailed"), body: caught.message })
                    )
                    .finally(() => setPending(false));
            }}
        >
            {props.children}
            {props.saves || changed ? (
                <FloatingSaveBar>
                    <Button
                        type="submit"
                        data-primary-action
                        className={cn(TOUCH, !can && "opacity-60")}
                        aria-disabled={!can}
                    >
                        {t("actions.save")}
                    </Button>
                </FloatingSaveBar>
            ) : null}
        </form>
    );
}

/**
 * The venue's own reasons to void or to comp, one tap each on those dialogs.
 * Empty: the built-in ones are offered.
 */
function ReasonsEditor(props: {
    label: string;
    value: string[];
    onChange: (value: string[]) => void;
}) {
    const t = useHospitalityT();
    const [draft, setDraft] = useState("");
    const text = draft.trim();
    const canAdd =
        text !== "" &&
        props.value.length < 12 &&
        !props.value.some((r) => r.toLowerCase() === text.toLowerCase());
    const add = () => {
        if (!canAdd) return;
        props.onChange([...props.value, text]);
        setDraft("");
    };
    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-medium">{props.label}</legend>
            {props.value.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("reasons.builtIn")}</p>
            ) : null}
            <div className="flex min-w-0 flex-wrap gap-2">
                {props.value.map((r) => (
                    <span
                        key={r}
                        className="flex min-w-0 max-w-full items-center gap-1 rounded-full border ps-3 text-sm"
                    >
                        <span className="min-w-0 truncate" title={r}>
                            {r}
                        </span>
                        <Button
                            type="button"
                            className={TOUCH}
                            variant="ghost"
                            size="icon"
                            aria-label={t("reasons.remove", { reason: r })}
                            onClick={() => props.onChange(props.value.filter((x) => x !== r))}
                        >
                            <X aria-hidden />
                        </Button>
                    </span>
                ))}
            </div>
            <div className="flex min-w-0 gap-2">
                <Input
                    value={draft}
                    maxLength={60}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") {
                            e.preventDefault();
                            add();
                        }
                    }}
                    placeholder={t("reasons.new")}
                    aria-label={t("reasons.new")}
                />
                <Button
                    type="button"
                    className={cn("shrink-0", TOUCH)}
                    variant="outline"
                    disabled={!canAdd}
                    aria-disabled={!canAdd}
                    onClick={add}
                >
                    <Plus aria-hidden /> {t("managers.add")}
                </Button>
            </div>
        </fieldset>
    );
}
