/**
 * The Mail app's administrator settings, as a page: the header now, the
 * settings under it once they are read.
 */

import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { DymoSpamView } from "./dymo-spam-view";
import { getTranslations } from "@/lib/i18n/request";
import { dymoSpamOverview } from "@/lib/mailbox/dymo-spam";
import { cn, PageHeader, settingType, Skeleton } from "@polaris/ui";

export async function MailSettingsPage() {
    const [t, admin] = await Promise.all([getTranslations("marketplace"), getTranslations("admin")]);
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
            <PageHeader title={admin("mailApp.page.title")} description={admin("mailApp.page.description")} />
            <Suspense fallback={<Skeleton className="h-40 w-full max-w-2xl rounded-lg" />}>
                <DymoSpamSection />
            </Suspense>
        </div>
    );
}

async function DymoSpamSection() {
    return <DymoSpamView initial={await dymoSpamOverview()} />;
}
