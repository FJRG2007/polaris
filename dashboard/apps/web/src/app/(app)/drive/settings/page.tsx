/**
 * Drive settings (/drive/settings): how Drive behaves for the account signed in.
 *
 * The reader's storage against their limit, whether moving something to the
 * bin asks first, and - for an administrator - Drive's limits for everybody.
 */

import { PageHeader } from "@polaris/ui";
import { DriveSettings } from "./drive-settings";
import { DriveEncryption } from "./drive-encryption";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { loadDrivePreferences } from "@/lib/drive-preferences";
import { DriveLimitsAdmin, DriveUsage } from "./drive-limits";
import * as driveLimits from "@/lib/drive/limits-service";

export const dynamic = "force-dynamic";

export default async function DriveSettingsPage() {
    const t = await getTranslations("drive");
    const user = await requirePermission("drive.read");
    const [preferences, resolved, usage, admin] = await Promise.all([
        loadDrivePreferences(user.id),
        driveLimits.limitsForUser(user.id),
        driveLimits.usageFor(user.id),
        // The instance's limits are an administrator's; nobody else is sent them.
        user.isAdmin
            ? Promise.all([driveLimits.instanceDefaults(), driveLimits.listOverrides(null)])
            : Promise.resolve(null)
    ]);

    return (
        <div className="flex flex-col gap-4">
            <PageHeader
                title={t("pages.settings.title")}
                description={t("pages.settings.description")}
            />
            <DriveUsage initial={{ limits: resolved.limits, usage }} />
            <DriveSettings initial={preferences} />
            {admin ? <DriveLimitsAdmin defaults={admin[0]} overrides={admin[1]} /> : null}
            <DriveEncryption />
        </div>
    );
}
