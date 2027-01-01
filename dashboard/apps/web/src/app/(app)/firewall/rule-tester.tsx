"use client";

/**
 * A made-up request, put to everything that covers this scope: what the visitor would
 * meet, and which rule or check decides it. Nothing is sent anywhere.
 */

import { localizeManaged } from "./waf-words";
import { useState, useTransition } from "react";
import { FlaskConical, Loader2 } from "lucide-react";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { regionName } from "@/components/rules/value-pickers";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { testWafRequestAction, type WafTestResult } from "./test-actions";
import { isIpAddress, WAF_MANAGED_RULES, type WafScopeType } from "@polaris/core";
import { testedAddress, testedHeaders, WAF_TEST_METHODS } from "@/lib/waf-test-schema";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Textarea
} from "@polaris/ui";

type Words = NamespaceTranslator<"firewall">;
type Step = WafTestResult["steps"][number];

const TONE = {
    allow: "success",
    block: "danger",
    challenge: "warning",
    login: "primary"
} as const;

/** What a check found, in the reader's words where the catalog has them. */
function foundText(step: Step, t: Words): string | null {
    if (step.check === "custom") return step.ruleName ?? (step.above ? t("tester.above") : null);
    if (step.check === "managed") {
        const managed = WAF_MANAGED_RULES.find((rule) =>
            rule.rules.some((entry) => entry.name === step.found)
        );
        return managed ? localizeManaged(managed, t).label : (step.found ?? null);
    }
    return step.found || null;
}

export function RuleTester({ scopeType, scopeId }: { scopeType: WafScopeType; scopeId: string }) {
    const t = useTranslations("firewall");
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button type="button" variant="outline" onClick={() => setOpen(true)}>
                <FlaskConical className="size-4 shrink-0" aria-hidden="true" />
                {t("tester.open")}
            </Button>
            {open ? (
                <TesterDialog
                    scopeType={scopeType}
                    scopeId={scopeId}
                    onClose={() => setOpen(false)}
                />
            ) : null}
        </>
    );
}

function TesterDialog({
    scopeType,
    scopeId,
    onClose
}: {
    scopeType: WafScopeType;
    scopeId: string;
    onClose: () => void;
}) {
    const t = useTranslations("firewall");
    const [url, setUrl] = useState("");
    const [method, setMethod] = useState<(typeof WAF_TEST_METHODS)[number]>("GET");
    const [ip, setIp] = useState("");
    const [userAgent, setUserAgent] = useState(() => navigator.userAgent);
    const [headers, setHeaders] = useState("");
    const [result, setResult] = useState<WafTestResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [testing, startTesting] = useTransition();

    const badUrl = url.trim() !== "" && testedAddress(url) === null;
    const badIp = ip.trim() !== "" && !isIpAddress(ip.trim());
    const badHeaders = testedHeaders(headers) === null;
    const ready = url.trim() !== "" && ip.trim() !== "" && !badUrl && !badIp && !badHeaders;

    /** An answer is about the request it was given, so changing that clears it. */
    const edit =
        <T,>(set: (value: T) => void) =>
        (value: T) => {
            set(value);
            setResult(null);
            setError(null);
        };

    const test = () => {
        if (!ready || testing) return;
        startTesting(async () => {
            const answer = await testWafRequestAction({
                scopeType,
                scopeId,
                url,
                method,
                ip,
                userAgent,
                headers
            }).catch(() => ({ error: t("tester.failed") }));
            setResult("result" in answer ? (answer.result ?? null) : null);
            setError(answer.error ?? null);
        });
    };

    return (
        <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="max-w-xl" aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle>{t("tester.title")}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        test();
                    }}
                >
                    <div className="flex flex-wrap gap-2">
                        <Field label={t("tester.method")} className="w-28">
                            <Select
                                value={method}
                                aria-label={t("tester.method")}
                                options={WAF_TEST_METHODS.map((value) => ({ value, label: value }))}
                                onValueChange={(value) => edit(setMethod)(value as typeof method)}
                            />
                        </Field>
                        <Field
                            label={`${t("tester.url")} *`}
                            className="min-w-0 flex-1 basis-56"
                            error={badUrl ? t("tester.badUrl") : null}
                        >
                            <Input
                                autoFocus
                                value={url}
                                aria-label={t("tester.url")}
                                aria-invalid={badUrl}
                                placeholder="https://app.example.com/login?next=/"
                                onChange={(event) => edit(setUrl)(event.target.value)}
                            />
                        </Field>
                    </div>
                    <Field
                        label={`${t("tester.ip")} *`}
                        error={badIp ? t("tester.badIp") : null}
                    >
                        <Input
                            value={ip}
                            aria-label={t("tester.ip")}
                            aria-invalid={badIp}
                            placeholder="203.0.113.4"
                            onChange={(event) => edit(setIp)(event.target.value)}
                        />
                    </Field>
                    <Field label={t("tester.userAgent")}>
                        <Input
                            value={userAgent}
                            aria-label={t("tester.userAgent")}
                            onChange={(event) => edit(setUserAgent)(event.target.value)}
                        />
                    </Field>
                    <Field
                        label={t("tester.headers")}
                        error={badHeaders ? t("tester.badHeaders") : null}
                    >
                        <Textarea
                            rows={2}
                            value={headers}
                            aria-label={t("tester.headers")}
                            aria-invalid={badHeaders}
                            placeholder="Referer: https://example.com/"
                            className="font-mono text-xs"
                            onChange={(event) => edit(setHeaders)(event.target.value)}
                        />
                    </Field>
                    <Button
                        type="submit"
                        className="self-end"
                        disabled={testing}
                        aria-disabled={!ready}
                    >
                        {testing ? (
                            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                        ) : null}
                        {t("tester.run")}
                    </Button>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    {result ? <Result result={result} t={t} /> : null}
                </form>
            </DialogContent>
        </Dialog>
    );
}

