"use client";

/**
 * A table row that can be dragged to a new place, the way the AI providers list
 * orders its keys: the row is the drag source and the drop target, the first
 * cell is the grip and the row's number, and a row that cannot move says why on
 * that cell. Moving by keyboard is the row menu's "Move up" and "Move down",
 * which call the same `onMove`.
 *
 * The order is saved by whoever owns the list - shown at once and put back if
 * the server refuses - so this only reports which row went where.
 */

import { GripVertical } from "lucide-react";
import { useState, type DragEvent } from "react";

/** The row's drag wiring, and whether something is being held over it. */
export function useReorderRow({
    index,
    reorderable,
    onMove
}: {
    /** Where the row is in the order. */
    index: number;
    /** Whether the table shows the stored order, which is when a row can move. */
    reorderable: boolean;
    onMove: (from: number, to: number) => void;
}) {
    const [over, setOver] = useState(false);
    return {
        over,
        rowProps: {
            draggable: reorderable,
            onDragStart: (event: DragEvent<HTMLTableRowElement>) =>
                event.dataTransfer.setData("text/plain", String(index)),
            onDragOver: (event: DragEvent<HTMLTableRowElement>) => {
                if (!reorderable) return;
                // Without this the drop never fires: the default handling of a
                // dragover is to refuse the drop.
                event.preventDefault();
                setOver(true);
            },
            onDragLeave: () => setOver(false),
            onDrop: (event: DragEvent<HTMLTableRowElement>) => {
                event.preventDefault();
                setOver(false);
                const from = Number(event.dataTransfer.getData("text/plain"));
                if (Number.isInteger(from)) onMove(from, index);
            }
        }
    };
}

/** The grip and the row's number, in their own cell. */
export function ReorderHandle({
    index,
    reorderable,
    reorderReason
}: {
    index: number;
    reorderable: boolean;
    reorderReason: string;
}) {
    return (
        <td className="px-2 py-2" title={reorderable ? undefined : reorderReason}>
            <div className="flex items-center gap-1">
                <GripVertical
                    className={`text-muted-foreground size-4 shrink-0 ${reorderable ? "cursor-grab" : "opacity-30"}`}
                    aria-hidden
                />
                <span className="text-muted-foreground w-4 shrink-0 text-xs tabular-nums">{index + 1}</span>
            </div>
        </td>
    );
}
