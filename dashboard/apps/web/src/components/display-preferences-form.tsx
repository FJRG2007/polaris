"use client";

/**
 * The units-and-formats form, shared by the account page and the platform
 * defaults page. Both edit the same six choices; the account version can also
 * leave a field on "Platform default", which is what keeps a user following the
 * operator's house style when it changes.
 *
 * The sample line under the form is formatted with exactly what is selected, so
 * the effect of a choice is visible before it is saved.
 *
 * An account's language is not here: it has its own card and is saved on its
 * own, since changing it redraws the whole page (see `LanguageCard`). The
 * platform page does show one (`allowLanguage`) - the deployment's default
 * language, a last resort for somebody who never chose one and whose device
 * does not say, which redraws nothing. Its words come from the `account`
 * namespace, which both pages hand down with `<Messages>`.
 */

import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useDetectedRegion } from "@/components/display-format";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Card,
    CardBody,
    CountryFlag,
    LanguageFlag,
    LocaleSelect,
    localeChoices,
    Select,
    type SelectOption
} from "@polaris/ui";
import {
    CURRENCIES,
    THEMES,
    weekdayOrder,
    weekdayNames,
    createDisplayFormat,
    AUTOMATIC_TIME_ZONE,
    AUTOMATIC_REGION,
    REGION_CODES,
    numberLocaleFor,
    displayPreferencesSchema,
    resolveDisplayPreferences,
    userDisplayPreferencesSchema,
    type Locale,
    type WeekStart,
    type DisplayPreferences,
    type UserDisplayPreferences
} from "@polaris/core";

type Translate = NamespaceTranslator<"account">;

/** The "leave it to the layer below" choice. Radix forbids an empty value. */
const INHERIT = "inherit";

/** A sample instant for the previews - a day past the 12th, so day-first and
 *  month-first read differently, and an afternoon hour so 12h and 24h do too. */
const SAMPLE = new Date(2026, 6, 31, 14, 5, 9);

/** A sample amount with a thousands group and a fraction, so every region's
 *  separators and symbol placement show ("12.345,67 €", "€12,345.67"). */
const SAMPLE_AMOUNT = 12345.67;

/**
 * Every region, named in the reader's language and sorted the way that language
 * sorts, each with the sample amount as it would be written there. Automatic
 * leads and names where it puts this reader.
 */
function regionOptions(
    t: Translate,
    locale: Locale,
    currency: string,
    detected: string
): FieldOption[] {
    let names: Intl.DisplayNames | null = null;
    try {
        names = new Intl.DisplayNames([locale], { type: "region" });
    } catch {
        names = null;
    }
    const name = (code: string) => names?.of(code) ?? code;
    const sample = (code: string) =>
        new Intl.NumberFormat(numberLocaleFor(locale, code), {
            style: "currency",
            currency
        }).format(SAMPLE_AMOUNT);
    const automatic = t("display.region.automatic", { region: name(detected) });
    return [
        {
            value: AUTOMATIC_REGION,
            label: t("display.withSample", { label: automatic, sample: sample(detected) }),
            short: automatic,
            icon: <CountryFlag code={detected} />
        },
        ...REGION_CODES.map((code) => ({ code, label: name(code) }))
            .sort((left, right) => left.label.localeCompare(right.label, locale))
            .map(({ code, label }) => ({
                value: code,
                label: t("display.withSample", { label, sample: sample(code) }),
                short: label,
                icon: <CountryFlag code={code} />
            }))
    ];
}

/**
 * Every zone this runtime knows, or the handful worth offering when it will not
 * say.
 *
 * `supportedValuesOf` is the browser's own list and is therefore never out of
 * date; the fallback is for a runtime old enough not to have it, where a short
 * list of zones is still better than a field that cannot be used. Automatic sits
 * at the top and is what almost everybody keeps.
 */
