"use client";

/**
 * The deployment's default routing: what an account that set none of its own
 * falls back through, and where a coding tool's request lands. The same editor
 * a person has in Polar's settings, offering the deployment's keys only.
 */

import { useState, useTransition } from "react";
import { runAction } from "@/lib/run-action";
import { Card, CardBody, Switch, cn, settingType } from "@polaris/ui";
import type { PolarRouting } from "@/lib/polar/routing";
import type { RouteKeyOption } from "@/lib/polar/routing-keys";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RoutingEditor } from "@/components/polar/routing-editor";
import { useSettingsModels } from "@/components/polar/settings-models";
import { saveFallbackDetailAction, saveInstanceRoutingAction } from "./actions";

export function RoutingCard({
    routing,
    keys,
    fallbackDetail = false
}: {
    routing: PolarRouting;
    keys: RouteKeyOption[];
    /** Whether the compatible API adds `X-Fallback-Detail`. */
    fallbackDetail?: boolean;
}) {
    const t = useTranslations("polar");
    const { answer } = useSettingsModels();
    const [current, setCurrent] = useState(routing);
    const [error, setError] = useState<string | null>(null);
    const [, startTransition] = useTransition();
    const [detail, setDetail] = useState(fallbackDetail);
    const saveDetail = (next: boolean) => {
        setError(null);
        setDetail(next);
        startTransition(() => {
            void (async () => {
                const result = await runAction(() => saveFallbackDetailAction(next), setError);
                if (!result || result.error) {
                    setDetail(!next);
                    if (result?.error) setError(result.error);
                }
            })();
        });
    };

    const save = (next: PolarRouting) => {
        const before = current;
        setError(null);
        // Optimistic, with the routing put back if the write is refused.
        setCurrent(next);
        startTransition(() => {
            void (async () => {
                const result = await runAction(() => saveInstanceRoutingAction(next), setError);
                if (!result || result.error) {
                    setCurrent(before);
                    if (result?.error) setError(result.error);
                }
            })();
        });
    };

    return (
        <Card>
            <CardBody className="flex min-w-0 flex-col gap-4">
                <div className="min-w-0 space-y-1">
                    <p className={cn(settingType.body, "font-medium")}>{t("routing.admin.title")}</p>
                    <p className={settingType.hint}>{t("routing.admin.intro")}</p>
                </div>
                {error ? (
                    <p className={settingType.error} role="alert">
                        {error}
                    </p>
                ) : null}
                <RoutingEditor
                    value={current}
                    onChange={save}
                    providers={answer?.providers ?? null}
                    keys={keys}
                />
                <div className="flex min-w-0 items-center gap-3 rounded-md border border-border px-3 py-2">
                    <div className="min-w-0 flex-1">
                        <p className={cn(settingType.body, "text-foreground")}>{t("gatewayRouting.admin.detail")}</p>
                        <p className={settingType.hint}>{t("gatewayRouting.admin.detailHint")}</p>
                    </div>
                    <Switch
                        checked={detail}
                        aria-label={t("gatewayRouting.admin.detail")}
                        onChange={saveDetail}
                    />
                </div>
            </CardBody>
        </Card>
    );
}
