"use client";

/**
 * One visitor: who they are, what the site knows about them, the devices they
 * used, their visits and what they did. Everything the page shows comes from one
 * read that is kept for the next visit to draw at once and read again behind it;
 * only the regions still waiting show a skeleton shaped like them.
 *
 * What is known about somebody can be edited here by anybody who may edit the
 * site, and the whole record can be exported.
 */

import Link from "next/link";
import { SessionAvatar } from "../sessions-panel";
import type { AnalyticsScope } from "../site-catalog";
import { useCallback, useEffect, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { ArrowLeft, Download, Plus, Trash2 } from "lucide-react";
import { issueHref } from "../../telemetry/paths";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { VisitorError } from "@/lib/analytics-visitor-errors";
import type { VisitorProfile } from "@/lib/analytics-visitor-reads";
import {
    editVisitorTraitsAction,
    getVisitorAction,
    listMergesAction,
    unmergeVisitorAction
} from "./actions";
import type { MergeEntry } from "@/lib/analytics-visitor-merge";
import { ClientMark } from "../client-mark";
import { money } from "../analytics-format";
import { visitorName } from "./visitor-name";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    CountryFlag,
    flagKey,
    Input,
    Skeleton
} from "@polaris/ui";

/** Profiles opened this session, so going back to one draws it before it is read again. */
const kept = new Map<string, VisitorProfile>();
const keptErrors = new Map<string, readonly VisitorError[] | null>();

type Trait = string | number | boolean;

/** A typed value as the trait it means: `true`, `false` and numbers keep their type. */
function readTraitValue(raw: string): Trait {
    const text = raw.trim();
    if (text === "true") return true;
    if (text === "false") return false;
    return text !== "" && Number.isFinite(Number(text)) && String(Number(text)) === text
        ? Number(text)
        : raw;
}

export function VisitorProfileView({
    scope,
    siteId,
    visitorId
}: {
    scope: AnalyticsScope;
    siteId: string;
    visitorId: string;
}) {
    const t = useTranslations("analytics");
    const key = `${scope}:${siteId}:${visitorId}`;
    const [profile, setProfile] = useState<VisitorProfile | null>(() => kept.get(key) ?? null);
    const [errors, setErrors] = useState(() => keptErrors.get(key) ?? null);
    const [canEdit, setCanEdit] = useState(false);
    const [canExport, setCanExport] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const site = `scope=${scope}&id=${encodeURIComponent(siteId)}`;

    const load = useCallback(() => {
        let live = true;
        void getVisitorAction({ scopeType: scope, scopeId: siteId, visitorId }).then((result) => {
            if (!live) return;
            if (result.data) {
                kept.set(key, result.data);
                keptErrors.set(key, result.errors ?? null);
                setProfile(result.data);
                setErrors(result.errors ?? null);
                setCanEdit(result.canEdit === true);
                setCanExport(result.canExport === true);
                setError(null);
            } else if (!kept.has(key)) {
                setError(result.error ?? t("visitors.failed"));
            }
        });
        return () => {
            live = false;
        };
    }, [scope, siteId, visitorId, key, t]);

    useEffect(() => load(), [load]);

    const name = profile ? (visitorName(profile) ?? t("visitors.anonymous")) : "";

    return (
        <div className="flex min-w-0 flex-col gap-4 p-4">
            <Link
                href={`/analytics/visitors?${site}`}
                className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:underline"
            >
                <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden />
                {t("visitors.title")}
            </Link>

            {error ? (
                <Card>
                    <CardBody className="flex flex-col items-start gap-2">
                        <p className="text-sm text-danger">{error}</p>
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                                setError(null);
                                load();
                            }}
                        >
                            {t("visitors.retry")}
                        </Button>
                    </CardBody>
                </Card>
            ) : (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                            <SessionAvatar id={visitorId} size={44} className="shrink-0" />
                            <div className="flex min-w-0 flex-col">
                                {profile ? (
                                    <>
                                        <h1
                                            className="truncate text-[1.0625rem] font-semibold leading-tight"
                                            title={name}
                                        >
                                            {name}
                                        </h1>
                                        {profile.email && profile.email !== name ? (
                                            <span
                                                className="truncate text-sm text-muted-foreground"
                                                title={profile.email}
                                            >
                                                {profile.email}
                                            </span>
                                        ) : null}
                                    </>
                                ) : (
                                    <>
                                        <Skeleton className="h-5 w-48" />
                                        <Skeleton className="mt-1.5 h-3.5 w-32" />
                                    </>
                                )}
                            </div>
                        </div>
                        {canExport ? (
                            <Button asChild size="sm" variant="secondary">
                                <a
                                    href={`/api/analytics/visitors/${visitorId}/export?${site}`}
                                    download
                                >
                                    <Download className="size-3.5" aria-hidden />
                                    {t("visitors.export")}
                                </a>
                            </Button>
                        ) : null}
                    </div>

                    <Facts profile={profile} />

                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                        <TraitsCard
                            profile={profile}
                            canEdit={canEdit}
                            scope={scope}
                            siteId={siteId}
                            onChange={(traits) => {
                                if (!profile) return;
                                const next = {
                                    ...profile,
                                    traits,
                                    email:
                                        typeof traits.email === "string"
                                            ? traits.email
                                            : profile.email
                                };
                                kept.set(key, next);
                                setProfile(next);
                            }}
                        />
                        <DevicesCard profile={profile} />
                    </div>

                    <MergesCard
                        scope={scope}
                        siteId={siteId}
                        visitorId={visitorId}
                        canEdit={canEdit}
                        onUndone={load}
                    />
                    <SessionsCard profile={profile} site={site} />
                    {errors ? <ErrorsCard errors={errors} /> : null}
                    <ActivityCard profile={profile} />
                </>
            )}
        </div>
    );
}

