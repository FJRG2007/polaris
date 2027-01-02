"use client";

import Link from "next/link";
import { useKept } from "./kept";
import { Check, Circle } from "lucide-react";
import { Button, Card, CardBody } from "@polaris/ui";
import type { NamespaceKey } from "@/lib/i18n/types";
import type { SetupStep } from "@/lib/runners/setup";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** The steps this tab last showed, while they are read again. */
export function SetupKept() {
    const steps = useKept<SetupStep[]>("setup");
    return steps ? <SetupList steps={steps} /> : null;
}

export function SetupList({ steps }: { steps: readonly SetupStep[] }) {
    const t = useTranslations("runners");
    const next = steps.find((step) => !step.done)?.id;
    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div>
                    <h2 className="text-sm font-medium">{t("setup.title")}</h2>
                    <p className="text-xs text-muted-foreground">{t("setup.intro")}</p>
                </div>
                <ol className="flex flex-col gap-2">
                    {steps.map((step) => (
                        <li key={step.id} className="flex flex-wrap items-center justify-between gap-2">
                            <span className="flex min-w-0 flex-1 basis-64 items-start gap-2 text-sm">
                                {step.done ? (
                                    <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-label={t("setup.done")} />
                                ) : (
                                    <Circle
                                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                                        aria-label={t("setup.todo")}
                                    />
                                )}
                                <span className="min-w-0">
                                    {t(`setup.steps.${step.id}` as NamespaceKey<"runners">)}
                                    {step.id === next ? (
                                        <span className="block text-xs text-muted-foreground">
                                            {t(`setup.hints.${step.id}` as NamespaceKey<"runners">)}
                                        </span>
                                    ) : null}
                                </span>
                            </span>
                            {step.done ? null : (
                                <Button asChild size="sm" variant={step.id === next ? "primary" : "secondary"}>
                                    <Link href={step.href}>
                                        {t(`setup.actions.${step.id}` as NamespaceKey<"runners">)}
                                    </Link>
                                </Button>
                            )}
                        </li>
                    ))}
                </ol>
            </CardBody>
        </Card>
    );
}
