"use client";

/**
 * The tracker's switches set for the site here, so the tag needs only its key.
 * Each switch saves on its own, shown at once and put back if the save fails.
 * An attribute on the tag still wins for the script's own switches; the two
 * privacy ones are applied by Polaris whatever the tag says.
 */

import type { AnalyticsScope } from "./site-catalog";
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Card, CardBody, CardHeader, CardTitle, Input, Skeleton, Switch } from "@polaris/ui";
import { getTrackerOptionsAction, setTrackerOptionsAction } from "./actions";
import type { TrackerOptions } from "@/lib/analytics-tracker-options";
import { RecordingOptions } from "./recording-options";

const SWITCHES = [
    "outbound",
    "downloads",
    "forms",
    "hash",
    "vitals",
    "excludeSearch",
    "groupIds",
    "doNotTrack",
    "visitorId",
    "consentRequired",
    "storeIp",
    "deviceDetail"
] as const;

export function TrackerOptionsCard({ scope, siteId, canEdit }: { scope: AnalyticsScope; siteId: string; canEdit: boolean }) {
    const t = useTranslations("analytics");
    const [options, setOptions] = useState<TrackerOptions | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    useEffect(() => {
        let live = true;
        setOptions(null);
        setFailure(null);
        void getTrackerOptionsAction({ scopeType: scope, scopeId: siteId }).then((result) => {
            if (!live) return;
            if (result.error || !result.options) setFailure(result.error ?? null);
            else setOptions(result.options);
        });
        return () => {
            live = false;
        };
    }, [scope, siteId]);

    const change = (patch: Partial<TrackerOptions>) => {
        if (!options) return;
        const next = { ...options, ...patch };
        // Nothing to save when the values are what was loaded.
        if (JSON.stringify(next) === JSON.stringify(options)) return;
        const before = options;
        setOptions(next);
        setFailure(null);
        startTransition(async () => {
            const result = await setTrackerOptionsAction({ scopeType: scope, scopeId: siteId, options: next });
            if (result.error) {
                setOptions(before);
                setFailure(result.error);
            }
        });
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">{t("trackerOptions.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3 pt-0">
                <p className="text-sm text-muted-foreground">{t("trackerOptions.intro")}</p>
                {!options ? (
                    failure ? (
                        <p className="text-sm text-danger">{failure}</p>
                    ) : (
                        <Skeleton className="h-32 w-full" />
                    )
                ) : (
                    <>
                        <div className="grid gap-3 sm:grid-cols-2">
                            {SWITCHES.map((name) => (
                                <label key={name} className="flex min-w-0 items-start gap-2 text-sm">
                                    <Switch
                                        checked={options[name]}
                                        disabled={!canEdit || pending}
                                        aria-label={t(`trackerOptions.${name}`)}
                                        onChange={(checked) => change({ [name]: checked })}
                                    />
                                    <span className="flex min-w-0 flex-col">
                                        <span className="font-medium">{t(`trackerOptions.${name}`)}</span>
                                        <span className="text-xs text-muted-foreground">{t(`trackerOptions.${name}Hint`)}</span>
                                    </span>
                                </label>
                            ))}
                        </div>
                        <label className="flex min-w-0 items-start gap-2 text-sm">
                            <Switch
                                checked={options.placeLookup ?? scope !== "external"}
                                disabled={!canEdit || pending}
                                aria-label={t("trackerOptions.placeLookup")}
                                onChange={(placeLookup) => change({ placeLookup })}
                            />
                            <span className="flex min-w-0 flex-col">
                                <span className="font-medium">{t("trackerOptions.placeLookup")}</span>
                                <span className="text-xs text-muted-foreground">{t("trackerOptions.placeLookupHint")}</span>
                            </span>
                        </label>
                        {options.groupIds ? (
                            <IdPatterns
                                patterns={options.idPatterns}
                                disabled={!canEdit || pending}
                                onChange={(idPatterns) => change({ idPatterns })}
                            />
                        ) : null}
                        <RecordingOptions options={options} disabled={!canEdit || pending} onChange={change} />
                        {failure && <p className="text-sm text-danger">{failure}</p>}
                    </>
                )}
            </CardBody>
        </Card>
    );
}

/** Extra id patterns, one text field of comma-separated paths where `*` is the id. */
function IdPatterns({
    patterns,
    disabled,
    onChange
}: {
    patterns: string[];
    disabled: boolean;
    onChange: (patterns: string[]) => void;
}) {
    const t = useTranslations("analytics");
    const [text, setText] = useState(patterns.join(", "));
    useEffect(() => setText(patterns.join(", ")), [patterns]);
    return (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium">{t("trackerOptions.idPatterns")}</span>
            <Input
                value={text}
                disabled={disabled}
                placeholder={t("trackerOptions.idPatternsPlaceholder")}
                onChange={(event) => setText(event.target.value)}
                onBlur={() =>
                    onChange(
                        text
                            .split(",")
                            .map((part) => part.trim())
                            .filter(Boolean)
                            .slice(0, 20)
                    )
                }
            />
            <span className="text-xs text-muted-foreground">{t("trackerOptions.idPatternsHint")}</span>
        </label>
    );
}