function Facts({ profile }: { profile: VisitorProfile | null }) {
    const t = useTranslations("analytics");
    const { numberLocale } = useDisplayFormat();
    if (!profile) return <Skeleton className="h-16 w-full" />;
    const spent = profile.spent
        .map((row) => money(numberLocale, row.total, row.currency))
        .join(", ");
    const facts: { label: string; value: React.ReactNode }[] = [
        { label: t("visitors.firstSeen"), value: <RelativeTime iso={profile.firstSeen} /> },
        { label: t("visitors.lastSeen"), value: <RelativeTime iso={profile.lastSeen} /> },
        { label: t("visitors.sessions"), value: profile.sessionCount },
        { label: t("visitors.browsers"), value: profile.browsers },
        {
            label: t("visitors.country"),
            value: flagKey(profile.country) ? (
                <CountryFlag code={profile.country} />
            ) : (
                t("sessions.unknown")
            )
        },
        ...(spent
            ? [{ label: t("visitors.spent"), value: <span title={spent}>{spent}</span> }]
            : [])
    ];
    return (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
            {facts.map((fact) => (
                <div key={fact.label} className="flex min-w-0 flex-col gap-0.5">
                    <dt className="truncate text-xs text-muted-foreground" title={fact.label}>
                        {fact.label}
                    </dt>
                    <dd className="min-w-0 truncate">{fact.value}</dd>
                </div>
            ))}
        </dl>
    );
}