function timeZoneOptions(automatic: string): FieldOption[] {
    // Reached this way rather than called directly: it is a recent addition to
    // Intl, and a runtime without it must fall back rather than fail to render
    // the whole form.
    const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    let zones: string[] = [];
    try {
        zones = supported ? supported("timeZone") : [];
    } catch {
        zones = [];
    }
    if (zones.length === 0) {
        zones = [
            "UTC",
            "Europe/London",
            "Europe/Madrid",
            "Europe/Berlin",
            "America/New_York",
            "America/Los_Angeles"
        ];
    }
    return [
        { value: AUTOMATIC_TIME_ZONE, label: automatic, short: automatic },
        ...zones.map((zone) => ({ value: zone, label: zone.replace(/_/g, " "), short: zone }))
    ];
}

/** `short` names the choice where the example would not fit, as in the
 *  "Platform default (...)" entry. */
interface FieldOption {
    value: string;
    label: string;
    short: string;
    /** A flag, on the fields that pick a country or a language. */
    icon?: ReactNode;
}

interface FieldSpec {
    key: keyof UserDisplayPreferences;
    label: string;
    hint?: string;
    options: FieldOption[];
}

/** The keys this form owns, in the order it draws them. What decides whether a
 *  save is offered, so it is fixed rather than read off the translated fields. */
const FIELD_KEYS = [
    "theme",
    "dateOrder",
    "yearFormat",
    "clock",
    "weekStart",
    "timeZone",
    "temperature",
    "language",
    "currency",
    "region"
] as const satisfies readonly (keyof UserDisplayPreferences)[];

/** An option whose label shows an example, and whose short name is the label
 *  without it - "Day first (31/07/2026)" and "Day first". */
function sampled(value: string, short: string, sample: string, t: Translate): FieldOption {
    return { value, label: t("display.withSample", { label: short, sample }), short };
}

/**
 * The fields, in the reader's language. Built per render rather than once for the
 * module, because the words depend on the locale the page is drawn in - a
 * module-level list would be frozen in whichever language loaded it first.
 */
function buildFields(
    t: Translate,
    locale: Locale,
    partial: string,
    money: { currency: string; detected: string }
): FieldSpec[] {
    const days = weekdayNames(locale, "long");
    return [
        {
            key: "theme",
            label: t("display.theme.label"),
            hint: t("display.theme.hint"),
            options: THEMES.map((theme) => {
                const label = t(`display.theme.names.${theme.id}`);
                return {
                    value: theme.id,
                    label: t("display.theme.option", {
                        label,
                        description: t(`display.theme.descriptions.${theme.id}`)
                    }),
                    short: label
                };
            })
        },
        {
            key: "dateOrder",
            label: t("display.dateOrder.label"),
            options: [
                sampled("dmy", t("display.dateOrder.dmy"), "31/07/2026", t),
                sampled("mdy", t("display.dateOrder.mdy"), "07/31/2026", t)
            ]
        },
        {
            key: "yearFormat",
            label: t("display.yearFormat.label"),
            options: [
                sampled("yyyy", t("display.yearFormat.yyyy"), "2026", t),
                sampled("yy", t("display.yearFormat.yy"), "26", t)
            ]
        },
        {
            key: "clock",
            label: t("display.clock.label"),
            options: [
                sampled("24h", t("display.clock.24h"), "14:05", t),
                sampled("12h", t("display.clock.12h"), "2:05 PM", t)
            ]
        },
        {
            key: "weekStart",
            label: t("display.weekStart.label"),
            hint: t("display.weekStart.hint"),
            options: (["sun", "mon", "sat"] as const).map((day) => {
                // Standing alone in a list, so capitalized as a label is.
                const first = days[weekdayOrder(day)[0] as number] as string;
                const name = first.charAt(0).toLocaleUpperCase(locale) + first.slice(1);
                return { value: day, label: name, short: name };
            })
        },
        {
            key: "timeZone",
            label: t("display.timeZone.label"),
            hint: t("display.timeZone.hint"),
            options: timeZoneOptions(t("display.timeZone.automatic"))
        },
        {
            key: "temperature",
            label: t("display.temperature.label"),
            options: [
                sampled("c", t("display.temperature.c"), "C", t),
                sampled("f", t("display.temperature.f"), "F", t)
            ]
        },
        {
            key: "language",
            label: t("display.language.label"),
            hint: t("display.language.hint"),
            // Each in its own name, so it can be found by somebody who cannot
            // read the language the page is in.
            options: localeChoices(partial).map((choice) => ({
                value: choice.value,
                label: choice.note ? `${choice.label} (${choice.note})` : choice.label!,
                short: choice.label!,
                icon: <LanguageFlag tag={choice.tag} />
            }))
        },
        {
            key: "currency",
            label: t("display.currency.label"),
            options: CURRENCIES.map((entry) => ({
                value: entry.code,
                label: t("display.withSample", {
                    label: t(`display.currency.names.${entry.code}`),
                    sample: entry.code
                }),
                short: entry.code
            }))
        },
        {
            key: "region",
            label: t("display.region.label"),
            hint: t("display.region.hint"),
            options: regionOptions(t, locale, money.currency, money.detected)
        }
    ];
}

