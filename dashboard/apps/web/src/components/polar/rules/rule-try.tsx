"use client";

/** Paste text and see what the rules would do. Nothing goes to any model. */

import { useState, useTransition } from "react";
import type { TryResult } from "@/lib/polar/rules/try";
import type { ScopeInput } from "@/lib/polar/rules/access";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Button, Input, Select, Textarea } from "@polaris/ui";
import { tryRulesAction } from "@/app/(app)/polar/settings/rules-actions";
import { PHASES, type Phase, type RuleInput } from "@/lib/polar/rules/schema";

export function RuleTry({
    scope,
    draft
}: {
    scope: ScopeInput;
    draft?: { id: string; rule: RuleInput };
}) {
    const t = useTranslations("polar");
    const [text, setText] = useState("");
    const [phase, setPhase] = useState<Phase>(draft?.rule.definition.phases[0] ?? "prompt");
    const [tool, setTool] = useState("");
    const [result, setResult] = useState<TryResult | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [pending, start] = useTransition();
    const run = () =>
        start(async () => {
            const answer = await tryRulesAction(
                scope,
                { text, phase, toolName: tool },
                draft ?? null
            ).catch(() => null);
            setResult(answer?.ok ? answer.value : null);
            setFailed(answer?.ok ? null : t(`rules.errors.${answer?.error ?? "failed"}`));
        });
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <Textarea
                rows={3}
                value={text}
                maxLength={50_000}
                placeholder={t("rules.try.placeholder")}
                aria-label={t("rules.try.placeholder")}
                onChange={(event) => setText(event.target.value)}
            />
            <div className="flex flex-wrap items-center gap-2">
                <Select
                    className="w-48"
                    value={phase}
                    aria-label={t("rules.try.phase")}
                    onValueChange={(value) => setPhase(value as Phase)}
                    options={PHASES.map((value) => ({ value, label: t(`rules.phases.${value}`) }))}
                />
                {phase === "tool_call" ? (
                    <Input
                        className="w-48"
                        value={tool}
                        placeholder={t("rules.try.tool")}
                        aria-label={t("rules.try.tool")}
                        onChange={(event) => setTool(event.target.value)}
                    />
                ) : null}
                <Button type="button" variant="outline" size="sm" disabled={pending} onClick={run}>
                    {pending
                        ? t("rules.try.running")
                        : draft
                          ? t("rules.try.draft")
                          : t("rules.try.run")}
                </Button>
            </div>
            {failed ? <p className="text-[0.8125rem] text-danger">{failed}</p> : null}
            {result ? (
                <div
                    role="status"
                    className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2.5 text-[0.8125rem]"
                >
                    <p className="font-medium">
                        {result.matched.length
                            ? t(`rules.try.outcome.${result.outcome}`)
                            : t("rules.try.none")}
                    </p>
                    {result.matched.map((entry) => (
                        <div key={entry.id} className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="min-w-0 truncate" title={entry.name}>
                                {entry.name}
                            </span>
                            <Badge>{t(`rules.actions.${entry.action}`)}</Badge>
                            {entry.mode === "on" ? null : (
                                <Badge variant="warning">{t(`rules.modes.${entry.mode}`)}</Badge>
                            )}
                            {entry.sample ? (
                                <code className="min-w-0 break-all text-muted-foreground">
                                    {entry.sample}
                                </code>
                            ) : null}
                        </div>
                    ))}
                    {result.redacted !== null ? (
                        <div className="flex min-w-0 flex-col gap-1">
                            <span className="text-muted-foreground">{t("rules.try.sent")}</span>
                            <pre className="max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded bg-field p-2 font-mono text-[0.75rem]">
                                {result.redacted}
                            </pre>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