function TraitsCard({
    profile,
    canEdit,
    scope,
    siteId,
    onChange
}: {
    profile: VisitorProfile | null;
    canEdit: boolean;
    scope: AnalyticsScope;
    siteId: string;
    onChange: (traits: VisitorProfile["traits"]) => void;
}) {
    const t = useTranslations("analytics");
    const [name, setName] = useState("");
    const [value, setValue] = useState("");
    const [failure, setFailure] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const save = async (set: Record<string, Trait>, remove: string[]) => {
        if (!profile) return;
        // Shown at once, put back when the save is refused.
        const before = profile.traits;
        const optimistic = { ...before, ...set };
        for (const trait of remove) delete optimistic[trait];
        onChange(optimistic);
        setBusy(true);
        setFailure(null);
        const result = await editVisitorTraitsAction({
            scopeType: scope,
            scopeId: siteId,
            visitorId: profile.id,
            set,
            remove
        });
        setBusy(false);
        if (result.traits) onChange(result.traits);
        else {
            onChange(before);
            setFailure(result.error ?? t("visitors.failed"));
        }
    };

    const entries = profile ? Object.entries(profile.traits) : [];
    const draft = name.trim();
    const noop =
        draft === "" ||
        value === "" ||
        (profile ? String(profile.traits[draft]) === value.trim() : true);

    return (
        <Card className="min-w-0">
            <CardHeader>
                <CardTitle className="text-sm">{t("visitors.traits")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                {!profile ? (
                    <Skeleton className="h-24 w-full" />
                ) : entries.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("visitors.noTraits")}</p>
                ) : (
                    <dl className="flex flex-col divide-y divide-border">
                        {entries.map(([trait, current]) => (
                            <div key={trait} className="flex min-w-0 items-center gap-2 py-1.5">
                                <dt
                                    className="w-2/5 min-w-0 shrink-0 truncate text-sm text-muted-foreground"
                                    title={trait}
                                >
                                    {trait}
                                </dt>
                                <dd
                                    className="min-w-0 flex-1 truncate text-sm"
                                    title={String(current)}
                                >
                                    {String(current)}
                                </dd>
                                {canEdit ? (
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        disabled={busy}
                                        aria-label={t("visitors.removeTrait", { name: trait })}
                                        onClick={() => void save({}, [trait])}
                                    >
                                        <Trash2 className="size-3.5" aria-hidden />
                                    </Button>
                                ) : null}
                            </div>
                        ))}
                    </dl>
                )}
                {canEdit && profile ? (
                    <form
                        className="flex flex-wrap items-center gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (noop) return;
                            void save({ [draft]: readTraitValue(value) }, []);
                            setName("");
                            setValue("");
                        }}
                    >
                        <Input
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            placeholder={t("visitors.traitName")}
                            aria-label={t("visitors.traitName")}
                            maxLength={60}
                            className="min-w-0 flex-1 basis-32"
                        />
                        <Input
                            value={value}
                            onChange={(event) => setValue(event.target.value)}
                            placeholder={t("visitors.traitValue")}
                            aria-label={t("visitors.traitValue")}
                            maxLength={500}
                            className="min-w-0 flex-1 basis-32"
                        />
                        <Button
                            type="submit"
                            size="sm"
                            variant="secondary"
                            disabled={noop || busy}
                            aria-disabled={noop || busy}
                        >
                            <Plus className="size-3.5" aria-hidden />
                            {t("visitors.addTrait")}
                        </Button>
                    </form>
                ) : null}
                {failure ? <p className="text-sm text-danger">{failure}</p> : null}
            </CardBody>
        </Card>
    );
}

