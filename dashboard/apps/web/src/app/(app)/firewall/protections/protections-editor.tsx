"use client";

/**
 * One scope's protections, grouped by what they are against, on one searchable page.
 *
 * A switch or a choice applies at once and is saved behind it; a refusal puts the screen
 * back to what the server holds and says why. Only a rate limit is written in a dialog,
 * because half of one would already be counting.
 *
 * What a broader scope turned on is shown on and locked, with the reason, since the edge
 * enforces it here whatever this scope says. The rules that Polaris maintains are listed
 * too, with their state, and open where they are changed: this page answers "what is
 * protecting this?" and an answer that left half of it out would be wrong.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import * as polls from "../firewall-polls";
import { PageLoads } from "./page-loads";
import { ClientCerts } from "./client-certs";
import { RateLimits } from "./rate-limits";
import { KnownAddresses } from "./known-addresses";
import { localizeManaged } from "../waf-words";
import { ChevronRight, Search } from "lucide-react";
import { ChipList } from "@/components/rules/chip-list";
import { NumberBox, useDurationOptions } from "./fields";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { setWafProtectionsAction, type WafFeedView } from "../actions";
import type { WafInheritedView, WafRuleView } from "@/lib/waf-service";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Badge, Checkbox, Input, Select, SettingRow, settingType, Skeleton, Switch } from "@polaris/ui";

type Protections = core.WafProtections;

/** What only the guard's proxy can do, which these scopes' addresses do not go through. */
const WITHOUT_PROXY = new Set<core.WafScopeType>(["polaris", "site"]);

interface Loaded {
    readonly rule: WafRuleView;
    readonly inherited: WafInheritedView | null;
    readonly tor: WafFeedView | null;
}

