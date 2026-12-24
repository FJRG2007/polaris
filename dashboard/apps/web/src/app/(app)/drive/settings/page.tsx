/**
 * Drive settings (/drive/settings): how Drive behaves for the account signed in.
 *
 * The reader's storage against their limit, and whether moving something to
 * the bin asks first. Drive's limits for everybody are set on the Drive app's
 * administrator settings.
 */

import { PageHeader } from "@polaris/ui";
import { DriveSettings } from "./drive-settings";
import { DriveEncryption } from "./drive-encryption";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { loadDrivePreferences } from "@/lib/drive-preferences";
import { DriveUsage } from "./drive-limits";
import * as driveLimits from "@/lib/drive/limits-service";

export const dynamic = "force-dynamic";

export default async function DriveSettingsPage() {
    const t = await getTranslations("drive");
    const user = await requirePermission("drive.read");
    const [preferences, resolved, usage] = await Promise.all([
        loadDrivePreferences(user.id),
        driveLimits.limitsForUser(user.id),
        driveLimits.usageFor(user.id)
    ]);

    return (
        <div className="flex flex-col gap-4">
            <PageHeader
                title={t("pages.settings.title")}
                description={t("pages.settings.description")}
            />
            <DriveUsage initial={{ limits: resolved.limits, usage }} />
            <DriveSettings initial={preferences} />
            <DriveEncryption />
        </div>
    );
}
