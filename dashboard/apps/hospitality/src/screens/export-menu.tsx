"use client";

/** Export is one button: the spreadsheet a manager edits, or the CSV another till reads. */

import { TOUCH } from "./touch";
import { useHospitalityT } from "./i18n";
import { ChevronDown, Download } from "lucide-react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@polaris/ui";

export type ExportFormat = "csv" | "xlsx";

export function ExportMenu({ onExport }: { onExport: (format: ExportFormat) => void }) {
    const t = useHospitalityT();
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button className={TOUCH} variant="outline" aria-label={t("menu.export")} title={t("menu.export")}>
                    <Download aria-hidden /> <span className="hidden sm:inline">{t("menu.export")}</span>
                    <ChevronDown aria-hidden />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem className="min-h-11" onSelect={() => onExport("xlsx")}>
                    {t("menu.exportExcel")}
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-11" onSelect={() => onExport("csv")}>
                    {t("menu.exportCsv")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