export function ProtectionsEditor({
    scopeType,
    scopeId,
    rulesHref
}: {
    scopeType: core.WafScopeType;
    scopeId: string;
    /** This scope's rules page, where the maintained rules are changed. */
    rulesHref: string;
}) {
    const t = useTranslations("firewall");
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [value, setValue] = useState<Protections | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [search, setSearch] = useState("");
    const [status, setStatus] = useState<"all" | "active" | "off">("all");
    // What the server holds and what is on screen, outside React so a save can compare them.
    const confirmed = useRef<Protections | null>(null);
    const onScreen = useRef<Protections | null>(null);
    const sending = useRef(false);

    useEffect(() => {
        let active = true;
        void polls.wafRule({ scopeType, scopeId }).then(
            (result) => {
                if (!active) return;
                if (!result.rule) {
                    setError(result.error ?? t("errors.load"));
                    return;
                }
                const protections = result.rule.protections ?? core.NO_WAF_PROTECTIONS;
                confirmed.current = protections;
                onScreen.current = protections;
                setValue(protections);
                setLoaded({
                    rule: result.rule,
                    inherited: result.inherited ?? null,
                    tor: result.tor ?? null
                });
                if (result.error) setError(result.error);
            },
            () => {
                if (active) setError(t("errors.load"));
            }
        );
        return () => {
            active = false;
        };
    }, [scopeType, scopeId, t]);

    /** Send what is on screen until the server holds it, one save at a time. */
    const flush = useCallback(async () => {
        if (sending.current) return;
        sending.current = true;
        try {
            while (onScreen.current && onScreen.current !== confirmed.current) {
                const sent = onScreen.current;
                const result = await setWafProtectionsAction({
                    scopeType,
                    scopeId,
                    protections: sent
                }).catch(() => ({ error: t("errors.save") }));
                if (result.error) {
                    onScreen.current = confirmed.current;
                    setValue(confirmed.current);
                    setError(result.error);
                    return;
                }
                confirmed.current = sent;
            }
        } finally {
            sending.current = false;
        }
    }, [scopeType, scopeId, t]);

    const change = useCallback(
        (patch: Partial<Protections>) => {
            if (!onScreen.current) return;
            onScreen.current = { ...onScreen.current, ...patch };
            setValue(onScreen.current);
            setError(null);
            void flush();
        },
        [flush]
    );

    const durations = useDurationOptions();

    if (!value || !loaded) {
        return error ? (
            <p className="text-sm text-danger">{error}</p>
        ) : (
            <div className="flex flex-col gap-4" aria-busy="true">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-40 w-full" />
                <Skeleton className="h-40 w-full" />
            </div>
        );
    }

    const above = loaded.inherited?.protections ?? core.NO_WAF_PROTECTIONS;
    const proxied = !WITHOUT_PROXY.has(scopeType);
    const crawlers = core.WAF_CRAWLER_KINDS.filter(
        (kind) => value.crawlers.includes(kind) || above.crawlers.includes(kind)
    );
    const login = above.loginLimit.enabled ? above.loginLimit : value.loginLimit;
    const leaked = above.leaked === "block" ? above.leaked : value.leaked;
    const flood =
        core.WAF_FLOOD_LEVELS[
            Math.max(
                core.WAF_FLOOD_LEVELS.indexOf(value.flood),
                core.WAF_FLOOD_LEVELS.indexOf(above.flood)
            )
        ]!;
    const hotlinkOn = value.hotlink || above.hotlink;

    /** A switch that a broader scope may already hold on. */
    const toggle = (label: string, own: boolean, held: boolean, set: (on: boolean) => void) => (
        <span className="flex items-center gap-2">
            {held && !own ? (
                <span className={`${settingType.small} text-muted-foreground`} title={t("protections.aboveWhy")}>
                    {t("protections.above")}
                </span>
            ) : null}
            <Switch
                checked={own || held}
                disabled={held && !own}
                onChange={set}
                aria-label={label}
            />
        </span>
    );

    const rows: Row[] = [
        {
            group: "bots",
            id: "bot-fight",
            on: value.botFight || above.botFight,
            // The dashboard is also what Polaris's own apps, runners and API clients talk
            // to, and none of them can pass a browser check.
            hidden: scopeType === "polaris",
            title: t("protections.botFight.title"),
            hint: t("protections.botFight.hint"),
            control: toggle(t("protections.botFight.title"), value.botFight, above.botFight, (botFight) => change({ botFight }))
        },
        {
            group: "bots",
            id: "session-watch",
            on: value.sessionWatch || above.sessionWatch,
            hidden: scopeType === "polaris",
            title: t("protections.sessionWatch.title"),
            hint: t("protections.sessionWatch.hint"),
            control: toggle(t("protections.sessionWatch.title"), value.sessionWatch, above.sessionWatch, (sessionWatch) =>
                change({ sessionWatch })
            )
        },
        {
            group: "bots",
            id: "crawlers",
            on: crawlers.length > 0,
            title: t("protections.crawlers.title"),
            hint: t("protections.crawlers.hint"),
            detail: (
                <div className="grid gap-3 sm:grid-cols-2">
                    {core.WAF_CRAWLER_KINDS.map((kind) => {
                        const held = above.crawlers.includes(kind) && !value.crawlers.includes(kind);
                        return (
                            <label key={kind} className="flex min-w-0 cursor-pointer items-start gap-2">
                                <Checkbox
                                    className="mt-0.5"
                                    checked={crawlers.includes(kind)}
                                    disabled={held}
                                    aria-label={t(`protections.crawlers.kinds.${kind}`)}
                                    onChange={(event) =>
                                        change({
                                            crawlers: event.target.checked
                                                ? [...value.crawlers, kind]
                                                : value.crawlers.filter((entry) => entry !== kind)
                                        })
                                    }
                                />
                                <span className="flex min-w-0 flex-col">
                                    <span className={settingType.title}>
                                        {t(`protections.crawlers.kinds.${kind}`)}
                                    </span>
                                    <span className={settingType.hint}>
                                        {held
                                            ? t("protections.above")
                                            : t(`protections.crawlers.kindHints.${kind}`)}
                                    </span>
                                </span>
                            </label>
                        );
                    })}
                </div>
            )
        },
        {
            group: "bots",
            id: "labyrinth",
            on: value.labyrinth || above.labyrinth,
            hidden: !proxied || crawlers.length === 0,
            title: t("protections.labyrinth.title"),
            hint: `${t("protections.labyrinth.hint")} ${t("protections.localOnly")}`,
            control: toggle(t("protections.labyrinth.title"), value.labyrinth, above.labyrinth, (labyrinth) => change({ labyrinth }))
        },
        {
            group: "bots",
            id: "challenge",
            on: null,
            title: t("protections.challenge.title"),
            hint: t("protections.challenge.hint"),
            control: (
                <Select
                    className="w-52 max-w-full"
                    aria-label={t("protections.challenge.title")}
                    value={String(value.challengeMinutes ?? "")}
                    options={[
                        {
                            value: "",
                            label: above.challengeMinutes
                                ? durations.name(above.challengeMinutes * 60)
                                : t("protections.challenge.inherit")
                        },
                        ...durations.of(core.WAF_CHALLENGE_MINUTES.map((minutes) => minutes * 60)).map(
                            (option) => ({ ...option, value: String(Number(option.value) / 60) })
                        )
                    ]}
                    onValueChange={(next) => change({ challengeMinutes: next === "" ? null : Number(next) })}
                />
            )
        },
        {
            group: "accounts",
            id: "login-limit",
            on: login.enabled,
            title: t("protections.loginLimit.title"),
            hint: t("protections.loginLimit.hint"),
            control: toggle(t("protections.loginLimit.title"), value.loginLimit.enabled, above.loginLimit.enabled, (enabled) =>
                change({ loginLimit: { ...value.loginLimit, enabled } })
            ),
            detail: value.loginLimit.enabled ? (
                <div className="flex flex-wrap gap-3">
                    <NumberBox
                        label={t("protections.loginLimit.attempts")}
                        value={value.loginLimit.requests}
                        min={1}
                        max={1000}
                        onChange={(requests) => change({ loginLimit: { ...value.loginLimit, requests } })}
                    />
                    <Labeled label={t("protections.loginLimit.every")}>
                        <Select
                            className="w-36"
                            aria-label={t("protections.loginLimit.every")}
                            value={String(value.loginLimit.windowSec)}
                            options={durations.of(core.WAF_RATE_WINDOWS, value.loginLimit.windowSec)}
                            onValueChange={(next) =>
                                change({ loginLimit: { ...value.loginLimit, windowSec: Number(next) } })
                            }
                        />
                    </Labeled>
                    <Labeled label={t("protections.loginLimit.wait")}>
                        <Select
                            className="w-36"
                            aria-label={t("protections.loginLimit.wait")}
                            value={String(value.loginLimit.blockSec)}
                            options={durations.of(core.WAF_RATE_BLOCKS, value.loginLimit.blockSec)}
                            onValueChange={(next) =>
                                change({ loginLimit: { ...value.loginLimit, blockSec: Number(next) } })
                            }
                        />
                    </Labeled>
                </div>
            ) : undefined
        },
        {
            group: "accounts",
            id: "leaked",
            on: leaked !== "off",
            hidden: !proxied,
            title: t("protections.leaked.title"),
            hint: `${t("protections.leaked.hint")} ${t("protections.localOnly")}`,
            control: (
                <Select
                    className="w-52 max-w-full"
                    aria-label={t("protections.leaked.title")}
                    value={leaked}
                    disabled={above.leaked === "block" && value.leaked !== "block"}
                    options={core.WAF_LEAKED_ACTIONS.filter(
                        (action) => above.leaked === "off" || action !== "off"
                    ).map((action) => ({
                        value: action,
                        label: t(`protections.leaked.options.${action}`)
                    }))}
                    onValueChange={(next) => change({ leaked: next as core.WafLeakedAction })}
                />
            ),
            detail:
                leaked === "mark" ? (
                    <p className={settingType.hint}>{t("protections.leaked.markHint")}</p>
                ) : undefined
        },
        {
            group: "accounts",
            id: "client-certs",
            on: value.clientCert || above.clientCert,
            hidden: scopeType === "polaris",
            title: t("clientCerts.title"),
            hint: t("clientCerts.hint"),
            control: toggle(t("clientCerts.title"), value.clientCert, above.clientCert, (clientCert) =>
                change({ clientCert })
            ),
            detail: above.clientCert ? (
                <p className={settingType.hint}>{t("clientCerts.above")}</p>
            ) : value.clientCert && scopeType !== "polaris" ? (
                <ClientCerts scopeType={scopeType} scopeId={scopeId} />
            ) : undefined
        },
        {
            group: "accounts",
            id: "login-paths",
            on: null,
            hidden: !login.enabled && leaked === "off",
            title: t("protections.loginPaths.title"),
            hint: t("protections.loginPaths.hint"),
            detail: (
                <ChipList
                    entries={value.loginPaths}
                    placeholder="/portal/enter"
                    validate={(entry) => /^\/[^\s?#]*$/.test(entry.trim())}
                    invalidMessage={t("protections.loginPaths.invalid")}
                    onChange={(loginPaths) =>
                        change({ loginPaths: loginPaths.slice(0, core.WAF_LOGIN_PATHS_MAX) })
                    }
                />
            )
        },
        {
            group: "attacks",
            id: "safe-libraries",
            on: value.safeLibraries || above.safeLibraries,
            hidden: !proxied,
            title: t("protections.safeLibraries.title"),
            hint: `${t("protections.safeLibraries.hint")} ${t("protections.localOnly")}`,
            control: toggle(t("protections.safeLibraries.title"), value.safeLibraries, above.safeLibraries, (safeLibraries) =>
                change({ safeLibraries })
            )
        },
        ...core.WAF_MANAGED_RULES.map((entry): Row => {
            const rule = localizeManaged(entry, t);
            return {
                group: "attacks",
                id: `managed-${rule.id}`,
                on: managedOn(entry, loaded),
                title: rule.label,
                hint: rule.description,
                href: `${rulesHref}${rulesHref.includes("?") ? "&" : "?"}rule=${rule.id}`
            };
        }),
        {
            group: "attacks",
            id: "known-addresses",
            on: value.knownOnly && value.endpoints.length > 0,
            // A list of addresses is one service's.
            hidden: scopeType !== "application" && scopeType !== "site",
            title: t("endpoints.title"),
            hint: t("endpoints.hint"),
            control: (
                <Switch
                    checked={value.knownOnly && value.endpoints.length > 0}
                    // Nothing listed would be a service that answers nobody.
                    disabled={value.endpoints.length === 0}
                    onChange={(knownOnly) => change({ knownOnly })}
                    aria-label={t("endpoints.title")}
                />
            ),
            detail:
                scopeType === "application" || scopeType === "site" ? (
                    <KnownAddresses
                        scopeType={scopeType}
                        scopeId={scopeId}
                        endpoints={value.endpoints}
                        onChange={(endpoints) =>
                            change({ endpoints, knownOnly: value.knownOnly && endpoints.length > 0 })
                        }
                    />
                ) : undefined
        },
        {
            group: "traffic",
            id: "flood",
            on: flood !== "off",
            hidden: scopeType === "polaris",
            title: t("protections.flood.title"),
            hint: t("protections.flood.hint"),
            control: (
                <Select
                    className="w-52 max-w-full"
                    aria-label={t("protections.flood.title")}
                    value={flood}
                    options={core.WAF_FLOOD_LEVELS.filter(
                        (_, index) => index >= core.WAF_FLOOD_LEVELS.indexOf(above.flood)
                    ).map((level) => ({
                        value: level,
                        label: t(`protections.flood.levels.${level}`)
                    }))}
                    onValueChange={(next) => change({ flood: next as core.WafFloodLevel })}
                />
            )
        },
        {
            group: "traffic",
            id: "limits",
            on: value.rateLimits.some((limit) => limit.enabled),
            title: t("protections.limits.title"),
            hint: t("protections.limits.hint"),
            detail: (
                <RateLimits
                    limits={value.rateLimits}
                    onChange={(rateLimits) => change({ rateLimits })}
                />
            )
        },
        {
            group: "content",
            id: "hotlink",
            on: hotlinkOn,
            title: t("protections.hotlink.title"),
            hint: t("protections.hotlink.hint"),
            control: toggle(t("protections.hotlink.title"), value.hotlink, above.hotlink, (hotlink) => change({ hotlink })),
            detail: hotlinkOn ? (
                <Labeled label={t("protections.hotlink.allow")}>
                    <ChipList
                        entries={value.hotlinkAllow}
                        placeholder="example.com"
                        validate={(entry) => siteOf(entry) !== null}
                        invalidMessage={t("protections.hotlink.invalid")}
                        onChange={(entries) =>
                            change({
                                hotlinkAllow: [
                                    ...new Set(entries.flatMap((entry) => siteOf(entry) ?? []))
                                ].slice(0, core.WAF_HOTLINK_SITES_MAX)
                            })
                        }
                    />
                </Labeled>
            ) : undefined
        },
        {
            group: "content",
            id: "page-loads",
            on: value.watchScripts || above.watchScripts,
            hidden: !proxied,
            title: t("pageLoads.title"),
            hint: `${t("pageLoads.hint")} ${t("protections.localOnly")}`,
            control: toggle(
                t("pageLoads.title"),
                value.watchScripts,
                above.watchScripts,
                (watchScripts) => change({ watchScripts })
            ),
            detail:
                value.watchScripts || above.watchScripts ? (
                    <PageLoads scopeType={scopeType} scopeId={scopeId} />
                ) : undefined
        },
        {
            group: "content",
            id: "emails",
            on: loaded.rule.emailObfuscation && (loaded.inherited?.emailObfuscation ?? true),
            hidden: scopeType === "polaris",
            title: t("shield.obfuscation"),
            hint: t("shield.obfuscationHint"),
            href: rulesHref
        },
        {
            group: "content",
            id: "framing",
            on:
                scopeType === "polaris" ||
                (loaded.rule.frameProtection && (loaded.inherited?.frameProtection ?? true)),
            title: t("framing.title"),
            hint: t("framing.hint"),
            href: rulesHref
        }
    ];

    const needle = search.trim().toLowerCase();
    const shown = rows.filter(
        (row) =>
            !row.hidden &&
            (status === "all" || row.on === (status === "active")) &&
            (needle === "" || `${row.title} ${row.hint}`.toLowerCase().includes(needle))
    );

    return (
        <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-0 flex-[1_1_16rem]">
                    <Search
                        className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                        aria-hidden="true"
                    />
                    <Input
                        value={search}
                        className="ps-8"
                        placeholder={t("protections.search")}
                        aria-label={t("protections.search")}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                </div>
                <Select
                    className="w-36"
                    value={status}
                    aria-label={t("search.show")}
                    options={[
                        { value: "all", label: t("search.all") },
                        { value: "active", label: t("search.active") },
                        { value: "off", label: t("search.off") }
                    ]}
                    onValueChange={(next) => setStatus(next as typeof status)}
                />
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {shown.length === 0 ? (
                <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                    {t("protections.none")}
                </p>
            ) : null}
            {GROUPS.map((group) => {
                const inside = shown.filter((row) => row.group === group);
                if (inside.length === 0) return null;
                return (
                    <section key={group} className="flex flex-col gap-2">
                        <h2 className="text-sm font-semibold">{t(`protections.groups.${group}`)}</h2>
                        <div className="divide-y divide-border rounded-lg border border-border bg-card">
                            {inside.map((row) => (
                                <ProtectionRow key={row.id} row={row} />
                            ))}
                        </div>
                    </section>
                );
            })}
        </div>
    );
}

const GROUPS = ["accounts", "bots", "traffic", "attacks", "content"] as const;

interface Row {
    readonly group: (typeof GROUPS)[number];
    readonly id: string;
    /** Whether it is protecting now. Null for a setting that is neither on nor off. */
    readonly on: boolean | null;
    readonly hidden?: boolean;
    readonly title: string;
    readonly hint: string;
    readonly control?: ReactNode;
    /** Under the row: what there is to choose once it is on. */
    readonly detail?: ReactNode;
    /** Where it is changed, for a protection that lives with the rules. */
    readonly href?: string;
}

function ProtectionRow({ row }: { row: Row }) {
    const t = useTranslations("firewall");
    const body = (
        <SettingRow id={row.id} label={row.title} hint={row.hint}>
            {row.href ? (
                <span className="flex items-center gap-2">
                    <Badge variant={row.on ? "success" : "neutral"}>
                        {row.on ? t("list.active") : t("list.off")}
                    </Badge>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden="true" />
                </span>
            ) : (
                row.control
            )}
        </SettingRow>
    );
    if (row.href) {
        return (
            <Link
                href={row.href}
                title={t("protections.managedHint")}
                className="block px-4 py-3 transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/40"
            >
                {body}
            </Link>
        );
    }
    return (
        <div className="flex flex-col gap-3 px-4 py-3">
            {body}
            {row.detail}
        </div>
    );
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <span className={`${settingType.small} text-muted-foreground`}>{label}</span>
            {children}
        </div>
    );
}

/** Whether a maintained rule is enforced here, by this scope or by one above it. */
function managedOn(rule: core.WafManagedRule, { rule: own, inherited, tor }: Loaded): boolean {
    const { control } = rule;
    if (control.kind === "feed") return tor?.enabled ?? false;
    if (control.kind === "preset")
        return own.presets.includes(control.preset) || (inherited?.presets.includes(control.preset) ?? false);
    if (control.setting === "browserIntegrity")
        return own.browserIntegrity || (inherited?.browserIntegrity ?? false);
    return own[control.setting] && (inherited?.[control.setting] ?? true);
}

/** A site as the list keeps it, from a name or a pasted address; null when it is neither. */
function siteOf(entry: string): string | null {
    const text = entry.trim().toLowerCase();
    let host = text;
    if (text.includes("/")) {
        try {
            host = new URL(text.includes("://") ? text : `https://${text}`).hostname;
        } catch {
            return null;
        }
    }
    return core.wafProtectionsSchema.shape.hotlinkAllow.safeParse([host]).success ? host : null;
}
