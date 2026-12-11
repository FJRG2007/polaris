"use client";

/**
 * A download button that opens the install guide for what it downloads, in this
 * dashboard's words - or, inside the desktop app and for a file it can start,
 * hands the file to the app to install (`desktop-release-install.tsx`). The
 * guide itself is the shared one in `@polaris/ui`, which the public site draws
 * with its own catalog.
 */

import type { ReactNode } from "react";
import { buttonVariants } from "../../index";
import { useTranslations } from "../../i18n";
import { GuideDownloadLink, type InstallGuideContent } from "@polaris/ui/install-guide";
import { GUIDE_KEY_ROOT, guideSteps, type GuideItem } from "@polaris/ui/install-guide-steps";
import { DesktopReleaseInstall, useDesktopReleaseInstaller } from "./desktop-release-install";

/** What the installed thing is called, in every language. */
// i18n-ignore the product's name
const APP_NAME = "Polaris";
// i18n-ignore the product's name
const TERMINAL_NAME = "Polaris Terminal";

/** The guide's words for one item and one file, translated here. */
export function useGuideContent(
    item: GuideItem,
    href: string,
    fileName: string
): InstallGuideContent {
    const t = useTranslations("account");
    const key = (rest: string) => `${GUIDE_KEY_ROOT}.${rest}`;
    const appName = item === "terminal" ? TERMINAL_NAME : APP_NAME;
    return {
        title: t(key("title")),
        description: t.rich(key("description"), {
            link: (chunks) => (
                <a key="link" className="underline" href={href} download rel="noreferrer">
                    {chunks}
                </a>
            )
        }),
        fileName,
        appName,
        doneLabel: t(key("done")),
        steps: guideSteps(item).map((step, index) => ({
            art: step.art,
            label: t(key("step"), { n: index + 1 }),
            title: t(step.titleKey),
            body: t(step.bodyKey, { file: fileName, app: appName })
        }))
    };
}

export function DownloadWithGuide({
    item,
    href,
    fileName,
    variant = "secondary",
    size,
    children
}: {
    item: GuideItem;
    href: string;
    fileName: string;
    variant?: "primary" | "secondary" | "ghost";
    size?: "sm";
    children: ReactNode;
}) {
    const content = useGuideContent(item, href, fileName);
    // Inside the desktop app, for a file it can start, the app installs it and
    // the page shows how that went instead of the browser's guide.
    const desktop = useDesktopReleaseInstaller(item, fileName);
    if (desktop) {
        return (
            <DesktopReleaseInstall
                bridge={desktop}
                item={item}
                href={href}
                fileName={fileName}
                guide={content}
                variant={variant}
                size={size}
            >
                {children}
            </DesktopReleaseInstall>
        );
    }
    return (
        <GuideDownloadLink
            href={href}
            title={fileName}
            content={content}
            className={buttonVariants({ variant, size })}
        >
            {children}
        </GuideDownloadLink>
    );
}
