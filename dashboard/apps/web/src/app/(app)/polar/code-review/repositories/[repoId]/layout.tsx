/**
 * One repository of the code review: its name, where it lives, and the
 * sections as pages beneath. The sections' words are the repository bot's
 * (`agents`), and the model picker's are Polar's.
 */

import Link from "next/link";
import { cn, settingType } from "@polaris/ui";
import { RepoNav } from "./repo-nav";
import type { ReactNode } from "react";
import { loadRepo } from "./repo-data";
import { ChevronLeft, Lock } from "lucide-react";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";

export const dynamic = "force-dynamic";

export default async function RepoLayout({
    children,
    params
}: {
    children: ReactNode;
    params: Promise<{ repoId: string }>;
}) {
    const { repoId } = await params;
    const [{ repo }, t] = await Promise.all([loadRepo(repoId), getTranslations("agents")]);
    return (
        <Messages namespaces={["agents", "deployConfig", "admin", "polar", "components"]}>
            <div className="flex min-w-0 flex-col gap-4">
                <div className="flex min-w-0 flex-col gap-1">
                    <Link
                        href="/polar/code-review/repositories"
                        className={cn(
                            "inline-flex w-fit items-center gap-1 text-muted-foreground hover:text-foreground",
                            settingType.small
                        )}
                    >
                        <ChevronLeft className="size-3.5 shrink-0" aria-hidden />
                        {t("repoPage.back")}
                    </Link>
                    <div className="flex min-w-0 items-center gap-2">
                        <h2
                            className="min-w-0 truncate text-[0.8125rem] font-semibold tracking-tight"
                            title={repo.repoFullName}
                        >
                            {repo.repoFullName}
                        </h2>
                        {repo.isPrivate ? (
                            <Lock
                                role="img"
                                aria-label={t("repoPage.private")}
                                className="size-3.5 shrink-0 text-muted-foreground"
                            />
                        ) : null}
                    </div>
                </div>
                <RepoNav repoId={repo.id} />
                {children}
            </div>
        </Messages>
    );
}
