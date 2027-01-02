"use client";

/**
 * The header Polar Code's own pages share - Sessions, Board and Scheduled: a
 * way back to Polar, the page's title, and its actions on the right. These
 * pages leave the conversation behind, so each one has to say how to return.
 */

import { PAGE_TITLE } from "@/lib/polar/page-column";
import Link from "next/link";
import * as ui from "@polaris/ui";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function CodeScreenHeader({
    icon,
    title,
    status,
    children
}: {
    icon: ReactNode;
    title: string;
    /** Drawn just after the title, such as a refresh in progress. */
    status?: ReactNode;
    children?: ReactNode;
}) {
    const t = useTranslations("polar");
    return (
        <header className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
                <ui.Button
                    asChild
                    variant="ghost"
                    size="icon-sm"
                    // Wide, the rail beside the page is the way back.
                    className="-ms-1.5 shrink-0 md:hidden [@media(pointer:coarse)]:size-11"
                >
                    <Link
                        href="/polar"
                        prefetch={false}
                        aria-label={t("sessionLifecycle.backToPolar")}
                        title={t("sessionLifecycle.backToPolar")}
                    >
                        <ArrowLeft className="size-4" aria-hidden />
                    </Link>
                </ui.Button>
                <span className="flex shrink-0 text-muted-foreground [&_svg]:size-4" aria-hidden>
                    {icon}
                </span>
                <h1
                    className={ui.cn("min-w-0 truncate", PAGE_TITLE)}
                    title={title}
                >
                    {title}
                </h1>
                {status}
            </div>
            {children ? (
                <div className="flex min-w-0 flex-wrap items-center gap-1">{children}</div>
            ) : null}
        </header>
    );
}
