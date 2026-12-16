/**
 * A disk finding in plain words: which disk, what is wrong, what to do.
 *
 * One place, so the notification and the banner say the same thing. The
 * sentences are in the `notices` catalog (`diskHealth.*`).
 */

import type { DiskFacts } from "./report";
import type { DiskFinding } from "./assess";
import type { NamespaceTranslator } from "@/lib/i18n/types";

export type NoticeWords = NamespaceTranslator<"notices">;

/** `Samsung 980 (nvme0n1)`, or the bare device name for one with no model. */
export function diskLabel(disks: readonly Pick<DiskFacts, "device" | "model">[], device: string | null): string {
    if (!device) return "";
    const model = disks.find((one) => one.device === device)?.model;
    return model ? `${model} (${device})` : device;
}

export function findingSentence(
    t: NoticeWords,
    finding: DiskFinding,
    disks: readonly Pick<DiskFacts, "device" | "model">[]
): string {
    return t(`diskHealth.finding.${finding.code}`, {
        disk: diskLabel(disks, finding.subject),
        value: finding.value ?? 0
    });
}

/** What the person should do, given how bad it is. */
export function actionSentence(t: NoticeWords, level: "warning" | "critical", canBackup: boolean): string {
    if (level === "warning") return t("diskHealth.actWarning");
    return t(canBackup ? "diskHealth.actCritical" : "diskHealth.actCriticalNoBackup");
}
