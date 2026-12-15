/**
 * The Drive app's administrator settings, as a page: the header now, where
 * people's own drives and organizations' shelves are kept once it is read,
 * and Drive's limits for everybody.
 */

import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { getTranslations } from "@/lib/i18n/request";
import { personalDriveSettings } from "@/lib/personal-drive";
import { organizationDriveSettings } from "@/lib/organization-drive";
import { cn, PageHeader, settingType, Skeleton } from "@polaris/ui";
import { DrivesCard, OrganizationDrivesCard } from "./drive-storage-cards";
import { Messages } from "@/components/i18n/messages";
import * as driveLimits from "@/lib/drive/limits-service";
import { DriveLimitsAdmin } from "@/app/(app)/drive/settings/drive-limits";

export async function DriveSettingsPage() {
    const [t, admin] = await Promise.all([
        getTranslations("marketplace"),
        getTranslations("admin")
    ]);
    return (
        <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-4">
            <Link
                data-swipe-back
                href="/admin/apps"
                className={cn(
                    settingType.body,
                    "text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1"
                )}
            >
                <ArrowLeft className="size-4" />
                {t("polaris.title")}
            </Link>
            <PageHeader
                title={admin("driveApp.page.title")}
                description={admin("driveApp.page.description")}
            />
            <Suspense fallback={<Skeleton className="h-64 w-full max-w-2xl rounded-lg" />}>
                <DrivesSection />
            </Suspense>
            <Suspense fallback={<Skeleton className="h-64 w-full max-w-2xl rounded-lg" />}>
                <OrganizationDrivesSection />
            </Suspense>
            <Suspense fallback={<Skeleton className="h-64 w-full max-w-2xl rounded-lg" />}>
                <DriveLimitsSection />
            </Suspense>
        </div>
    );
}

async function DrivesSection() {
    return <DrivesCard settings={await personalDriveSettings()} />;
}

async function OrganizationDrivesSection() {
    return <OrganizationDrivesCard settings={await organizationDriveSettings()} />;
}

async function DriveLimitsSection() {
    const [defaults, overrides] = await Promise.all([
        driveLimits.instanceDefaults(),
        driveLimits.listOverrides(null)
    ]);
    return (
        <Messages namespaces={["drive"]}>
            <DriveLimitsAdmin defaults={defaults} overrides={overrides} />
        </Messages>
    );
}