function Result({ result, t }: { result: WafTestResult; t: Words }) {
    const locale = useLocale();
    const place = [
        result.country ? t("tester.country", { country: regionName(result.country, locale) }) : null,
        result.asn ? `AS${result.asn}` : null
    ].filter((part) => part !== null);
    return (
        <div role="status" className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
            <div className="flex flex-wrap items-center gap-2">
                <Badge variant={TONE[result.outcome]}>{t(`tester.outcomes.${result.outcome}`)}</Badge>
                {place.length > 0 ? (
                    <span className="text-xs text-muted-foreground">{place.join(" - ")}</span>
                ) : null}
            </div>
            {result.steps.length > 0 ? (
                <ol className="flex flex-col divide-y divide-border">
                    {result.steps.map((step, index) => {
                        const found = foundText(step, t);
                        return (
                            <li key={index} className="flex items-start justify-between gap-3 py-1.5">
                                <span className="min-w-0 text-sm">
                                    <span className="block">{t(`tester.checks.${step.check}`)}</span>
                                    {found ? (
                                        <span className="block break-words text-xs text-muted-foreground">
                                            {found}
                                        </span>
                                    ) : null}
                                </span>
                                <span
                                    className={`shrink-0 text-xs ${step.result === "block" ? "text-danger" : "text-muted-foreground"}`}
                                >
                                    {t(`tester.results.${step.result}`)}
                                </span>
                            </li>
                        );
                    })}
                </ol>
            ) : null}
            {result.counts.length > 0 ? (
                <p className="break-words text-xs text-muted-foreground">
                    {t("tester.counts", {
                        names: result.counts
                            .map((each) =>
                                each.kind === "login" ? t("tester.signInLimit") : each.name
                            )
                            .join(", ")
                    })}
                </p>
            ) : null}
            <p className="text-xs text-muted-foreground">{t("tester.note")}</p>
        </div>
    );
}

function Field({
    label,
    error = null,
    className = "",
    children
}: {
    label: string;
    error?: string | null;
    className?: string;
    children: React.ReactNode;
}) {
    return (
        <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
            <span className="text-sm font-medium">{label}</span>
            {children}
            {error ? <p className="text-xs text-danger">{error}</p> : null}
        </div>
    );
}
