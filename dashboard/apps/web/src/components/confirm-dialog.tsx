"use client";

/**
 * In-app replacement for the browser's native confirm()/alert() - a promise-based
 * hook so a call site keeps its imperative flow (`if (!(await confirm(...))) return`)
 * while the prompt renders as a themed Dialog. Returns the async confirm function
 * and the element to mount once in the component. `alert: true` shows a single
 * acknowledge button for an informational message.
 */

import { Loader2 } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

export interface ConfirmOptions {
    title: string;
    description?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    /** Style the confirm button as destructive. */
    danger?: boolean;
    /** Informational: show only an acknowledge button (replaces alert()). */
    alert?: boolean;
    /**
     * For a delete that must not look done before it is: the work itself. The
     * dialog stays open, its button reading "Deleting...", until this settles,
     * and only then does the confirmation resolve.
     */
    run?: () => Promise<unknown>;
    /** What the button reads while `run` is pending, for an action that is not a
     *  delete. Defaults to "Deleting...". */
    pendingLabel?: string;
}

export function useConfirm(): [(options: ConfirmOptions) => Promise<boolean>, ReactNode] {
    const t = useTranslations("components");
    const tc = useTranslations("common");
    const [options, setOptions] = useState<ConfirmOptions | null>(null);
    const [running, setRunning] = useState(false);
    const resolver = useRef<{
        resolve: (value: boolean) => void;
        reject: (reason: unknown) => void;
    } | null>(null);

    const confirm = useCallback((next: ConfirmOptions) => {
        setOptions(next);
        return new Promise<boolean>((resolve, reject) => {
            resolver.current = { resolve, reject };
        });
    }, []);

    const settle = useCallback((value: boolean) => {
        resolver.current?.resolve(value);
        resolver.current = null;
        setOptions(null);
    }, []);

    const accept = async () => {
        const run = options?.run;
        if (!run) return settle(true);
        setRunning(true);
        try {
            await run();
            settle(true);
        } catch (failure) {
            resolver.current?.reject(failure);
            resolver.current = null;
            setOptions(null);
        } finally {
            setRunning(false);
        }
    };

    const element = (
        <Dialog
            open={options !== null}
            onOpenChange={(open) => !open && !running && settle(false)}
        >
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{options?.title}</DialogTitle>
                    {options?.description ? (
                        <DialogDescription className="whitespace-pre-line">
                            {options.description}
                        </DialogDescription>
                    ) : null}
                </DialogHeader>
                <div className="flex flex-wrap justify-end gap-2">
                    {options?.alert ? null : (
                        <Button variant="ghost" disabled={running} onClick={() => settle(false)}>
                            {options?.cancelLabel ?? tc("actions.cancel")}
                        </Button>
                    )}
                    <Button
                        variant={options?.danger ? "danger" : "primary"}
                        disabled={running}
                        onClick={() => void accept()}
                    >
                        {running && <Loader2 className="size-4 animate-spin" />}
                        {running
                            ? (options?.pendingLabel ?? tc("optimistic.deleting"))
                            : (options?.confirmLabel ??
                              (options?.alert ? t("actions.ok") : t("actions.confirm")))}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );

    return [confirm, element];
}
