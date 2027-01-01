"use client";

/**
 * Guided domain setup. Four answers - where the server runs, how traffic gets in,
 * which domain and zones to use, and whether the DNS is actually there - because each
 * one changes what the next should even offer: a carrier-NAT line cannot use a
 * wildcard record, and a wildcard record makes tunnels unnecessary.
 *
 * The recommended option is always preselected, so finishing means pressing Continue.
 *
 * Three things keep the operator out of dead ends: the answers survive a reload (they
 * are kept locally until the setup is saved), reopening it lands on the domain that is
 * already configured rather than on the first question again, and the domain's real DNS
 * provider is looked up as it is typed - so the setup can create the records itself
 * where it can, and link straight to the right panel where it cannot.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { RouterSteps } from "./router-steps";
import { CERTIFICATE_CONTACT_ID } from "./certificate-contact-card";
import type { ServerEnvironment } from "@polaris/core";
import { PageSection } from "@/components/page-section";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { DnsProviderInfo } from "@/lib/dns-provider";
import type { ZoneDnsProvisionResult, ZoneDnsReport } from "@/lib/domain-dns";
import { CLOUDFLARE_DNS_TOKEN_URL } from "@/lib/integrations/cloudflare-token-link";
import { connectCloudflareAccountAction } from "@/app/(app)/admin/integrations/actions";
import { DnsAccountForm } from "@/components/dns/dns-account-form";
import { dnsHost } from "@/lib/dns/providers/catalog";
import { FORWARD_RULES, gameForwardRules, type RouterForwardRule } from "@/lib/router-guide";
import {
    Badge,
    Button,
    Checkbox,
    cn,
    DnsRecordTable,
    Input,
    Select,
    settingType,
    Skeleton
} from "@polaris/ui";
import { ENVIRONMENT_CHOICES, environmentWords } from "@/app/(app)/apps/servers/environment-meta";
import {
    clearSetupDraft,
    isUntouched,
    readSetupDraft,
    savedAnswers,
    writeSetupDraft
} from "./setup-draft";
import {
    approachesFor,
    approachOf,
    strategiesFor,
    STRATEGY_META,
    type ApproachChoice,
    type ExposureStrategy,
    type StrategyChoice
} from "@/lib/domain-strategies";
import {
    checkZoneDnsAction,
    detectDnsProviderAction,
    domainSetupStateAction,
    provisionZoneDnsAction,
    saveDomainSetupAction,
    type DomainSetupState
} from "./setup-actions";
import {
    Cable,
    Check,
    CheckCircle2,
    ChevronLeft,
    ExternalLink,
    Globe,
    Loader2,
    Minus,
    Plus,
    RefreshCw,
    Router,
    Sparkles,
    Trash2,
    TriangleAlert
} from "lucide-react";
import { approachWords, strategyNote, strategyWords } from "./strategy-words";
import { isDnsLabel } from "@polaris/core";
import { baseDomainField, duckSubdomainField } from "@/lib/domain-fields";

/** A zone label as the save reads it: "" is the base domain itself. */
function zoneLabelOk(label: string): boolean {
    const value = label.trim().toLowerCase();
    return value === "" || isDnsLabel(value);
}

/** Whether the domain step's fields are ones the save would take, so the button
 *  waits for them instead of the save refusing them. */
function domainFieldsOk(
    strategy: string,
    baseDomain: string,
    duckSub: string,
    zones: readonly { label: string }[]
): boolean {
    const domainOk =
        strategy === "duckdns" ? duckSubdomainField(duckSub).ok : baseDomainField(baseDomain).ok;
    return domainOk && zones.every((zone) => zoneLabelOk(zone.label));
}

/** A zone row as the wizard edits it (the saved shape, plus a key for React). */
interface ZoneRow {
    label: string;
    scope: "polaris" | "deploy";
    primary: boolean;
}

/** The four steps, as the progress bar names them. */
function stepTitles(t: NamespaceTranslator<"admin">): string[] {
    return [
        t("domainsSetup.steps.server"),
        t("domainsSetup.steps.exposure"),
        t("domainsSetup.steps.domain"),
        t("domainsSetup.steps.dns")
    ];
}

/**
 * Every fresh read of the server's state is reported outwards, because the page around
 * this cannot see what the setup changed: it writes the DuckDNS pair, can move the
 * dashboard onto the Polaris zone, and creating the records marks that zone as
 * resolving - which promotes the exposure mode. Saving is not the only moment any of
 * that happens, so a "saved" signal would leave the panels below showing the state from
 * before the records existed.
 */
