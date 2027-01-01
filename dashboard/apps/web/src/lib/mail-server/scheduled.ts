/**
 * The scheduled pass over the mail servers Polaris runs: whether each still
 * answers, whether its settings are up to date, and the DMARC reports that arrived
 * since the last pass.
 *
 * Asks first whether the Mail server app is installed at all, and stops there
 * when it is not - one cached lookup, so a Polaris that never installed it pays
 * nothing every quarter of an hour for a feature it does not have.
 *
 * Server-only.
 */

import { sweepMailServers } from "./health";
import { collectAllReports } from "./dmarc-report";
import { tidyAppMail } from "./app-mail/upkeep";
import { repairMailServers } from "./engine-settings";
import { mailServerAppInstalled } from "./app-install";

export type MailServerPass =
    | { readonly skipped: "not installed" }
    | { readonly checked: number; readonly changed: number; readonly filed: number };

/** Email an application asked for while its mail server was not answering. */
export async function runAppMailPass(): Promise<{ sent: number }> {
    if (!(await mailServerAppInstalled())) return { sent: 0 };
    return (await import("./app-mail/send")).sendWaiting();
}

export async function runMailServerPass(): Promise<MailServerPass> {
    if (!(await mailServerAppInstalled())) return { skipped: "not installed" };
    const health = await sweepMailServers();
    await repairMailServers();
    await tidyAppMail();
    const reports = await collectAllReports();
    return { ...health, filed: reports.filed };
}