function DevicesCard({ profile }: { profile: VisitorProfile | null }) {
    const t = useTranslations("analytics");
    return (
        <Card className="min-w-0">
            <CardHeader>
                <CardTitle className="text-sm">{t("visitors.devices")}</CardTitle>
            </CardHeader>
            <CardBody>
                {!profile ? (
                    <Skeleton className="h-24 w-full" />
                ) : profile.devices.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("visitors.none")}</p>
                ) : (
                    <ul className="flex flex-col divide-y divide-border">
                        {profile.devices.map((device, index) => {
                            const hardware = [device.brand, device.model].filter(Boolean).join(" ");
                            const label = t("recent.clientOn", {
                                browser: device.browser,
                                os: device.os
                            });
                            return (
                                <li
                                    key={index}
                                    className="flex min-w-0 items-center gap-3 py-1.5 text-sm"
                                >
                                    <ClientMark type="browser" value={device.browser} />
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="truncate" title={label}>
                                            {label}
                                        </span>
                                        {hardware ? (
                                            <span
                                                className="truncate text-xs text-muted-foreground"
                                                title={hardware}
                                            >
                                                {hardware}
                                            </span>
                                        ) : null}
                                    </span>
                                    <span className="shrink-0 text-xs text-muted-foreground">
                                        {t("visitors.visitsCount", { count: device.sessions })}
                                    </span>
                                    <span className="w-24 shrink-0 text-end text-xs text-muted-foreground">
                                        <RelativeTime iso={device.lastSeen} />
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </CardBody>
        </Card>
    );
}

function SessionsCard({ profile, site }: { profile: VisitorProfile | null; site: string }) {
    const t = useTranslations("analytics");
    return (
        <Card className="min-w-0">
            <CardHeader>
                <CardTitle className="text-sm">{t("visitors.sessions")}</CardTitle>
            </CardHeader>
            <CardBody>
                {!profile ? (
                    <Skeleton className="h-32 w-full" />
                ) : profile.sessions.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("visitors.none")}</p>
                ) : (
                    <ul className="flex flex-col divide-y divide-border">
                        {profile.sessions.map((session) => (
                            <li key={session.id}>
                                <Link
                                    href={`/analytics/sessions?${site}&session=${encodeURIComponent(session.id)}`}
                                    prefetch={false}
                                    className="flex min-w-0 items-center gap-3 py-1.5 text-sm hover:bg-muted/40"
                                >
                                    <span className="w-28 shrink-0 text-xs text-muted-foreground">
                                        <RelativeTime iso={session.startedAt} />
                                    </span>
                                    <ClientMark type="browser" value={session.browser} />
                                    <span className="min-w-0 flex-1 truncate">
                                        {t("recent.clientOn", {
                                            browser: session.browser,
                                            os: session.os
                                        })}
                                    </span>
                                    <span className="hidden min-w-0 max-w-40 truncate text-xs text-muted-foreground sm:block">
                                        {session.referrerSource ?? t("recent.direct")}
                                    </span>
                                    {session.city || session.region ? (
                                        <span
                                            className="hidden min-w-0 max-w-32 truncate text-xs text-muted-foreground md:block"
                                            title={[session.city, session.region]
                                                .filter(Boolean)
                                                .join(", ")}
                                        >
                                            {[session.city, session.region]
                                                .filter(Boolean)
                                                .join(", ")}
                                        </span>
                                    ) : null}
                                    {flagKey(session.country) ? (
                                        <CountryFlag code={session.country} />
                                    ) : null}
                                    <span className="w-16 shrink-0 text-end text-xs text-muted-foreground">
                                        {t("recent.pagesShort", { count: session.views })}
                                    </span>
                                </Link>
                            </li>
                        ))}
                    </ul>
                )}
            </CardBody>
        </Card>
    );
}

/** The errors that happened to them, each opening its report. */
function ErrorsCard({ errors }: { errors: readonly VisitorError[] }) {
    const t = useTranslations("analytics");
    return (
        <Card className="min-w-0">
            <CardHeader>
                <CardTitle className="text-sm">{t("visitors.errors")}</CardTitle>
            </CardHeader>
            <CardBody>
                {errors.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("visitors.noErrors")}</p>
                ) : (
                    <ul className="flex flex-col divide-y divide-border">
                        {errors.map((error) => (
                            <li
                                key={error.id}
                                className="flex min-w-0 items-center gap-3 py-1.5 text-sm"
                            >
                                <span className="w-28 shrink-0 text-xs text-muted-foreground">
                                    <RelativeTime iso={error.at} />
                                </span>
                                <Link
                                    href={issueHref(error.projectId, error.id)}
                                    className="min-w-0 flex-1 truncate underline-offset-4 hover:underline"
                                    title={error.title}
                                >
                                    {error.title}
                                </Link>
                                {error.status === "resolved" ? (
                                    <span className="shrink-0 text-xs text-muted-foreground">
                                        {t("visitors.fixed")}
                                    </span>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </CardBody>
        </Card>
    );
}

function ActivityCard({ profile }: { profile: VisitorProfile | null }) {
    const t = useTranslations("analytics");
    return (
        <Card className="min-w-0">
            <CardHeader>
                <CardTitle className="text-sm">{t("visitors.events")}</CardTitle>
            </CardHeader>
            <CardBody>
                {!profile ? (
                    <Skeleton className="h-32 w-full" />
                ) : profile.events.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("visitors.noEvents")}</p>
                ) : (
                    <ul className="flex flex-col divide-y divide-border">
                        {profile.events.map((event, index) => (
                            <li
                                key={index}
                                className="flex min-w-0 items-center gap-3 py-1.5 text-sm"
                            >
                                <span className="w-28 shrink-0 text-xs text-muted-foreground">
                                    <RelativeTime iso={event.at} />
                                </span>
                                <span
                                    className="min-w-0 flex-1 truncate"
                                    title={event.name ?? event.path}
                                >
                                    {event.kind === "event" ? (event.name ?? "") : event.path}
                                </span>
                                {event.kind === "event" ? (
                                    <span
                                        className="truncate text-xs text-muted-foreground"
                                        title={event.path}
                                    >
                                        {event.path}
                                    </span>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </CardBody>
        </Card>
    );
}

/** The visitors merged into this one, each with the button that splits it back out. Hidden while there are none. */
function MergesCard({
    scope,
    siteId,
    visitorId,
    canEdit,
    onUndone
}: {
    scope: AnalyticsScope;
    siteId: string;
    visitorId: string;
    canEdit: boolean;
    onUndone: () => void;
}) {
    const t = useTranslations("analytics");
    const [merges, setMerges] = useState<readonly MergeEntry[]>([]);
    const [busy, setBusy] = useState<string | null>(null);
    const [failure, setFailure] = useState<string | null>(null);

    const read = useCallback(() => {
        void listMergesAction({ scopeType: scope, scopeId: siteId, visitorId }).then((result) =>
            setMerges(result.merges ?? [])
        );
    }, [scope, siteId, visitorId]);
    useEffect(read, [read]);

    if (merges.length === 0) return null;

    const undo = async (id: string) => {
        if (busy) return;
        setBusy(id);
        setFailure(null);
        const result = await unmergeVisitorAction({
            scopeType: scope,
            scopeId: siteId,
            mergeId: id
        }).catch(() => ({ error: t("visitors.unmergeFailed") }));
        setBusy(null);
        if ("error" in result && result.error) {
            setFailure(result.error);
            return;
        }
        read();
        onUndone();
    };

    return (
        <Card className="min-w-0">
            <CardHeader>
                <CardTitle className="text-sm">{t("visitors.merged")}</CardTitle>
            </CardHeader>
            <CardBody>
                <ul className="flex flex-col divide-y divide-border">
                    {merges.map((entry) => (
                        <li
                            key={entry.id}
                            className="flex min-w-0 flex-wrap items-center gap-3 py-1.5 text-sm"
                        >
                            <span className="min-w-0 flex-1 basis-40 truncate" title={entry.label}>
                                {entry.label}
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">
                                <RelativeTime iso={entry.at} />
                            </span>
                            {canEdit ? (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    aria-disabled={busy !== null}
                                    onClick={() => void undo(entry.id)}
                                >
                                    {busy === entry.id
                                        ? t("visitors.unmerging")
                                        : t("visitors.unmerge")}
                                </Button>
                            ) : null}
                        </li>
                    ))}
                </ul>
                {failure ? (
                    <p role="alert" className="pt-2 text-xs text-danger-ink">
                        {failure}
                    </p>
                ) : null}
            </CardBody>
        </Card>
    );
}
