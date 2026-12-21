"use client";

/**
 * Add a site: the name and where the server answers, with encryption and the oldest TLS
 * disclosed under Advanced. It validates as the person types against the same normalizer
 * the server action runs, and an emptied field is incomplete (a `*`, a disabled submit),
 * never "not valid".
 */

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Input, Select } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    DEFAULT_MIN_TLS,
    MIN_TLS_VERSIONS,
    SITE_MODES,
    isTunnelTarget,
    normalizeOrigin,
    normalizeSiteHostname,
    originScheme,
    type MinTls,
    type SiteMode,
    type TlsMode
} from "@/lib/firewall/protected-site";
import { createSiteAction } from "./actions";

export function SiteForm() {
    const t = useTranslations("firewall");
    const router = useRouter();
    const [hostname, setHostname] = useState("");
    const [origin, setOrigin] = useState("");
    const [mode, setMode] = useState<SiteMode>("dns");
    const [advanced, setAdvanced] = useState(false);
    const [tlsMode, setTlsMode] = useState<TlsMode | "">("");
    const [minTls, setMinTls] = useState<MinTls>(DEFAULT_MIN_TLS);
    const [error, setError] = useState<string | null>(null);
    const [pending, start] = useTransition();

    const name = normalizeSiteHostname(hostname);
    const target = normalizeOrigin(origin);
    const sameName = name !== null && target !== null && target.host === name;
    // An origin typed as http:// with a chosen HTTPS mode (or the reverse) disagrees.
    const schemeClash = target !== null && tlsMode !== "" && originScheme(tlsMode) !== target.scheme;
    const hostnameProblem = hostname.trim() !== "" && name === null;
    // A tunnel origin is typed as the origin's own machine sees it, so a private address
    // is welcome; it has to be a name or an IPv4 address the connector can dial.
    const targetClash = mode === "tunnel" && target !== null && !isTunnelTarget(target.host);
    const originProblem = origin.trim() !== "" && (target === null || sameName || targetClash);
    const ready = name !== null && target !== null && !sameName && !schemeClash && !targetClash;

    function submit(): void {
        if (!ready || pending) return;
        setError(null);
        start(async () => {
            const result = await createSiteAction({
                hostname,
                origin,
                mode,
                tlsMode: tlsMode === "" ? undefined : tlsMode,
                minTls
            });
            if (result.ok)
                router.push(`/firewall/sites/${result.id}/${result.mode === "tunnel" ? "connector" : "dns"}`);
            else setError(result.error);
        });
    }

    return (
        <form
            className="flex max-w-xl flex-col gap-4"
            onSubmit={(event) => {
                event.preventDefault();
                submit();
            }}
        >
            <label className="flex flex-col gap-1.5 text-sm">
                <span>
                    {t("sites.new.hostname")} <span aria-hidden="true">*</span>
                </span>
                <Input
                    value={hostname}
                    autoFocus
                    required
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={t("sites.new.hostnamePlaceholder")}
                    aria-invalid={hostnameProblem ? true : undefined}
                    onChange={(event) => setHostname(event.target.value)}
                />
                <span
                    className={hostnameProblem ? "text-xs text-danger" : "text-xs text-muted-foreground"}
                >
                    {hostnameProblem ? t("sites.errors.invalid") : t("sites.new.hostnameHint")}
                </span>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
                <span>
                    {t("sites.new.origin")} <span aria-hidden="true">*</span>
                </span>
                <Input
                    value={origin}
                    required
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={t("sites.new.originPlaceholder")}
                    aria-invalid={originProblem ? true : undefined}
                    onChange={(event) => setOrigin(event.target.value)}
                />
                <span
                    className={originProblem ? "text-xs text-danger" : "text-xs text-muted-foreground"}
                >
                    {originProblem
                        ? t("sites.errors.invalid")
                        : mode === "tunnel"
                          ? t("sites.new.originHintTunnel")
                          : t("sites.new.originHint")}
                </span>
            </label>
            <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-medium">{t("sites.new.method")}</legend>
                {SITE_MODES.map((option) => (
                    <label
                        key={option}
                        className={`flex min-w-0 cursor-pointer items-start gap-3 rounded-md border px-3 py-2 text-sm ${
                            mode === option ? "border-primary" : "border-border"
                        }`}
                    >
                        <input
                            type="radio"
                            name="site-method"
                            value={option}
                            checked={mode === option}
                            className="mt-1 shrink-0"
                            onChange={() => {
                                setMode(option);
                                if (option === "tunnel" && tlsMode === "strict") setTlsMode("");
                            }}
                        />
                        <span className="flex min-w-0 flex-col gap-0.5">
                            <span>{t(option === "dns" ? "sites.new.methodDns" : "sites.new.methodTunnel")}</span>
                            <span className="text-xs text-muted-foreground">
                                {t(option === "dns" ? "sites.new.methodDnsHint" : "sites.new.methodTunnelHint")}
                            </span>
                        </span>
                    </label>
                ))}
            </fieldset>
            <div>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-expanded={advanced}
                    onClick={() => setAdvanced((open) => !open)}
                >
                    {t("sites.new.advanced")}
                </Button>
            </div>
            {advanced ? (
                <div className="flex flex-col gap-4 rounded-md border border-border p-3">
                    <div className="flex flex-col gap-1.5 text-sm">
                        <span>{t("sites.new.tls")}</span>
                        <Select
                            value={tlsMode === "" ? (target?.scheme === "http" ? "flexible" : "full") : tlsMode}
                            aria-label={t("sites.new.tls")}
                            options={[
                                { value: "flexible", label: t("sites.new.tlsFlexible") },
                                { value: "full", label: t("sites.new.tlsFull") },
                                ...(mode === "tunnel"
                                    ? []
                                    : [{ value: "strict", label: t("sites.new.tlsStrict") }])
                            ]}
                            onValueChange={(value) => setTlsMode(value as TlsMode)}
                        />
                        <span
                            className={
                                schemeClash ? "text-xs text-danger" : "text-xs text-muted-foreground"
                            }
                        >
                            {schemeClash ? t("sites.errors.invalid") : t("sites.new.tlsHint")}
                        </span>
                    </div>
                    <div className="flex flex-col gap-1.5 text-sm">
                        <span>{t("sites.new.minTls")}</span>
                        <Select
                            value={minTls}
                            aria-label={t("sites.new.minTls")}
                            options={MIN_TLS_VERSIONS.map((version) => ({
                                value: version,
                                label: version
                            }))}
                            onValueChange={(value) => setMinTls(value as MinTls)}
                        />
                        <span className="text-xs text-muted-foreground">
                            {t("sites.new.minTlsHint")}
                        </span>
                    </div>
                </div>
            ) : null}
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            <div>
                <Button type="submit" aria-disabled={!ready || pending} disabled={!ready || pending}>
                    {pending ? t("sites.new.adding") : t("sites.new.submit")}
                </Button>
            </div>
        </form>
    );
}
