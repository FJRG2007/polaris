/**
 * One Polaris app's administrator settings: the one address the app's menu
 * and page open. A native app draws its settings here; an installable app
 * draws them among its own routes, named by `settingsAt` in its catalog
 * entry, and they are drawn inside this page - that route answers nowhere
 * else - so every app's settings have the same address.
 *
 * An app every Polaris comes with (Chat) is always installed: it has no catalog
 * entry and no install row, and its settings are drawn here all the same.
 */

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { notFound } from "next/navigation";
import { appSettingsPath, builtInHasSettings } from "@/lib/apps/app-settings";
import { ChatSettingsPage } from "./_chat/chat-screen";
import { MailSettingsPage } from "./_mail/mail-screen";
import { DriveSettingsPage } from "./_drive/drive-screen";
import { PolarAdminSettings, PolarAgentSettings, PolarChatSettings } from "./_polar/polar-settings";
import { Suspense } from "react";
import { cn, PageHeader, settingType, Skeleton } from "@polaris/ui";
import { VpnAdminSettings } from "@/app/(app)/vpn/vpn-admin-settings";
import { requireAdmin } from "@/lib/session";
import { AppSettingsLoader } from "./loader";
import { renderAppSettings } from "@/lib/app-bundles/serve-page";
import { findStoreApp } from "@/lib/apps/marketplace-store";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import { AppUpdatesCard } from "@/components/app-bundles/app-updates-card";

export const dynamic = "force-dynamic";

export default async function PolarisAppSettingsPage({
    params,
    searchParams
}: {
    params: Promise<{ appId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    await requireAdmin();
    const { appId } = await params;
    if (builtInHasSettings(appId)) return <BuiltInSettings appId={appId} />;
    // The catalog is static: an id it does not know is a real 404, decided now.
    // Whether the app has settings here at all depends on what is installed, so
    // that is decided in the region (`loader.tsx`), after the shell paints.
    const app = findStoreApp(appId);
    if (!app) notFound();
    const t = await getTranslations("marketplace");

    return (
        <Messages namespaces={["vpn"]}>
            <div className="mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-4">
                <Link
                    data-swipe-back
                    href={`/admin/apps/${app.id}`}
                    className={cn(
                        settingType.body,
                        "text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1"
                    )}
                >
                    <ArrowLeft className="size-4" />
                    {app.name}
                </Link>
                <PageHeader title={t("detail.settings")} />
                <AppSettingsLoader
                    appId={app.id}
                    own={
                        app.id === "vpn" ? (
                            <VpnAdminSettings />
                        ) : (
                            <Suspense fallback={<Skeleton className="h-64 w-full rounded-lg" />}>
                                <AppOwnSettings appId={app.id} searchParams={searchParams} />
                            </Suspense>
                        )
                    }
                    revision={Date.now()}
                />
                <AppUpdatesCard appId={app.id} />
            </div>
        </Messages>
    );
}

/**
 * The settings page an installable app draws among its own routes, read after
 * the shell paints. An app runs a build of its own (an earlier one it was
 * rolled back to, or one still on its way), and a build from before its
 * settings moved here has no page to draw: that is said, with the update that
 * brings them in the Apps card under it, rather than left blank.
 */
async function AppOwnSettings({
    appId,
    searchParams
}: {
    appId: string;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const drawn = await renderAppSettings(appId, searchParams);
    if (drawn || !findStoreApp(appId)?.settingsAt) return drawn;
    const t = await getTranslations("marketplace");
    return <p className={settingType.hint}>{t("detail.settingsNeedUpdate")}</p>;
}

async function BuiltInSettings({ appId }: { appId: string }) {
    if (appId === "polar") return <PolarSettings />;
    if (appId === "mail") return <MailSettingsPage />;
    if (appId === "drive") return <DriveSettingsPage />;
    if (appId !== "chat") notFound();
    return <ChatSettingsPage screen="" />;
}

/** Polar's: the header now, the settings when they are read. */
async function PolarSettings() {
    const [t, polar] = await Promise.all([
        getTranslations("marketplace"),
        getTranslations("polar")
    ]);
    return (
        <Messages namespaces={["polar", "agents"]}>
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
                    title={polar("admin.code.page.title")}
                    description={polar("admin.code.page.description")}
                />
                {/* Who may use Polar is a permission, and the deployment's
                    provider keys are a screen of their own: each said once,
                    where it is edited. */}
                <div className={cn(settingType.hint, "space-y-1")}>
                    <p>
                        {polar.rich("admin.links.access", {
                            link: (chunks) => (
                                <Link
                                    key="roles"
                                    href="/admin/roles"
                                    className="text-primary hover:underline"
                                >
                                    {chunks}
                                </Link>
                            )
                        })}
                    </p>
                    <p>
                        {polar.rich("admin.links.shared", {
                            link: (chunks) => (
                                <Link
                                    key="providers"
                                    href={`${appSettingsPath("polar")}/providers`}
                                    className="text-primary hover:underline"
                                >
                                    {chunks}
                                </Link>
                            )
                        })}
                    </p>
                    <p>
                        {polar.rich("admin.links.marketplace", {
                            link: (chunks) => (
                                <Link
                                    key="marketplace"
                                    href={`${appSettingsPath("polar")}/marketplace`}
                                    className="text-primary hover:underline"
                                >
                                    {chunks}
                                </Link>
                            )
                        })}
                    </p>
                </div>
                <Suspense fallback={<Skeleton className="h-64 w-full max-w-2xl rounded-lg" />}>
                    <PolarChatSettings />
                </Suspense>
                <Suspense fallback={<Skeleton className="h-96 w-full max-w-2xl rounded-lg" />}>
                    <PolarAdminSettings />
                </Suspense>
                <Suspense fallback={<Skeleton className="h-96 w-full max-w-2xl rounded-lg" />}>
                    <PolarAgentSettings />
                </Suspense>
            </div>
        </Messages>
    );
}
