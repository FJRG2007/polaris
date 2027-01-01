/**
 * Your terminals (/terminals): every Polaris Terminal this account signed in
 * and every one shared with it, each opening its own page.
 */

import { Suspense } from "react";
import { cn, settingType, Skeleton } from "@polaris/ui";
import { TerminalsView } from "./terminals-view";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { listTerminals } from "@/lib/terminal/instances";

export const dynamic = "force-dynamic";

async function TerminalList({ userId }: { userId: string }) {
    return <TerminalsView initial={await listTerminals(userId)} />;
}

export default async function TerminalsPage() {
    const user = await requirePermission("terminal.control");
    const t = await getTranslations("account");
    return (
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
            <div className="min-w-0">
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("terminals.page.title")}</h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>{t("terminals.page.intro")}</p>
            </div>
            <Suspense
                fallback={
                    <div className="flex flex-col gap-2" aria-hidden>
                        <Skeleton className="h-16 w-full" />
                        <Skeleton className="h-16 w-full" />
                    </div>
                }
            >
                <TerminalList userId={user.id} />
            </Suspense>
        </div>
    );
}
