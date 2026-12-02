"use client";

/**
 * Taking a report out, the way every Polaris screen does it: one Export button
 * that opens the formats (the audit feed, a billing statement, an Office
 * document), never a button per format side by side. `ExportSubmenu` is the
 * same choice inside a menu that is already open.
 *
 * Only the control is shared. What each format writes, and the file it is saved
 * as, stays with the screen that owns the data, through `onExport`.
 */

import { TOUCH } from "./touch";
import { Download } from "lucide-react";
import { useHospitalityT } from "./i18n";
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger
} from "@polaris/ui";

export type ExportFormat = "xlsx" | "csv";

/** In the order they are offered: Excel first, since it is what a gestor asks for. */
export const EXPORT_FORMATS: readonly ExportFormat[] = ["xlsx", "csv"];

function FormatItems({ onExport }: { onExport: (format: ExportFormat) => void }) {
    const t = useHospitalityT();
    return (
        <>
            {EXPORT_FORMATS.map((format) => (
                <DropdownMenuItem key={format} data-export-format={format} onSelect={() => onExport(format)}>
                    {t(`exportMenu.${format}`)}
                </DropdownMenuItem>
            ))}
        </>
    );
}

export function ExportMenu({
    onExport,
    disabled,
    variant = "outline",
    "data-primary-action": primary
}: {
    onExport: (format: ExportFormat) => void;
    disabled?: boolean;
    variant?: "primary" | "outline";
    "data-primary-action"?: boolean;
}) {
    const t = useHospitalityT();
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    type="button"
                    className={TOUCH}
                    variant={variant}
                    disabled={disabled}
                    data-primary-action={primary || undefined}
                    data-export-menu
                >
                    <Download aria-hidden /> {t("exportMenu.export")}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <FormatItems onExport={onExport} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

export function ExportSubmenu({ onExport }: { onExport: (format: ExportFormat) => void }) {
    const t = useHospitalityT();
    return (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger data-export-menu>
                <Download aria-hidden /> {t("exportMenu.export")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
                <FormatItems onExport={onExport} />
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    );
}
