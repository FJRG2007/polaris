"use client";

/**
 * How to get the tag onto a site: by hand with the steps for its stack, by handing
 * a coding agent a ready prompt, or by asking Polar with the same prompt.
 */

import Link from "next/link";
import * as input from "@/app/(app)/analytics/site-input";
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useAppUrl } from "@/components/app-url";
import { CodeView } from "@/components/json-view";
import type { NamespaceKey } from "@/lib/i18n/types";
import { AnalyticsGuideLink } from "@/app/(app)/analytics/guide-link";
import { detectSiteFrameworkAction } from "@/app/(app)/analytics/detect-framework-action";
import { writeClipboardText } from "@polaris/ui/clipboard";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AppLogo, Button, Card, CardBody, CardHeader, CardTitle, SegmentedControl, Select, Skeleton } from "@polaris/ui";

type Method = "hand" | "agent" | "polar";

export function InstallGuide({ scope, siteId, publicKey }: { scope: string; siteId: string; publicKey: string | null }) {
    const t = useTranslations("analytics");
    const baseUrl = useAppUrl();
    const [method, setMethod] = useState<Method>("hand");
    const [chosen, setChosen] = useState<input.TrackerFramework | null>(null);
    const [detected, setDetected] = useState<input.TrackerFramework | null>(null);

    // The repository is read once; a hand-picked stack is never overruled by it.
    useEffect(() => {
        if (scope !== "application") return;
        let live = true;
        void detectSiteFrameworkAction({ scopeType: scope, scopeId: siteId })
            .then((result) => {
                if (live) setDetected(result.framework);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [scope, siteId]);

    const framework = chosen ?? detected ?? "html";
    const name = (value: input.TrackerFramework) => t(`add.frameworks.${value}` as NamespaceKey<"analytics">);
    const snippet = publicKey ? input.trackerSnippet(framework, baseUrl, publicKey) : "";
    const file = input.TRACKER_FILE[framework];
    const prompt = publicKey
        ? t("add.prompt", {
              tag: input.trackerSnippet("html", baseUrl, publicKey),
              key: publicKey,
              origin: baseUrl,
              places: input.TRACKER_FRAMEWORKS.filter((value) => input.TRACKER_FILE[value] !== null)
                  .map((value) => `- ${name(value)}: ${input.TRACKER_FILE[value]}`)
                  .join("\n")
          })
        : "";

    return (
        <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-sm">{t("add.snippetTitle")}</CardTitle>
                <SegmentedControl
                    size="sm"
                    value={method}
                    onValueChange={(value) => setMethod(value as Method)}
                    aria-label={t("add.method")}
                    options={[
                        { value: "hand", label: t("add.byHand") },
                        { value: "agent", label: t("add.byAgent") },
                        { value: "polar", label: t("add.byPolar") }
                    ]}
                />
            </CardHeader>
            <CardBody className="flex min-w-0 flex-col gap-3">
                {!publicKey ? (
                    <Skeleton className="h-24 w-full" />
                ) : method === "hand" ? (
                    <>
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <Select
                                value={framework}
                                aria-label={t("add.framework")}
                                className="h-8 w-44"
                                options={input.TRACKER_FRAMEWORKS.map((value) => ({ value, label: name(value) }))}
                                onValueChange={(value) => setChosen(value as input.TrackerFramework)}
                            />
                            {detected ? (
                                <span className="min-w-0 text-xs text-muted-foreground">{t("add.detected", { name: name(detected) })}</span>
                            ) : null}
                        </div>
                        <ol className="list-decimal ps-5 text-sm text-muted-foreground">
                            <li>{file ? t("add.stepPaste", { file }) : t("add.stepPasteGtm")}</li>
                            <li>{t("add.stepDeploy")}</li>
                            <li>{t("add.stepVisit")}</li>
                        </ol>
                        <p className="text-xs text-muted-foreground">{t(`add.where.${framework}` as NamespaceKey<"analytics">)}</p>
                        <CodeView
                            value={snippet}
                            language={input.TRACKER_LANGUAGE[framework]}
                            label={t("add.snippetTitle")}
                            copyable={false}
                            className="max-w-full"
                        />
                        <CopyText value={snippet} label={t("tracker.copy")} />
                        <AnalyticsGuideLink />
                    </>
                ) : method === "agent" ? (
                    <>
                        <p className="text-sm text-muted-foreground">{t("add.agentHint")}</p>
                        {/* A prompt for an agent is prose, not code: shown as text that keeps its lines. */}
                        <div className="max-h-64 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-md border border-border bg-background p-3 font-mono text-xs">
                            {prompt}
                        </div>
                        <CopyText value={prompt} label={t("add.copyPrompt")} />
                    </>
                ) : (
                    <>
                        <p className="text-sm text-muted-foreground">{t("add.polarHint")}</p>
                        <div>
                            <Button asChild size="sm">
                                <Link href={`/polar?new=1&prompt=${encodeURIComponent(prompt)}`}>
                                    <AppLogo appId="polar" size={16} />
                                    {t("add.askPolar")}
                                </Link>
                            </Button>
                        </div>
                    </>
                )}
            </CardBody>
        </Card>
    );
}

function CopyText({ value, label }: { value: string; label: string }) {
    const t = useTranslations("analytics");
    const [copied, setCopied] = useState(false);
    return (
        <div>
            <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                    void writeClipboardText(value).then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                    });
                }}
            >
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                {copied ? t("tracker.copied") : label}
            </Button>
        </div>
    );
}