export function DomainSetupWizard({ onState }: { onState?: (state: DomainSetupState) => void }) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const [state, setState] = useState<DomainSetupState | null>(null);
    const [step, setStep] = useState(0);
    const [environment, setEnvironment] = useState<ServerEnvironment>("unknown");
    const [strategy, setStrategy] = useState<ExposureStrategy>("free-subdomain");
    const [baseDomain, setBaseDomain] = useState("");
    const [zones, setZones] = useState<ZoneRow[]>([]);
    const [duckSub, setDuckSub] = useState("");
    const [duckToken, setDuckToken] = useState("");
    const [useForDashboard, setUseForDashboard] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [resumed, setResumed] = useState(false);
    const [provider, setProvider] = useState<DnsProviderInfo | null>(null);

    // The domain the setup would actually use, which is what DNS is looked up for and
    // what the zone previews are built from - a DuckDNS subdomain is a domain too.
    const effectiveBase =
        strategy === "duckdns"
            ? duckSub.trim() && `${duckSub.trim()}.duckdns.org`
            : baseDomain.trim();

    // Every fresh read is handed on, not just the one after a save: opening the setup
    // re-checks the DNS, and a zone that has started answering moves the dashboard onto
    // it - so the domain settings can change without the operator pressing anything.
    function applyState(next: DomainSetupState) {
        setState(next);
        onState?.(next);
    }

    /**
     * The first read, which everything below renders from. It is not a cheap one - it
     * re-checks the zone's DNS and looks up the public IP - so it can fail, and a failure
     * that only stopped the spinner would leave the operator on "Reading your setup..."
     * for good with nothing to press.
     */
    function load() {
        setLoadError(null);
        void domainSetupStateAction()
            .then((next) => {
                applyState(next);
                const draft = readSetupDraft();
                const answers = draft ?? savedAnswers(next);
                setEnvironment(answers.environment);
                setStrategy(answers.strategy);
                setBaseDomain(answers.baseDomain);
                setZones(answers.zones.map((zone) => ({ ...zone })));
                setDuckSub(answers.duckSub);
                setUseForDashboard(answers.useForDashboard);
                if (draft) {
                    setStep(draft.step);
                    setResumed(true);
                    return;
                }
                // Nothing unfinished, but a layout already saved: what that domain's DNS
                // is doing is the useful view, not the first question over again.
                if (next.zones.baseDomain) setStep(3);
            })
            .catch((caught: unknown) => {
                setLoadError(
                    caught instanceof Error ? caught.message : t("domainsSetup.errors.readFailed")
                );
            });
    }

    useEffect(() => {
        load();
    }, []);

    // Kept only while the answers are unsaved and say something the server does not
    // already hold. Past the save the server holds them, and a draft that merely repeats
    // what is configured would resume the operator into a form they had opened to look
    // at - instead of onto the state of the domain they came to check.
    useEffect(() => {
        if (!state || step > 2) return;
        const draft = { step, environment, strategy, baseDomain, zones, duckSub, useForDashboard };
        if (isUntouched(draft, state)) {
            clearSetupDraft();
            return;
        }
        writeSetupDraft(draft);
    }, [state, step, environment, strategy, baseDomain, zones, duckSub, useForDashboard]);

    // Who answers DNS for the typed domain. A hint, never a gate: it runs after a pause
    // so a half-typed name does not fire a lookup per keystroke, and a late answer for a
    // domain that has since changed is dropped rather than shown against the new one.
    useEffect(() => {
        setProvider(null);
        if (!STRATEGY_META[strategy].wildcard || !effectiveBase.includes(".")) return;
        let cancelled = false;
        const timer = setTimeout(() => {
            void detectDnsProviderAction({ domain: effectiveBase })
                .then((next) => {
                    if (!cancelled) setProvider(next);
                })
                // The action answers null for a domain it cannot resolve, but the call
                // itself can still fail - an expired session, a dropped connection -
                // and this fires on every pause in typing. No hint is the right outcome
                // there: a lookup that never ran says nothing about the domain, and null
                // keeps the Cloudflare offer open.
                .catch(() => {
                    if (!cancelled) setProvider(null);
                });
        }, 600);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [effectiveBase, strategy]);

    if (!state) {
        return (
            // The section's own heading, because none of it waits on the read: the setup
            // is recognizable and its place on the page is held while the state - which
            // re-checks DNS and looks up the public IP - is still on its way.
            <PageSection
                title={t("domainsSetup.title")}
                actions={
                    <div className="flex items-center gap-1.5">
                        {stepTitles(t).map((title) => (
                            <span
                                key={title}
                                className="h-1.5 w-6 rounded-full bg-border"
                                title={title}
                            />
                        ))}
                    </div>
                }
            >
                {loadError ? (
                    <>
                        <p
                            className={cn(
                                settingType.small,
                                "flex items-start gap-2 rounded-md border border-danger-edge bg-danger-soft px-3 py-2 text-danger-ink"
                            )}
                        >
                            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {loadError}
                        </p>
                        <Button size="sm" variant="secondary" className="w-fit" onClick={load}>
                            <RefreshCw className="size-4" /> {t("domains.tryAgain")}
                        </Button>
                    </>
                ) : (
                    // The shape of the first question: what it asks, the choices it
                    // lays out, and what picking one would mean.
                    <>
                        <div className="flex flex-col gap-1.5">
                            <Skeleton className="h-4 w-56" />
                            <Skeleton className="h-3 w-4/5" />
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {ENVIRONMENT_CHOICES.map((option) => (
                                <Skeleton key={option} className="h-16" />
                            ))}
                        </div>
                        <Skeleton className="h-10 w-full" />
                    </>
                )}
            </PageSection>
        );
    }

    const choice = strategiesFor(environment);
    const approaches = approachesFor(environment);

    function pickEnvironment(next: ServerEnvironment) {
        setEnvironment(next);
        // The recommendation is per environment, so a changed answer re-picks it -
        // otherwise step 2 would keep a choice that no longer fits the server.
        setStrategy(strategiesFor(next).recommended);
    }

    /** Drop the resumed answers and start again from what is actually saved. */
    function startOver() {
        if (!state) return;
        const answers = savedAnswers(state);
        clearSetupDraft();
        setResumed(false);
        setEnvironment(answers.environment);
        setStrategy(answers.strategy);
        setBaseDomain(answers.baseDomain);
        setZones(answers.zones);
        setDuckSub(answers.duckSub);
        setUseForDashboard(answers.useForDashboard);
        setDuckToken("");
        setError(null);
        setStep(0);
    }

    /**
     * Re-read what the server holds, after something the wizard did changed it. It never
     * rejects: this runs after the write it follows has already succeeded, and letting it
     * throw would unwind the caller - leaving the button that started it spinning over a
     * token that is, in fact, connected.
     */
    async function refresh() {
        try {
            applyState(await domainSetupStateAction());
        } catch (caught) {
            setError(
                caught instanceof Error ? caught.message : t("domainsSetup.errors.rereadFailed")
            );
        }
    }

    async function save() {
        setBusy(true);
        setError(null);
        // The action reports what it refused as `error`, but it can still reject outright
        // on an expired session or a dropped connection - and a Save button left spinning
        // and disabled is a dead end that only a reload gets out of.
        const result = await saveDomainSetupAction({
            environment,
            strategy,
            baseDomain,
            zones,
            duckdnsSubdomain: duckSub,
            duckdnsToken: duckToken,
            useForDashboard
        }).catch((caught: unknown) => ({
            state: null,
            error: caught instanceof Error ? caught.message : t("domainsSetup.errors.saveFailed")
        }));
        setBusy(false);
        if (!result.state || result.error) {
            setError(result.error ?? t("domainsSetup.errors.saveFailed"));
            return;
        }
        applyState(result.state);
        setZones(result.state.zones.zones.map((zone) => ({ ...zone })));
        // The server normalizes what it stored - a pasted URL becomes a bare domain, a
        // DuckDNS name loses its suffix - so the answers on screen are put back to the
        // ones it holds. Left as typed, they read as unsaved changes and step 2 would
        // resume from a draft the operator never made.
        setBaseDomain(result.state.zones.baseDomain);
        setDuckSub(result.state.domains.duckdnsSubdomain);
        setDuckToken("");
        // The answers now live on the server, so the local copy has nothing left to
        // protect and would only compete with what the operator changes from here.
        clearSetupDraft();
        setResumed(false);
        setStep(3);
    }

    return (
        <PageSection
            title={t("domainsSetup.title")}
            actions={
                <div className="flex items-center gap-1.5">
                    {/* The domain in use, on every step: the answer to "what is this
                        box on" was two steps deep before, so reopening the setup read
                        as though the domain had never been saved. */}
                    {state.zones.baseDomain && (
                        <Badge variant="neutral">{state.zones.baseDomain}</Badge>
                    )}
                    {stepTitles(t).map((title, index) => (
                        <span
                            key={title}
                            className={`h-1.5 w-6 rounded-full ${index <= step ? "bg-primary" : "bg-border"}`}
                            title={title}
                        />
                    ))}
                </div>
            }
        >
            {resumed && step <= 2 && (
                <div
                    className={cn(
                        settingType.small,
                        "flex items-center justify-between gap-2 rounded-md border border-border/60 bg-surface/40 px-3 py-2 text-muted-foreground"
                    )}
                >
                    <span>{t("domainsSetup.resumed")}</span>
                    <button
                        type="button"
                        onClick={startOver}
                        className="font-medium text-foreground underline-offset-2 hover:underline"
                    >
                        {t("domainsSetup.startOver")}
                    </button>
                </div>
            )}

            {step === 0 && (
                <EnvironmentStep
                    selected={environment}
                    detected={state.environment.detected}
                    onSelect={pickEnvironment}
                />
            )}

            {step === 1 && (
                <StrategyStep
                    environment={environment}
                    choice={choice}
                    approaches={approaches}
                    selected={strategy}
                    tunnelReady={state.cloudflareTunnelReady}
                    lanIp={state.lanIp}
                    gameRules={gameForwardRules(
                        state.gameServers,
                        state.portPolicy,
                        state.portBlocks
                    )}
                    onSelect={setStrategy}
                />
            )}

            {step === 2 && (
                <DomainStep
                    strategy={strategy}
                    baseDomain={baseDomain}
                    effectiveBase={effectiveBase}
                    zones={zones}
                    duckSub={duckSub}
                    duckToken={duckToken}
                    hasDuckToken={state.domains.hasDuckdnsToken}
                    useForDashboard={useForDashboard}
                    provider={provider}
                    connected={dnsConnected(provider, state)}
                    onBaseDomain={setBaseDomain}
                    onZones={setZones}
                    onDuckSub={setDuckSub}
                    onDuckToken={setDuckToken}
                    onUseForDashboard={setUseForDashboard}
                />
            )}

            {step === 3 && (
                <DnsStep
                    state={state}
                    publicIp={state.network.publicIp}
                    provider={provider}
                    onRefresh={refresh}
                />
            )}

            {error && (
                <p
                    className={cn(
                        settingType.small,
                        "flex items-start gap-2 rounded-md border border-danger-edge bg-danger-soft px-3 py-2 text-danger-ink"
                    )}
                >
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {error}
                </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setStep((current) => Math.max(0, current - 1))}
                    disabled={step === 0 || busy}
                >
                    <ChevronLeft className="size-4" /> {t("domainsSetup.back")}
                </Button>
                {step < 2 && (
                    // Nothing past here reads well without an answer: the exposure
                    // step would rank for a server it knows nothing about, promise
                    // forwarding rules and have no router to point at. Detection
                    // preselects a real answer whenever it managed one, so this
                    // only stops someone whose box could not be classified.
                    <Button
                        size="sm"
                        onClick={() => setStep((current) => current + 1)}
                        disabled={step === 0 && environment === "unknown"}
                    >
                        {t("domainsSetup.continue")}
                    </Button>
                )}
                {step === 2 && (
                    <Button
                        size="sm"
                        onClick={save}
                        disabled={busy || !domainFieldsOk(strategy, baseDomain, duckSub, zones)}
                    >
                        {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                        {busy ? tc("actions.saving") : t("domainsSetup.saveAndContinue")}
                    </Button>
                )}
                {step === 3 && (
                    <span
                        className={cn(settingType.body, "flex items-center gap-1.5 text-success")}
                    >
                        <CheckCircle2 className="size-4" /> {t("domainsSetup.saved")}
                    </span>
                )}
            </div>
        </PageSection>
    );
}

function EnvironmentStep({
    selected,
    detected,
    onSelect
}: {
    selected: ServerEnvironment;
    detected: ServerEnvironment;
    onSelect: (next: ServerEnvironment) => void;
}) {
    const t = useTranslations("admin");
    const tc = useTranslations("components");
    return (
        <div className="flex flex-col gap-3">
            <StepTitle
                title={t("domainsSetup.environment.title")}
                hint={
                    selected === "unknown"
                        ? t("domainsSetup.environment.hintPick")
                        : t("domainsSetup.environment.hint")
                }
            />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {ENVIRONMENT_CHOICES.map((option) => {
                    const meta = environmentWords(tc, option);
                    return (
                        <button
                            key={option}
                            type="button"
                            onClick={() => onSelect(option)}
                            className={`flex flex-col gap-1 rounded-md border p-3 text-start transition-colors ${
                                selected === option
                                    ? "border-primary bg-primary/5"
                                    : "border-border/60 hover:bg-muted/40"
                            }`}
                        >
                            <span
                                className={cn(
                                    settingType.body,
                                    "flex items-center gap-2 font-medium"
                                )}
                            >
                                {meta.label}
                                {detected === option && (
                                    <Badge variant="neutral">
                                        {t("domainsSetup.environment.detected")}
                                    </Badge>
                                )}
                            </span>
                            <span className={settingType.hint}>{meta.summary}</span>
                        </button>
                    );
                })}
            </div>
            <p
                className={cn(
                    settingType.small,
                    "rounded-md border border-border/60 bg-surface/40 px-3 py-2 text-muted-foreground"
                )}
            >
                {environmentWords(tc, selected).routing}
            </p>
        </div>
    );
}

/**
 * How traffic reaches this server, asked as two questions rather than five options.
 *
 * The first is the one the operator has an opinion about: open the ports, or let a
 * provider carry the traffic in. Both sides are stated with what they cost, because
 * "recommended" is not an answer to someone who does not want to touch their router -
 * and on a home line the router work is right there, brand and all, before they
 * commit to it. The provider list follows from that answer, so the five strategies
 * are never all on screen competing for a decision that has already been made.
 */
function StrategyStep({
    environment,
    choice,
    approaches,
    selected,
    tunnelReady,
    lanIp,
    gameRules,
    onSelect
}: {
    environment: ServerEnvironment;
    choice: StrategyChoice;
    approaches: ApproachChoice;
    selected: ExposureStrategy;
    /** A token that reaches an account. A DNS-only one cannot create a tunnel. */
    tunnelReady: boolean;
    /** What a forward would point at, for the router steps. */
    lanIp: string | null;
    /** Extra rules the deployment's game servers need, so the operator opens every
     *  port in one visit to the router rather than coming back for each server. */
    gameRules: readonly RouterForwardRule[];
    onSelect: (next: ExposureStrategy) => void;
}) {
    const t = useTranslations("admin");
    const approach = approachOf(selected);
    const picked = approaches.options.find((option) => option.id === approach);
    // Only this side's strategies, but the full list where a side somehow has none -
    // an empty step would be a dead end with a Continue button.
    const options = picked && picked.strategies.length > 0 ? picked.strategies : choice.options;
    // Only where a forward can actually work. A carrier-NAT line is a home line too,
    // and walking its operator through a router that cannot open a port for them is
    // the one thing worse than not offering the steps at all.
    const forwardable = environment === "home-nat";

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3">
                <StepTitle
                    title={t("domainsSetup.strategy.title")}
                    hint={t("domainsSetup.strategy.hint")}
                />
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {approaches.options.map((option) => {
                        const active = approach === option.id;
                        return (
                            <button
                                key={option.id}
                                type="button"
                                // Re-selecting the side already chosen keeps the
                                // strategy picked below it: the card is worth
                                // re-reading, and doing so must not undo a choice.
                                onClick={() => !active && onSelect(option.best)}
                                className={`flex flex-col gap-2 rounded-md border p-3 text-start transition-colors ${
                                    active
                                        ? "border-primary bg-primary/5"
                                        : "border-border/60 hover:bg-muted/40"
                                }`}
                            >
                                <span
                                    className={cn(
                                        settingType.body,
                                        "flex flex-wrap items-center gap-2 font-medium"
                                    )}
                                >
                                    {option.id === "tunnel" ? (
                                        <Cable className="size-4 text-primary" />
                                    ) : (
                                        <Router className="size-4 text-primary" />
                                    )}
                                    {approachWords(t, option.id).label}
                                    {option.id === approaches.recommended && (
                                        <Badge variant="success">
                                            <Sparkles className="size-3" />{" "}
                                            {t("domainsSetup.recommended")}
                                        </Badge>
                                    )}
                                </span>
                                <span className={settingType.hint}>
                                    {approachWords(t, option.id).summary}
                                </span>
                                <span className={cn(settingType.small, "flex flex-col gap-1")}>
                                    {approachWords(t, option.id).pros.map((line) => (
                                        <span
                                            key={line}
                                            className="flex items-start gap-1.5 text-muted-foreground"
                                        >
                                            <Check className="mt-0.5 size-3 shrink-0 text-success" />{" "}
                                            {line}
                                        </span>
                                    ))}
                                    {approachWords(t, option.id).cons.map((line) => (
                                        <span
                                            key={line}
                                            className="flex items-start gap-1.5 text-muted-foreground"
                                        >
                                            <Minus className="mt-0.5 size-3 shrink-0 text-warning" />{" "}
                                            {line}
                                        </span>
                                    ))}
                                </span>
                                {option.note && (
                                    <span className={cn(settingType.small, "text-warning")}>
                                        {strategyNote(t, option)}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
                {approach === "ports" && forwardable && (
                    <div
                        className={cn(
                            settingType.small,
                            "flex flex-col gap-2 rounded-md border border-border/60 bg-surface/40 px-3 py-2 text-muted-foreground"
                        )}
                    >
                        <p className="font-medium text-foreground">
                            {t("domainsSetup.strategy.routerTitle")}
                        </p>
                        <p>
                            {t("domainsSetup.strategy.routerBody", {
                                games:
                                    gameRules.length === 0
                                        ? "none"
                                        : gameRules.some((rule) => rule.endPort)
                                          ? "range"
                                          : gameRules.length === 1
                                            ? "port"
                                            : "ports"
                            })}
                        </p>
                        <RouterSteps
                            server={null}
                            lanIp={lanIp}
                            rules={[...FORWARD_RULES, ...gameRules]}
                        />
                    </div>
                )}
            </div>

            <div className="flex flex-col gap-3 border-t border-border/60 pt-3">
                <StepTitle
                    title={
                        approach === "tunnel"
                            ? t("domainsSetup.strategy.whichTunnel")
                            : t("domainsSetup.strategy.whichDomain")
                    }
                    hint={t("domainsSetup.strategy.ordered")}
                />
                <div className="flex flex-col gap-2">
                    {options.map((option) => {
                        const active = selected === option.id;
                        return (
                            <button
                                key={option.id}
                                type="button"
                                disabled={!option.available}
                                onClick={() => onSelect(option.id)}
                                className={`flex flex-col gap-1 rounded-md border p-3 text-start transition-colors ${
                                    active
                                        ? "border-primary bg-primary/5"
                                        : "border-border/60 hover:bg-muted/40"
                                } ${option.available ? "" : "cursor-not-allowed opacity-50"}`}
                            >
                                <span
                                    className={cn(
                                        settingType.body,
                                        "flex flex-wrap items-center gap-2 font-medium"
                                    )}
                                >
                                    {strategyWords(t, option.id).label}
                                    {option.id === choice.recommended ? (
                                        <Badge variant="success">
                                            <Sparkles className="size-3" />{" "}
                                            {t("domainsSetup.recommended")}
                                        </Badge>
                                    ) : (
                                        // The best on this side, said as such: the overall
                                        // recommendation sits on the other one, and a list
                                        // with no cue at all reads as five equal options.
                                        option.id === picked?.best && (
                                            <Badge variant="primary">
                                                {t("domainsSetup.strategy.best")}
                                            </Badge>
                                        )
                                    )}
                                    {option.meta.wildcard && (
                                        <Badge variant="neutral">
                                            {t("domainsSetup.strategy.wildcard")}
                                        </Badge>
                                    )}
                                    {option.id === "cloudflare-tunnel" && tunnelReady && (
                                        <Badge variant="neutral">
                                            {t("domainsSetup.strategy.tokenConnected")}
                                        </Badge>
                                    )}
                                </span>
                                <span className={settingType.hint}>
                                    {strategyWords(t, option.id).summary}
                                </span>
                                <span className={settingType.hint}>
                                    {t("domainsSetup.strategy.dependsOn", {
                                        value: strategyWords(t, option.id).dependency
                                    })}
                                </span>
                                {option.meta.requires.length > 0 && (
                                    <span className={settingType.hint}>
                                        {t("domainsSetup.strategy.needs", {
                                            value: strategyWords(t, option.id).requires.join(" - ")
                                        })}
                                    </span>
                                )}
                                {option.note && (
                                    <span
                                        className={cn(
                                            settingType.small,
                                            option.available ? "text-primary" : "text-warning"
                                        )}
                                    >
                                        {strategyNote(t, option)}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}

function DomainStep({
    strategy,
    baseDomain,
    effectiveBase,
    zones,
    duckSub,
    duckToken,
    hasDuckToken,
    useForDashboard,
    provider,
    connected,
    onBaseDomain,
    onZones,
    onDuckSub,
    onDuckToken,
    onUseForDashboard
}: {
    strategy: ExposureStrategy;
    baseDomain: string;
    effectiveBase: string;
    zones: ZoneRow[];
    duckSub: string;
    duckToken: string;
    hasDuckToken: boolean;
    useForDashboard: boolean;
    provider: DnsProviderInfo | null;
    connected: boolean;
    onBaseDomain: (next: string) => void;
    onZones: (next: ZoneRow[]) => void;
    onDuckSub: (next: string) => void;
    onDuckToken: (next: string) => void;
    onUseForDashboard: (next: boolean) => void;
}) {
    const t = useTranslations("admin");
    const meta = STRATEGY_META[strategy];

    function updateZone(index: number, patch: Partial<ZoneRow>) {
        onZones(zones.map((zone, position) => (position === index ? { ...zone, ...patch } : zone)));
    }

    function makePrimary(index: number) {
        const scope = zones[index]?.scope;
        if (!scope) return;
        onZones(
            zones.map((zone, position) =>
                zone.scope === scope ? { ...zone, primary: position === index } : zone
            )
        );
    }

    // Only a wildcard strategy has zones to lay out. A tunnel publishes each service
    // itself, so the domain lives with the tunnel's own credentials under Integrations
    // - asking for DNS records here would be asking for records that must not exist.
    if (!meta.wildcard) {
        return (
            <div className="flex flex-col gap-3">
                <StepTitle
                    title={
                        meta.needsDomain
                            ? t("domainsSetup.domain.integrationsTitle")
                            : t("domainsSetup.domain.nothingTitle")
                    }
                    hint={
                        meta.needsDomain
                            ? t("domainsSetup.domain.integrationsHint")
                            : t("domainsSetup.domain.nothingHint")
                    }
                />
                <p
                    className={cn(
                        settingType.small,
                        "rounded-md border border-border/60 bg-surface/40 px-3 py-2 text-muted-foreground"
                    )}
                >
                    {strategyWords(t, strategy).summary}
                </p>
                {meta.needsDomain ? (
                    <a
                        href="/admin/integrations"
                        className={cn(settingType.small, "w-fit text-primary hover:underline")}
                    >
                        {t("domainsSetup.domain.openIntegrations")}
                    </a>
                ) : (
                    <p className={settingType.hint}>{t("domainsSetup.domain.comeBack")}</p>
                )}
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-4">
            <StepTitle
                title={t("domainsSetup.domain.title")}
                hint={t("domainsSetup.domain.hint")}
            />

            {strategy === "duckdns" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        {t("domainsSetup.domain.duckSubdomain")}
                        <Input
                            value={duckSub}
                            onChange={(event) => onDuckSub(event.target.value)}
                            placeholder="mypolaris"
                            autoComplete="off"
                            aria-invalid={!duckSubdomainField(duckSub).ok}
                        />
                        {!duckSubdomainField(duckSub).ok ? (
                            <span className={settingType.error}>
                                {t("domainsSetup.errors.subdomainOnly")}
                            </span>
                        ) : null}
                    </label>
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        {t("domainsSetup.domain.token")}
                        <Input
                            type="password"
                            value={duckToken}
                            onChange={(event) => onDuckToken(event.target.value)}
                            placeholder={
                                hasDuckToken
                                    ? t("domains.duckdns.tokenSaved")
                                    : t("domains.duckdns.tokenPlaceholder")
                            }
                            autoComplete="off"
                        />
                    </label>
                </div>
            ) : (
                <label className={cn(settingType.body, "flex flex-col gap-1")}>
                    {t("domainsSetup.domain.baseDomain")}
                    <Input
                        value={baseDomain}
                        onChange={(event) => onBaseDomain(event.target.value)}
                        placeholder="example.com"
                        autoComplete="off"
                        aria-invalid={!baseDomainField(baseDomain).ok}
                    />
                    {!baseDomainField(baseDomain).ok ? (
                        <span className={settingType.error}>
                            {t("domainsSetup.domain.invalidBaseDomain")}
                        </span>
                    ) : null}
                    <span className={settingType.hint}>
                        {t("domainsSetup.domain.baseDomainHint")}
                    </span>
                </label>
            )}

            {provider && (
                <ProviderHint provider={provider} connected={connected} />
            )}

            <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                    <span className={cn(settingType.body, "font-medium")}>
                        {t("domainsSetup.domain.zones")}
                    </span>
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                            onZones([...zones, { label: "", scope: "deploy", primary: false }])
                        }
                    >
                        <Plus className="size-4" /> {t("domainsSetup.domain.addZone")}
                    </Button>
                </div>
                {zones.map((zone, index) => (
                    <div
                        key={index}
                        className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 p-2"
                    >
                        <Input
                            value={zone.label}
                            onChange={(event) => updateZone(index, { label: event.target.value })}
                            placeholder="plr"
                            autoComplete="off"
                            className="w-28"
                            aria-invalid={!zoneLabelOk(zone.label)}
                            aria-label={t("domainsSetup.domain.zones")}
                        />
                        <Select
                            value={zone.scope}
                            onValueChange={(value) =>
                                updateZone(index, { scope: value as ZoneRow["scope"] })
                            }
                            options={[
                                { value: "polaris", label: t("domainsSetup.domain.scopePolaris") },
                                { value: "deploy", label: t("domainsSetup.domain.scopeDeploy") }
                            ]}
                            className="w-44"
                        />
                        <code className="min-w-0 flex-[1_1_16rem] truncate text-xs text-muted-foreground">
                            {effectiveBase
                                ? `*.${zone.label ? `${zone.label}.` : ""}${effectiveBase}`
                                : t("domainsSetup.domain.enterDomain")}
                        </code>
                        {zone.primary ? (
                            <Badge variant="neutral">{t("domainsSetup.domain.default")}</Badge>
                        ) : (
                            <Button
                                className="ms-auto"
                                size="sm"
                                variant="ghost"
                                onClick={() => makePrimary(index)}
                            >
                                {t("domainsSetup.domain.makeDefault")}
                            </Button>
                        )}
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                                onZones(zones.filter((_, position) => position !== index))
                            }
                            aria-label={t("domainsSetup.domain.removeZone")}
                        >
                            <Trash2 className="size-4" />
                        </Button>
                        {!zoneLabelOk(zone.label) ? (
                            <span className={cn(settingType.error, "basis-full")}>
                                {t("domainsSetup.domain.invalidZoneLabel")}
                            </span>
                        ) : null}
                    </div>
                ))}
                <p className={settingType.hint}>{t("domainsSetup.domain.zonesHint")}</p>
            </div>

            {/* Only offered while there is a Polaris zone to move onto: with the zone
                removed the choice could never be carried out, and a checkbox that does
                nothing is worse than no checkbox. */}
            {effectiveBase && zones.some((zone) => zone.scope === "polaris") && (
                <div className="flex flex-col gap-1">
                    <label className={cn(settingType.body, "flex items-center gap-2")}>
                        <Checkbox
                            checked={useForDashboard}
                            onChange={(event) => onUseForDashboard(event.target.checked)}
                        />
                        {t("domainsSetup.domain.useForDashboard")}
                    </label>
                    <span className={settingType.hint}>
                        {t("domainsSetup.domain.useForDashboardHint")}
                    </span>
                </div>
            )}
        </div>
    );
}

function DnsStep({
    state,
    publicIp,
    provider,
    onRefresh
}: {
    state: DomainSetupState;
    publicIp: string | null;
    provider: DnsProviderInfo | null;
    onRefresh: () => Promise<void>;
}) {
    const t = useTranslations("admin");
    const [report, setReport] = useState<ZoneDnsReport | null>(null);
    const [conflicts, setConflicts] = useState<ZoneDnsProvisionResult["conflicts"]>([]);
    const [busy, setBusy] = useState<"check" | "create" | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const [connecting, setConnecting] = useState(false);

    /** The check itself, without the button state: creating the records runs it too. */
    async function runCheck() {
        try {
            setReport(await checkZoneDnsAction());
        } catch (caught) {
            // Without this the buttons stay disabled forever on any failure, leaving
            // the operator on a dead final step with nothing said.
            setMessage(
                caught instanceof Error ? caught.message : t("domainsSetup.errors.checkFailed")
            );
        }
    }

    async function check() {
        setBusy("check");
        setMessage(null);
        try {
            await runCheck();
        } finally {
            setBusy(null);
        }
    }

    // `overwrite` is only ever true on the second press, after the conflicting records
    // below have been shown: repointing a name the operator already uses - the apex of
    // their domain, when a zone has an empty label - takes whatever is there offline.
    async function create(overwrite = false) {
        setBusy("create");
        setMessage(null);
        // Held across the check and the re-read below, not just the write: those are DNS
        // resolution and an HTTP probe per zone, seconds in which a live button would
        // take a second press as another provision run.
        try {
            const result = await provisionZoneDnsAction({ overwrite }).catch((caught: unknown) => ({
                created: [],
                replaced: [],
                unchanged: [],
                conflicts: [],
                failed: [],
                error:
                    caught instanceof Error ? caught.message : t("domainsSetup.errors.createFailed")
            }));
            if (result.error) {
                setMessage(result.error);
                return;
            }
            setConflicts(result.conflicts);
            // A run where every record was already right is the good outcome, not a
            // failure: counting only what changed would report "0 created, 0 repointed"
            // and read like the button did nothing.
            const parts = [
                ...(result.created.length > 0
                    ? [t("domainsSetup.dns.created", { count: result.created.length })]
                    : []),
                ...(result.replaced.length > 0
                    ? [t("domainsSetup.dns.repointed", { count: result.replaced.length })]
                    : []),
                ...(result.unchanged.length > 0
                    ? [t("domainsSetup.dns.alreadyCorrect", { count: result.unchanged.length })]
                    : []),
                ...(result.conflicts.length > 0
                    ? [t("domainsSetup.dns.leftAlone", { count: result.conflicts.length })]
                    : []),
                ...(result.failed.length > 0
                    ? [
                          t("domainsSetup.dns.failed", {
                              names: result.failed.map((entry) => entry.name).join(", ")
                          })
                      ]
                    : [])
            ];
            setMessage(
                parts.length > 0
                    ? t("domainsSetup.dns.summary", { parts: parts.join(", ") })
                    : t("domainsSetup.dns.nothingToDo")
            );
            await runCheck();
            // The check above is where a zone is first seen answering, which is what
            // moves the dashboard onto it - so what the server holds has just changed
            // under the rest of the page, and only a re-read tells it.
            await onRefresh();
        } finally {
            setBusy(null);
        }
    }

    // Checking is what records the zone as resolving here, and Polaris only hands out
    // links on a zone it has seen resolve - so it runs on its own instead of waiting
    // for a button, which the DuckDNS path below does not even show.
    useEffect(() => {
        if (state.records.length > 0) void check();
    }, [state.records.length]);

    // DuckDNS manages one record - the subdomain's IP - and answers for everything
    // under it, so listing per-zone A records would ask for records that cannot be
    // created (and "Create them on Cloudflare" would fail on a domain that is not
    // theirs). Polaris keeps that one record pointed here on its own.
    const duckdns = state.zones.baseDomain.endsWith(".duckdns.org");

    if (state.records.length === 0 || duckdns) {
        return (
            <div className="flex flex-col gap-3">
                <StepTitle
                    title={t("domainsSetup.dns.doneTitle")}
                    hint={
                        duckdns
                            ? t("domainsSetup.dns.duckdnsHint")
                            : t("domainsSetup.dns.noRecordsHint")
                    }
                />
                <p
                    className={cn(
                        settingType.small,
                        "rounded-md border border-success-edge bg-success-soft px-3 py-2 text-muted-foreground"
                    )}
                >
                    {duckdns
                        ? t("domainsSetup.dns.duckdnsBody", { domain: state.zones.baseDomain })
                        : t("domainsSetup.dns.noRecordsBody")}
                </p>
                {duckdns && (
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={check}
                            disabled={busy !== null}
                        >
                            <RefreshCw
                                className={`size-4 ${busy === "check" ? "animate-spin" : ""}`}
                            />{" "}
                            {t("domainsSetup.dns.check")}
                        </Button>
                        {message && <span className={settingType.hint}>{message}</span>}
                    </div>
                )}
                {duckdns && (
                    <ZoneResults
                        report={report}
                        gameRules={gameForwardRules(
                            state.gameServers,
                            state.portPolicy,
                            state.portBlocks
                        )}
                    />
                )}
            </div>
        );
    }

    // Automation is only offered where it can work: at a host Polaris can write to. On
    // any other the button could only ever fail, and the hint above already points at
    // the panel that can. An undetected provider keeps the offer - a lookup that failed
    // is not evidence of where the domain is.
    const possible = provider === null || provider.automatable;
    const connected = dnsConnected(provider, state);
    const host = dnsHost(provider?.id);
    // Proven, not assumed: a zone counts as done only once the check has seen both of
    // its names answer with this server's address.
    const done = new Map(
        [...(report?.zones ?? []), ...(report?.gameZones ?? [])].map((zone) => [
            zone.wildcard,
            zone.ok
        ])
    );
    // The zones proper decide whether the layout is verified, exactly as before. A
    // game's wildcard is counted here only so the step keeps offering to create it -
    // it is not part of what makes the domain work, it is what keeps a zone from
    // filling up one record per game server.
    const zonesVerified =
        report !== null && report.zones.length > 0 && report.zones.every((zone) => zone.ok);
    const verified = zonesVerified && (report?.gameZones ?? []).every((zone) => zone.ok);

    return (
        <div className="flex flex-col gap-3">
            <StepTitle
                title={verified ? t("domainsSetup.dns.inPlace") : t("domainsSetup.dns.create")}
                hint={
                    verified
                        ? t("domainsSetup.dns.inPlaceHint", { domain: state.zones.baseDomain })
                        : publicIp
                          ? t("domainsSetup.dns.pointAt", { ip: publicIp })
                          : t("domainsSetup.dns.noPublicIp")
                }
            />
            <DnsRecordTable
                records={[
                    ...state.records.flatMap((record) =>
                        [record.host, record.wildcard].map((name) => ({
                            type: "A",
                            name,
                            value: publicIp,
                            valueFallback: t("domainsSetup.dns.yourPublicIp"),
                            status:
                                done.get(record.wildcard) === true
                                    ? ("done" as const)
                                    : ("waiting" as const)
                        }))
                    ),
                    // One per game, and said as such: an operator who has never deployed a
                    // game server has no reason to guess what `*.mc` is for. Without it
                    // every server writes a record of its own, which is the thing that
                    // fills a zone up.
                    ...state.gameRecords.map((record) => ({
                        type: "A",
                        name: record.wildcard,
                        value: publicIp,
                        valueFallback: t("domainsSetup.dns.yourPublicIp"),
                        status:
                            done.get(record.wildcard) === true
                                ? ("done" as const)
                                : ("waiting" as const),
                        note: t("domainsSetup.dns.gameNote", { game: record.game })
                    }))
                ]}
            />

            {provider && (
                <ProviderHint provider={provider} connected={dnsConnected(provider, state)} />
            )}

            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" onClick={check} disabled={busy !== null}>
                    <RefreshCw className={`size-4 ${busy === "check" ? "animate-spin" : ""}`} />{" "}
                    {t("domainsSetup.dns.check")}
                </Button>
                {/* Withdrawn once every zone answers with this server's address: there is
                    nothing left to create, and a live button there invites a second run
                    whose only possible outcome is "already correct". Any zone still
                    pending brings it back, since that one does have records to write. */}
                {possible &&
                    !verified &&
                    (connected ? (
                        <Button size="sm" onClick={() => create()} disabled={busy !== null}>
                            <Globe className="size-4" />{" "}
                            {provider?.label
                                ? t("domainsSetup.dns.createAt", { provider: provider.label })
                                : t("domainsSetup.dns.createForMe")}
                        </Button>
                    ) : (
                        <Button
                            size="sm"
                            onClick={() => setConnecting(true)}
                            disabled={busy !== null || connecting}
                        >
                            <Globe className="size-4" /> {t("domainsSetup.dns.createForMe")}
                        </Button>
                    ))}
            </div>

            {/* The token is asked for here rather than under Integrations: it is the
                same token either way, and a detour into another page mid-setup is
                where operators put the domain down and do not come back. */}
            {connecting && !connected && host && (
                <div className="rounded-md border border-primary/30 bg-primary/5 p-3">
                    <DnsAccountForm
                        fixed={host.id}
                        submitLabel={t("domainsSetup.cloudflare.connect")}
                        onConnected={async () => {
                            await onRefresh();
                            await create();
                        }}
                    />
                </div>
            )}
            {connecting && !connected && !host && (
                <CloudflareConnect
                    zone={provider?.zone ?? state.zones.baseDomain}
                    onConnected={async () => {
                        // The panel disappears on its own once the refreshed state says
                        // the token is connected, so the records are created straight
                        // away rather than behind a second button.
                        await onRefresh();
                        await create();
                    }}
                />
            )}

            {message && <p className={settingType.hint}>{message}</p>}

            {conflicts.length > 0 && (
                <div
                    className={cn(
                        settingType.small,
                        "flex flex-col gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2"
                    )}
                >
                    <span className="flex items-start gap-2 text-muted-foreground">
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
                        {t("domainsSetup.dns.conflicts")}
                    </span>
                    <ul className="flex flex-col gap-0.5 ps-5 text-muted-foreground">
                        {conflicts.map((conflict) => (
                            <li key={conflict.name}>
                                <code>{conflict.name}</code> -{" "}
                                {conflict.content || t("domainsSetup.dns.unknownAddress")}
                            </li>
                        ))}
                    </ul>
                    <Button
                        size="sm"
                        variant="secondary"
                        className="w-fit"
                        onClick={() => create(true)}
                        disabled={busy !== null}
                    >
                        {t("domainsSetup.dns.overwrite")}
                    </Button>
                </div>
            )}

            <ZoneResults
                report={report}
                gameRules={gameForwardRules(state.gameServers, state.portPolicy, state.portBlocks)}
            />
        </div>
    );
}

/** Whether an account is connected where this domain's records are. With the provider
 *  unknown any account may be the one, and writing the records finds out. */
function dnsConnected(
    provider: DnsProviderInfo | null,
    state: Pick<DomainSetupState, "cloudflareConnected" | "dnsHosts">
): boolean {
    if (!provider?.id) return state.cloudflareConnected || state.dnsHosts.length > 0;
    return provider.id === "cloudflare"
        ? state.cloudflareConnected
        : state.dnsHosts.includes(provider.id);
}

/**
 * Connect a Cloudflare API token without leaving the setup, then hand back so the
 * records can be written. The link opens Cloudflare's own token form with the two
 * permissions Polaris needs already ticked, so the operator creates it, pastes it
 * back, and never picks anything out of a permission tree.
 *
 * The token is only ever sent to the server, which stores it encrypted; nothing here
 * keeps a copy once it has been accepted.
 */
function CloudflareConnect({
    zone,
    onConnected
}: {
    zone: string;
    onConnected: () => Promise<void>;
}) {
    const t = useTranslations("admin");
    const [token, setToken] = useState("");
    const [accounts, setAccounts] = useState<Array<{ id: string; name: string }>>([]);
    const [accountId, setAccountId] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function connect() {
        setBusy(true);
        setError(null);
        const result = await connectCloudflareAccountAction({
            token,
            // The setup only ever needs to write records, and the link beside this
            // field asks Cloudflare for exactly that - so connecting it as anything
            // wider would reject the token it just told the operator to create.
            scope: "dns",
            ...(accountId ? { accountId } : {})
        }).catch((caught: unknown) => ({
            error:
                caught instanceof Error ? caught.message : t("domainsSetup.errors.connectFailed"),
            connected: false,
            accounts: []
        }));
        if (result.error) {
            setError(result.error);
            setBusy(false);
            return;
        }
        if (!result.connected) {
            // The token reaches several accounts and Cloudflare will not pick one for
            // us: ask which, then connect again with the answer.
            const options = result.accounts ?? [];
            setAccounts(options);
            if (options[0]) setAccountId(options[0].id);
            setBusy(false);
            return;
        }
        setToken("");
        try {
            // The token is stored by this point, so whatever happens next must not leave
            // the button spinning: on a reload the account is connected and nothing on
            // screen would explain why pressing it did nothing.
            await onConnected();
        } finally {
            setBusy(false);
        }
    }

    return (
        <div
            className={cn(
                settingType.small,
                "flex flex-col gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2"
            )}
        >
            <span className="text-muted-foreground">
                {t.rich("domainsSetup.cloudflare.intro", {
                    zone: zone ? (
                        <code key="zone">{zone}</code>
                    ) : (
                        t("domainsSetup.cloudflare.yourDomain")
                    )
                })}
            </span>
            <a
                href={CLOUDFLARE_DNS_TOKEN_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex w-fit items-center gap-1 font-medium text-primary hover:underline"
            >
                {t("domainsSetup.cloudflare.createToken")} <ExternalLink className="size-3" />
            </a>
            <Input
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder={t("domainsSetup.cloudflare.tokenPlaceholder")}
                autoComplete="off"
            />
            {accounts.length > 0 && (
                <label className="flex flex-col gap-1 text-muted-foreground">
                    {t("domainsSetup.cloudflare.pickAccount")}
                    <Select
                        value={accountId}
                        onValueChange={setAccountId}
                        options={accounts.map((account) => ({
                            value: account.id,
                            label: account.name
                        }))}
                    />
                </label>
            )}
            {error && <p className="text-danger">{error}</p>}
            <div className="flex justify-end">
                <Button size="sm" onClick={connect} disabled={busy || !token.trim()}>
                    {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                    {accounts.length > 0
                        ? t("domainsSetup.cloudflare.useAccount")
                        : t("domainsSetup.cloudflare.connect")}
                </Button>
            </div>
        </div>
    );
}

/**
 * What the domain's own DNS provider means for this setup. Three outcomes, in order of
 * how little work is left for the operator: Polaris can create the records itself,
 * Polaris could once a token is connected, or here is the panel where they are created.
 * A provider Polaris does not recognize still names its nameservers - that is usually
 * enough for the operator to recognize who they are with.
 */
function ProviderHint({
    provider,
    connected
}: {
    provider: DnsProviderInfo;
    connected: boolean;
}) {
    const t = useTranslations("admin");
    const automated = provider.automatable && connected;
    return (
        <div
            className={cn(
                settingType.small,
                "flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2",
                automated ? "border-success-edge bg-success-soft" : "border-border/60 bg-surface/40"
            )}
        >
            <span className="flex items-center gap-2 text-muted-foreground">
                <Globe
                    className={`size-3.5 shrink-0 ${automated ? "text-success" : "text-muted-foreground"}`}
                />
                {provider.label ? (
                    <span>
                        {t.rich(
                            automated
                                ? "domainsSetup.provider.automated"
                                : provider.automatable
                                  ? "domainsSetup.provider.automatable"
                                  : "domainsSetup.provider.manual",
                            {
                                provider: provider.label,
                                zone: provider.zone,
                                b: (chunks) => (
                                    <b key="b" className="font-medium text-foreground">
                                        {chunks}
                                    </b>
                                ),
                                code: (chunks) => <code key="code">{chunks}</code>
                            }
                        )}
                    </span>
                ) : (
                    <span>
                        {t.rich("domainsSetup.provider.unknown", {
                            zone: <code key="zone">{provider.zone}</code>,
                            nameserver: <code key="ns">{provider.nameservers[0]}</code>
                        })}
                    </span>
                )}
            </span>
            {provider.url && (
                <a
                    href={provider.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="flex items-center gap-1 font-medium text-primary hover:underline"
                >
                    {t("domainsSetup.provider.open", { provider: provider.label ?? "" })}{" "}
                    <ExternalLink className="size-3" />
                </a>
            )}
        </div>
    );
}

/** What the last check saw for each zone - the proof the records are really there. */
function ZoneResults({
    report,
    gameRules = []
}: {
    report: ZoneDnsReport | null;
    /** Forwarding rules the game servers need, carried down so the router steps ask
     *  for every port at once rather than sending the operator back a second time. */
    gameRules?: readonly RouterForwardRule[];
}) {
    return (
        <>
            {[...(report?.zones ?? []), ...(report?.gameZones ?? [])].map((zone) => (
                <p
                    key={zone.wildcard}
                    className={cn(
                        settingType.small,
                        "flex items-start gap-2 rounded-md border px-3 py-2",
                        zone.ok
                            ? "border-success-edge bg-success-soft text-muted-foreground"
                            : "border-warning-edge bg-warning-soft text-muted-foreground"
                    )}
                >
                    {zone.ok ? (
                        <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />
                    ) : (
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
                    )}
                    <span>
                        <code>{zone.wildcard}</code> - {zone.detail}
                    </span>
                </p>
            ))}
            {report?.router && !report.router.ok ? (
                <RouterAdviceNote advice={report.router} gameRules={gameRules} />
            ) : null}
        </>
    );
}

/** What is left to do outside Polaris. Shown only when there is something to do:
 *  the records being right is already reported above, and repeating "and the router
 *  is fine too" for every check would bury the case that needs acting on. */
function RouterAdviceNote({
    advice,
    gameRules = []
}: {
    advice: NonNullable<ZoneDnsReport["router"]>;
    gameRules?: readonly RouterForwardRule[];
}) {
    const t = useTranslations("admin");
    const danger = advice.level === "danger";
    return (
        <div
            className={cn(
                settingType.small,
                "flex items-start gap-2 rounded-md border px-3 py-2",
                danger ? "border-danger-edge bg-danger-soft" : "border-warning-edge bg-warning-soft"
            )}
        >
            <TriangleAlert
                className={`mt-0.5 size-3.5 shrink-0 ${danger ? "text-danger" : "text-warning"}`}
            />
            <div className="flex flex-col gap-1 text-muted-foreground">
                <p className="font-medium text-foreground">{advice.title}</p>
                <p>{advice.detail}</p>
                {advice.steps.length > 0 && (
                    <ol className="ms-4 list-decimal">
                        {advice.steps.map((step) => (
                            <li key={step}>{step}</li>
                        ))}
                    </ol>
                )}
                {advice.key === "cert:untrusted" ? (
                    <Link
                        href={`/admin/domains/certificates#${CERTIFICATE_CONTACT_ID}`}
                        className="w-fit text-primary underline-offset-2 hover:underline"
                    >
                        {t("domainsSetup.certificateContactLink")}
                    </Link>
                ) : null}
                {advice.forward && (
                    <RouterSteps
                        server={advice.server}
                        lanIp={advice.lanIp}
                        rules={[...FORWARD_RULES, ...gameRules]}
                    />
                )}
            </div>
        </div>
    );
}

function StepTitle({ title, hint }: { title: string; hint: string }) {
    return (
        <div className="flex flex-col gap-0.5">
            <h3 className="text-sm font-medium">{title}</h3>
            <p className={settingType.hint}>{hint}</p>
        </div>
    );
}
