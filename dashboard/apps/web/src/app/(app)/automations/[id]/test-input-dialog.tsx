"use client";

/**
 * "Run test": shows what the trigger will start with - the pinned sample, the
 * last real firing, or the example its node declares, in that order - in a
 * JSON editor, so a test never starts blind. What is edited here is the data of
 * this one run; nothing is saved.
 */

import { FlaskConical } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
    Select
} from "@polaris/ui";
import * as core from "@polaris/core";
import { testInputAction } from "../actions";
import { JsonEditor } from "@/components/json-view";
import { LoadFailed, RowsSkeleton } from "../shared";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { parseTestData, type TestInputSource } from "@/lib/automations/test-input";

export interface TriggerChoice {
    readonly id: string;
    readonly label: string;
}

interface Loaded {
    readonly source: TestInputSource;
    readonly original: string;
}

export function TestInputDialog({
    open,
    onOpenChange,
    automationId,
    triggers,
    running,
    onRun
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    automationId: string;
    triggers: readonly TriggerChoice[];
    running: boolean;
    onRun: (triggerNodeId: string, data: Record<string, unknown>) => void;
}) {
    const t = useTranslations("automations");
    const [triggerId, setTriggerId] = useState<string | undefined>(triggers[0]?.id);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [text, setText] = useState("");
    const [failed, setFailed] = useState<string | null>(null);

    const load = useCallback(
        async (id: string | undefined) => {
            setFailed(null);
            setLoaded(null);
            const answer = await testInputAction({
                automationId,
                ...(id ? { triggerNodeId: id } : {})
            }).catch(() => null);
            if (!answer?.ok) return setFailed(answer?.error ?? t("testInput.loadFailed"));
            const pretty = JSON.stringify(answer.input.data, null, 2);
            setLoaded({ source: answer.input.source, original: pretty });
            setText(pretty);
            setTriggerId(answer.input.triggerNodeId);
        },
        [automationId, t]
    );
    // Asked each time the dialog opens: the last real firing may be newer than the last look.
    useEffect(() => {
        if (open) void load(undefined);
    }, [open, load]);

    const parsed = parseTestData(text, core.AUTOMATION_LIMITS.pinBytes);
    const problem = parsed.ok
        ? null
        : parsed.reason === "invalid"
          ? t("canvas.pinInvalid")
          : parsed.reason === "tooLarge"
            ? t("canvas.pinTooLarge")
            : t("testInput.notObject");
    const sourceLabel = {
        pinned: t("testInput.sourcePinned"),
        lastRun: t("testInput.sourceLastRun"),
        sample: t("testInput.sourceSample"),
        bare: t("testInput.sourceBare")
    } as const;
    const sourceHint = {
        pinned: t("testInput.hintPinned"),
        lastRun: t("testInput.hintLastRun"),
        sample: t("testInput.hintSample"),
        bare: t("testInput.hintBare")
    } as const;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-xl">
                <DialogTitle>{t("testInput.title")}</DialogTitle>
                <DialogDescription>{t("testInput.description")}</DialogDescription>
                <div className="flex min-w-0 flex-col gap-3">
                    {triggers.length > 1 ? (
                        <label className="flex min-w-0 items-center gap-2 text-sm">
                            <span className="shrink-0 text-muted-foreground">
                                {t("testInput.trigger")}
                            </span>
                            <Select
                                className="min-w-0 flex-1"
                                value={triggerId ?? ""}
                                aria-label={t("testInput.trigger")}
                                options={triggers.map((entry) => ({
                                    value: entry.id,
                                    label: entry.label
                                }))}
                                onValueChange={(value) => {
                                    setTriggerId(value);
                                    void load(value);
                                }}
                            />
                        </label>
                    ) : null}
                    {failed !== null ? (
                        <LoadFailed message={failed} onRetry={() => void load(triggerId)} />
                    ) : !loaded ? (
                        <RowsSkeleton rows={3} />
                    ) : (
                        <>
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <Badge variant={loaded.source === "bare" ? "neutral" : "primary"}>
                                    {sourceLabel[loaded.source]}
                                </Badge>
                                <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                                    {sourceHint[loaded.source]}
                                </p>
                            </div>
                            <JsonEditor
                                className="max-h-72"
                                label={t("testInput.data")}
                                value={text}
                                onChange={setText}
                                error={problem}
                            />
                        </>
                    )}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button
                            variant="ghost"
                            disabled={!loaded || text === loaded.original}
                            onClick={() => loaded && setText(loaded.original)}
                        >
                            {t("testInput.restore")}
                        </Button>
                        <Button
                            disabled={!loaded || !parsed.ok || running}
                            onClick={() => {
                                if (parsed.ok && triggerId) onRun(triggerId, parsed.data);
                            }}
                        >
                            <FlaskConical aria-hidden="true" />
                            {t("testInput.run")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
