"use client";

/**
 * Polar's usage across every account, for administrators: the same report a
 * person reads of their own (volume, tokens, success rate, per provider and
 * per key), with who spent the most, read from `/api/admin/polar-usage`
 * after the screen has painted. Another person's key is never named here;
 * the deployment's own keys are.
 */

import { Card, CardBody } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PolarUsageRange, PolarUsageReport } from "@/lib/polar/usage-report-shape";
import { UsageReportCard } from "@/app/(app)/polar/settings/polar-usage-report";

/** The deployment's report for one window, or why there is none. A route,
 *  never a server action: an update renames actions under an open tab. */
export async function loadDeploymentReport(range: PolarUsageRange): Promise<{ report?: PolarUsageReport; error?: string }> {
    try {
        const response = await fetch(`/api/admin/polar-usage?report=${encodeURIComponent(range)}`, {
            cache: "no-store",
            headers: { accept: "application/json" }
        });
        const body = (await response.json().catch(() => ({}))) as { report?: PolarUsageReport; error?: string };
        return response.ok && body.report ? { report: body.report } : { error: body.error ?? "" };
    } catch {
        return { error: "" };
    }
}

export function DeploymentUsageCard() {
    const t = useTranslations("polar");
    return (
        <Card>
            <CardBody>
                <UsageReportCard
                    providers={null}
                    source={loadDeploymentReport}
                    scope="deployment."
                    title={t("gatewayKeys.analytics.deploymentTitle")}
                    intro={t("gatewayKeys.analytics.deploymentIntro")}
                />
            </CardBody>
        </Card>
    );
}