function toSelectOptions(options: FieldOption[]): SelectOption[] {
    return options.map((option) => ({
        value: option.value,
        label: option.label,
        icon: option.icon
    }));
}

/** Same keys, same values - a save is only offered when something differs. */
function same(left: UserDisplayPreferences, right: UserDisplayPreferences): boolean {
    return FIELD_KEYS.every((key) => (left[key] ?? null) === (right[key] ?? null));
}

export function DisplayPreferencesForm({
    initial,
    fallback,
    allowInherit,
    allowTheme = true,
    allowLanguage = false,
    save
}: {
    /** What is stored today. Partial when a user may inherit. */
    initial: UserDisplayPreferences;
    /** What an unset field resolves to: the platform's choices, or the built-in ones. */
    fallback: DisplayPreferences;
    allowInherit: boolean;
    /** False on an account whose instance keeps one theme for everybody. The
     *  field is left out rather than shown disabled: a control that cannot be
     *  used is a question nobody answered. */
    allowTheme?: boolean;
    /** True on the platform page only: the deployment's default language. An
     *  account's own language has its own card. */
    allowLanguage?: boolean;
    save: (values: UserDisplayPreferences) => Promise<{ error?: string }>;
}) {
    const t = useTranslations("account");
    const tc = useTranslations("common");
    const locale = useLocale();
    const [values, setValues] = useState<UserDisplayPreferences>(initial);
    const [saved, setSaved] = useState<UserDisplayPreferences>(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState(false);
    const detected = useDetectedRegion();

    const effective = useMemo(
        () => resolveDisplayPreferences(fallback, values),
        [fallback, values]
    );
    const fields = useMemo(() => {
        return buildFields(t, locale, tc("languagePicker.partial"), {
            currency: effective.currency,
            detected
        }).filter(
            (field) =>
                (allowTheme || field.key !== "theme") && (allowLanguage || field.key !== "language")
        );
    }, [t, tc, locale, allowTheme, allowLanguage, effective.currency, detected]);
    // Automatic previews as what it means for whoever is looking at the form.
    const format = useMemo(
        () =>
            createDisplayFormat(
                effective.region === AUTOMATIC_REGION
                    ? { ...effective, region: detected }
                    : effective
            ),
        [effective, detected]
    );
    const changed = !same(values, saved);
    // The schema the server checks the save against, so a value it would refuse
    // is never sent: the platform's set is complete, an account's may be partial.
    const valid = (
        allowInherit ? userDisplayPreferencesSchema : displayPreferencesSchema
    ).safeParse(values).success;

    function pick(key: keyof UserDisplayPreferences, value: string) {
        setDone(false);
        setValues((previous) => {
            const next: UserDisplayPreferences = { ...previous };
            // The value comes from the field's own option list, and the server
            // re-validates it against the schema before it is stored.
            if (value === INHERIT) delete next[key];
            else (next as Record<string, string>)[key] = value;
            return next;
        });
    }

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!valid) {
            setError(t("display.unsupportedChoice"));
            return;
        }
        setBusy(true);
        setError(null);
        setDone(false);
        const result = await save(values);
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        setSaved(values);
        setDone(true);
    }

    return (
        <Card>
            <CardBody>
                <form onSubmit={onSubmit} className="flex flex-col gap-4">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {fields.map((field) => {
                            const inherited = values[field.key] === undefined;
                            // The platform's language is the only one on this form,
                            // and it has no layer under it to inherit from.
                            if (field.key === "language" && !allowInherit) {
                                return (
                                    <label key={field.key} className="flex flex-col gap-1 text-sm">
                                        {field.label}
                                        <LocaleSelect
                                            value={String(values[field.key])}
                                            onValueChange={(value) => pick(field.key, value)}
                                            partialText={tc("languagePicker.partial")}
                                            readerLocale={locale}
                                            searchPlaceholder={tc("languagePicker.search")}
                                            emptyText={tc("languagePicker.empty")}
                                            aria-label={field.label}
                                        />
                                        {field.hint ? (
                                            <span className="text-xs text-muted-foreground">
                                                {field.hint}
                                            </span>
                                        ) : null}
                                    </label>
                                );
                            }
                            const options = allowInherit
                                ? [
                                      {
                                          value: INHERIT,
                                          label: t("display.platformDefault", {
                                              value: shortFor(field, fallback[field.key])
                                          }),
                                          // A blank flag on a list of flags, so every name starts at one place.
                                          icon: field.options.some((option) => option.icon) ? (
                                              <CountryFlag code={null} />
                                          ) : undefined
                                      },
                                      ...toSelectOptions(field.options)
                                  ]
                                : toSelectOptions(field.options);
                            return (
                                <label key={field.key} className="flex flex-col gap-1 text-sm">
                                    {field.label}
                                    <Select
                                        value={inherited ? INHERIT : String(values[field.key])}
                                        onValueChange={(value) => pick(field.key, value)}
                                        options={options}
                                        aria-label={field.label}
                                    />
                                    {field.hint ? (
                                        <span className="text-xs text-muted-foreground">
                                            {field.hint}
                                        </span>
                                    ) : null}
                                </label>
                            );
                        })}
                    </div>

                    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border border-border bg-muted/30 p-3 text-sm sm:grid-cols-4">
                        <Sample label={t("display.sample.date")} value={format.date(SAMPLE)} />
                        <Sample label={t("display.sample.time")} value={format.time(SAMPLE)} />
                        <Sample
                            label={t("display.sample.week")}
                            value={weekSample(effective.weekStart, locale, t)}
                        />
                        <Sample
                            label={t("display.sample.timeZone")}
                            value={
                                effective.timeZone === AUTOMATIC_TIME_ZONE
                                    ? t("display.sample.thisDevice")
                                    : effective.timeZone.replace(/_/g, " ")
                            }
                        />
                        <Sample
                            label={t("display.sample.temperature")}
                            value={format.temperature(21.4)}
                        />
                        <Sample
                            label={t("display.sample.amount")}
                            value={format.currency(SAMPLE_AMOUNT)}
                        />
                    </dl>

                    <div className="flex items-center justify-between gap-2">
                        {error ? <p className="text-sm text-danger">{error}</p> : null}
                        {done && !error ? (
                            <p className="text-sm text-success">{t("display.saved")}</p>
                        ) : null}
                        <Button
                            type="submit"
                            disabled={busy || !changed || !valid}
                            className="ms-auto"
                        >
                            {busy ? tc("actions.saving") : tc("actions.save")}
                        </Button>
                    </div>
                </form>
            </CardBody>
        </Card>
    );
}

/** The week as the chosen start draws it: the first day, then the last. */
function weekSample(weekStart: WeekStart, locale: Locale, t: Translate): string {
    const order = weekdayOrder(weekStart);
    const days = weekdayNames(locale, "short");
    return t("display.sample.weekRange", {
        first: days[order[0] as number] as string,
        last: days[order[6] as number] as string
    });
}

/** The short name of a value, so "Platform default" can say what it resolves to.
 *  Not every preference is a string - the text size is a number, and it belongs
 *  to another form - so the value is compared as one. */
function shortFor(field: FieldSpec, value: string | number): string {
    const key = String(value);
    return field.options.find((entry) => entry.value === key)?.short ?? key;
}

function Sample({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex flex-col">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium">{value}</dd>
        </div>
    );
}
