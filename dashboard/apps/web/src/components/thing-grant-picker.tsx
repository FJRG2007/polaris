"use client";

/**
 * Finding one thing by name and choosing what somebody may do with it - the
 * step a member's sheet uses to hand them something, and an invitation's
 * preset uses to hand it over on arrival. The search is the caller's (an
 * organization's things, or the ones no organization owns), and so is what
 * happens once a thing and a capability are picked.
 */

import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Input, Select, cn, settingType } from "@polaris/ui";

/** One thing the search found, with the capabilities it can be shared as. */
export interface PickableThing {
    readonly subject: string;
    readonly subjectId: string;
    readonly name: string;
    readonly kind: string;
    readonly capabilities: readonly { value: string; label: string }[];
}

export interface ThingGrantPickerWords {
    readonly searchLabel: string;
    readonly searchPlaceholder: string;
    readonly searchHint: string;
    readonly noMatch: string;
    readonly give: string;
    readonly back: string;
    readonly cancel: string;
    readonly failed: string;
    readonly capabilityFor: (what: string) => string;
}

export function ThingGrantPicker({
    search,
    onGive,
    onCancel,
    exclude,
    words: given
}: {
    search: (term: string) => Promise<{ things?: readonly PickableThing[]; error?: string }>;
    /** Resolves true when the pick was taken, which closes the picker. */
    onGive: (thing: PickableThing, capability: string) => Promise<boolean> | boolean;
    onCancel: () => void;
    /** The caller's own words; the shared ones otherwise. */
    words?: ThingGrantPickerWords;
    /** `subject:subjectId` of things already chosen, left out of the results. */
    exclude?: ReadonlySet<string>;
}) {
    const t = useTranslations("common");
    const words = useMemo(
        (): ThingGrantPickerWords =>
            given ?? {
                searchLabel: t("invitePreset.picker.searchLabel"),
                searchPlaceholder: t("invitePreset.picker.searchPlaceholder"),
                searchHint: t("invitePreset.picker.searchHint"),
                noMatch: t("invitePreset.picker.noMatch"),
                give: t("invitePreset.picker.add"),
                back: t("invitePreset.picker.back"),
                cancel: t("invitePreset.picker.cancel"),
                failed: t("invitePreset.picker.failed"),
                capabilityFor: (what: string) => t("invitePreset.picker.capabilityFor", { what })
            },
        [given, t]
    );
    const [query, setQuery] = useState("");
    const [things, setThings] = useState<readonly PickableThing[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [picked, setPicked] = useState<PickableThing | null>(null);
    const [capability, setCapability] = useState("");
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        const term = query.trim();
        if (term.length < 2) {
            setThings(null);
            return;
        }
        let live = true;
        const timer = setTimeout(() => {
            void search(term)
                .catch(() => ({ error: words.failed, things: undefined }))
                .then((result) => {
                    if (!live) return;
                    if (result.error) setError(result.error);
                    else {
                        setError(null);
                        setThings(result.things ?? []);
                    }
                });
        }, 250);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [query, search, words.failed]);

    const pick = (thing: PickableThing) => {
        setPicked(thing);
        setCapability(thing.capabilities[0]?.value ?? "");
    };

    const give = async () => {
        if (!picked || !capability) return;
        setSaving(true);
        const taken = await onGive(picked, capability);
        setSaving(false);
        if (taken) setPicked(null);
    };

    const shown = things?.filter((thing) => !exclude?.has(`${thing.subject}:${thing.subjectId}`)) ?? null;

    return (
        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
            {picked ? (
                <div className="flex flex-wrap items-center gap-2">
                    <span className="flex min-w-0 flex-[1_1_12rem] flex-col">
                        <span className={cn(settingType.body, "truncate")} title={picked.name}>
                            {picked.name}
                        </span>
                        <span className={cn(settingType.hint, "truncate")}>{picked.kind}</span>
                    </span>
                    <Select
                        value={capability}
                        options={picked.capabilities.map((one) => ({ value: one.value, label: one.label }))}
                        aria-label={words.capabilityFor(picked.name)}
                        className={cn(settingType.body, "h-8 w-40")}
                        onValueChange={setCapability}
                    />
                    <Button size="sm" disabled={saving || !capability} onClick={() => void give()}>
                        {words.give}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={saving} onClick={() => setPicked(null)}>
                        {words.back}
                    </Button>
                </div>
            ) : (
                <>
                    <label className="flex flex-col gap-1">
                        <span className={settingType.hint}>{words.searchLabel}</span>
                        <span className="relative flex items-center">
                            <Search aria-hidden className="pointer-events-none absolute start-2 size-4 text-muted-foreground" />
                            <Input
                                autoFocus
                                value={query}
                                maxLength={100}
                                placeholder={words.searchPlaceholder}
                                className="ps-8"
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        </span>
                    </label>
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : shown === null ? (
                        <p className={settingType.hint}>{words.searchHint}</p>
                    ) : shown.length === 0 ? (
                        <p className={settingType.hint}>{words.noMatch}</p>
                    ) : (
                        <ul className="flex max-h-60 flex-col overflow-y-auto overscroll-contain">
                            {shown.map((thing) => (
                                <li key={`${thing.subject}:${thing.subjectId}`}>
                                    <button
                                        type="button"
                                        className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start hover:bg-muted"
                                        onClick={() => pick(thing)}
                                    >
                                        <span className={cn(settingType.body, "min-w-0 flex-1 truncate")} title={thing.name}>
                                            {thing.name}
                                        </span>
                                        <span className={cn(settingType.hint, "shrink-0")}>{thing.kind}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    <div>
                        <Button size="sm" variant="ghost" onClick={onCancel}>
                            {words.cancel}
                        </Button>
                    </div>
                </>
            )}
        </div>
    );
}
