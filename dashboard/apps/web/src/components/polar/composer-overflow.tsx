"use client";

/**
 * A phone's composer is one row: "+", the model, the permission mode and send.
 * Any other control a composer is handed registers itself here and is drawn in
 * the "+" menu on a narrow screen instead.
 */

import type { LucideIcon } from "lucide-react";
import { createContext, useContext, useEffect, useRef } from "react";

export interface OverflowItem {
    readonly id: string;
    readonly label: string;
    readonly Icon: LucideIcon;
    readonly disabled?: boolean;
    readonly onSelect: () => void;
}

export type RegisterOverflow = (id: string, item: OverflowItem | null) => void;

export const ComposerOverflowContext = createContext<RegisterOverflow | null>(null);

/** Offers a control in the "+" menu; answers the class that takes the control
 *  itself out of a phone's row. Outside a composer it does nothing. */
export function useOverflowItem(item: OverflowItem | null): string | undefined {
    const register = useContext(ComposerOverflowContext);
    const run = useRef<() => void>(() => undefined);
    run.current = item?.onSelect ?? (() => undefined);
    const id = item?.id ?? null;
    const label = item?.label ?? "";
    const Icon = item?.Icon ?? null;
    const disabled = item?.disabled ?? false;
    useEffect(() => {
        if (!register || !id || !Icon) return;
        register(id, { id, label, Icon, disabled, onSelect: () => run.current() });
        return () => register(id, null);
    }, [register, id, label, Icon, disabled]);
    return register && item ? "max-sm:hidden" : undefined;
}
