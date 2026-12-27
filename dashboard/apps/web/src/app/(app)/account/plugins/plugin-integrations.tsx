"use client";

/**
 * The apps a device's actions reach (Discord, a streaming app): shown only where
 * an assigned action needs one, as one line with its button, with the setup in
 * a dialog.
 */

import { useState, type ReactNode } from "react";
import { Button, cn, Dialog, DialogContent, DialogHeader, DialogTitle, settingType } from "@polaris/ui";
import { actionStepsOf, CUSTOM_ACTION_PREFIX, type PluginManifest, type PluginSettingValue } from "@polaris/core/device-plugins";

type Step = { readonly kind?: unknown; readonly action?: unknown };
export type CustomActionSteps = { readonly id: string; readonly steps?: readonly Step[]; readonly off?: readonly Step[] | null };

/** The action groups (`discord`, `stream`) these control values reach, a custom action's Discord steps included. */
export function actionGroups(manifest: Pick<PluginManifest, "actions">, values: readonly PluginSettingValue[], custom: readonly CustomActionSteps[]): Set<string> {
    const groups = new Set<string>();
    const own = new Map((manifest.actions ?? []).map((action) => [action.value, action.group]));
    const add = (action: string) => {
        const group = own.get(action);
        if (group) groups.add(group);
    };
    for (const value of values) {
        for (const step of actionStepsOf(value)) {
            add(step.action);
            if (!step.action.startsWith(CUSTOM_ACTION_PREFIX)) continue;
            const held = custom.find((item) => `${CUSTOM_ACTION_PREFIX}${item.id}` === step.action);
            for (const inner of [...(held?.steps ?? []), ...(held?.off ?? [])]) {
                if (inner.kind === "discord") groups.add("discord");
                else if (typeof inner.action === "string") add(inner.action);
            }
        }
    }
    return groups;
}

/** One app: what it is doing, and the button that opens its setup. */
export function IntegrationRow({
    anchor,
    name,
    status,
    action,
    startOpen = false,
    onClose,
    children
}: {
    anchor?: string;
    name: string;
    status: ReactNode;
    action: string;
    /** A search result that names one of its settings opens the dialog. */
    startOpen?: boolean;
    onClose?: () => void;
    children: ReactNode;
}) {
    const [open, setOpen] = useState(startOpen);
    const change = (next: boolean) => {
        setOpen(next);
        if (!next) onClose?.();
    };
    return (
        <div id={anchor} className="flex min-w-0 scroll-mt-24 flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
            <p className={cn(settingType.body, "flex min-w-0 flex-wrap items-center gap-x-1.5")}>
                <span className="font-medium">{name}</span>
                <span className="min-w-0 break-words text-muted-foreground" role="status">
                    {status}
                </span>
            </p>
            <Button type="button" size="sm" variant="secondary" onClick={() => change(true)}>
                {action}
            </Button>
            <Dialog open={open} onOpenChange={change}>
                <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain">
                    <DialogHeader>
                        <DialogTitle>{name}</DialogTitle>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-3">{children}</div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
