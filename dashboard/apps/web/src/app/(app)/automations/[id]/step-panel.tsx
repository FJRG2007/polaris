"use client";

/**
 * The side panel of a step in the list view: Input and Output as the last test
 * run saw them, and Settings with the step's own fields. Which step is open
 * lives in `StepSelectionContext`; the step's card draws its panel into the
 * slot beside the list (or a dialog on a narrow screen) so the card keeps the
 * handlers that edit it.
 */

import Link from "next/link";
import { X } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
    SegmentedControl
} from "@polaris/ui";
import { createPortal } from "react-dom";
import { JsonView } from "@/components/json-view";
import { NodeIcon, useRunError } from "../shared";
import { stepFailed, type PanelStep } from "./editor-state";
import { useTranslations } from "@/components/i18n/i18n-provider";

export interface StepSelection {
    /** The node whose panel is open. */
    readonly selected: string | null;
    readonly select: (nodeId: string | null) => void;
    /** Where the panel is drawn beside the list; null when there is no room, and a dialog is used. */
    readonly slot: HTMLElement | null;
    readonly beside: boolean;
    /** Each node's newest step in the last test run. */
    readonly steps: Readonly<Record<string, PanelStep>>;
    readonly runId: string | null;
}

export const StepSelectionContext = createContext<StepSelection>({
    selected: null,
    select: () => undefined,
    slot: null,
    beside: false,
    steps: {},
    runId: null
});

export type StepTab = "input" | "settings" | "output";

/** One side of a step's data, or the reason there is none. */
export function StepData({
    step,
    side,
    label
}: {
    step: PanelStep | undefined;
    side: "input" | "output";
    label: string;
}) {
    const t = useTranslations("automations");
    const runError = useRunError();
    const value = step?.[side];
    return (
        <div className="min-w-0 space-y-2">
            {step && stepFailed(step) && step.error ? (
                <p className="text-xs text-danger">
                    {t("stepPanel.failedWith", { error: runError(step.error) ?? step.error })}
                </p>
            ) : null}
            {value !== null && value !== undefined ? (
                <JsonView className="max-h-96" label={label} value={JSON.stringify(value)} />
            ) : (
                <p className="text-xs text-muted-foreground">
                    {!step
                        ? side === "input"
                            ? t("stepPanel.noInput")
                            : t("stepPanel.noOutput")
                        : t("stepPanel.notReached")}
                </p>
            )}
        </div>
    );
}

/** Input, Settings and Output of one step, as tabs: the body both panels share. */
export function PanelTabs({
    title,
    isTrigger,
    step,
    runId,
    settings
}: {
    title: string;
    isTrigger: boolean;
    step: PanelStep | undefined;
    runId: string | null;
    settings: ReactNode;
}) {
    const t = useTranslations("automations");
    const [tab, setTab] = useState<StepTab>("settings");
    const tabs = [
        ...(isTrigger ? [] : [{ value: "input" as const, label: t("stepPanel.input") }]),
        { value: "settings" as const, label: t("stepPanel.settings") },
        { value: "output" as const, label: t("stepPanel.output") }
    ];
    // With no test run there is nothing to show beside the settings.
    const shown = step ? tab : "settings";
    return (
        <div className="flex min-w-0 flex-col gap-3">
            {step ? (
                <SegmentedControl
                    size="sm"
                    value={tab}
                    onValueChange={setTab}
                    aria-label={title}
                    options={tabs}
                />
            ) : null}
            {shown === "settings" ? (
                <div className="min-w-0 space-y-3">{settings}</div>
            ) : (
                <>
                    <StepData step={step} side={shown} label={t(`stepPanel.${shown}`)} />
                    {runId && step ? (
                        <Link
                            href={`/automations/runs/${runId}`}
                            className="text-xs text-muted-foreground hover:text-foreground"
                        >
                            {t("stepPanel.openRun")}
                        </Link>
                    ) : null}
                </>
            )}
        </div>
    );
}

function PanelBody({
    title,
    nodeType,
    isTrigger,
    step,
    runId,
    settings,
    onClose
}: {
    title: string;
    nodeType: string;
    isTrigger: boolean;
    step: PanelStep | undefined;
    runId: string | null;
    settings: ReactNode;
    onClose: () => void;
}) {
    const t = useTranslations("automations");
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 items-center gap-2">
                <NodeIcon type={nodeType} />
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" title={title}>
                    {title}
                </h2>
                {stepFailed(step) ? (
                    <Badge variant="danger">{t("stepPanel.failedBadge")}</Badge>
                ) : null}
                <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("stepPanel.close")}
                    title={t("stepPanel.close")}
                    onClick={onClose}
                >
                    <X aria-hidden="true" />
                </Button>
            </div>
            <PanelTabs
                title={title}
                isTrigger={isTrigger}
                step={step}
                runId={runId}
                settings={settings}
            />
        </div>
    );
}

/**
 * The panel of `nodeId`, when it is the open one: in the slot beside the list,
 * else in a dialog. Rendered by the step's own card.
 */
export function StepPanel({
    nodeId,
    nodeType,
    title,
    isTrigger,
    settings
}: {
    nodeId: string;
    nodeType: string;
    title: string;
    isTrigger: boolean;
    settings: ReactNode;
}) {
    const { selected, select, slot, beside, steps, runId } = useContext(StepSelectionContext);
    const t = useTranslations("automations");
    if (selected !== nodeId) return null;
    const body = (
        <PanelBody
            title={title}
            nodeType={nodeType}
            isTrigger={isTrigger}
            step={steps[nodeId]}
            runId={runId}
            settings={settings}
            onClose={() => select(null)}
        />
    );
    if (beside)
        return slot
            ? createPortal(
                  <div className="rounded-lg border border-border bg-card p-3">{body}</div>,
                  slot
              )
            : null;
    return (
        <Dialog open onOpenChange={(open) => !open && select(null)}>
            <DialogContent className="max-w-lg">
                <DialogTitle className="sr-only">{title}</DialogTitle>
                <DialogDescription className="sr-only">{t("stepPanel.select")}</DialogDescription>
                {body}
            </DialogContent>
        </Dialog>
    );
}
