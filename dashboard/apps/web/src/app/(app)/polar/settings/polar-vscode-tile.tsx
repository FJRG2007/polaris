"use client";

/**
 * Polar's own extension for VS Code, the recommended way in: install the copy
 * this instance serves, then connect it. A build without one shows nothing.
 */

import { useEffect, useState } from "react";
import { useAppUrl } from "@/components/app-url";
import { buttonVariants, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function VsCodeExtensionTile() {
    const t = useTranslations("polar");
    const base = useAppUrl().replace(/\/+$/, "");
    const [version, setVersion] = useState("");
    const [downloaded, setDownloaded] = useState(false);

    useEffect(() => {
        const abort = new AbortController();
        fetch("/api/vscode/extension/version", { signal: abort.signal })
            .then((response) => (response.ok ? response.json() : null))
            .then((body: { version?: unknown } | null) => setVersion(typeof body?.version === "string" ? body.version : ""))
            .catch(() => {});
        return () => abort.abort();
    }, []);

    if (!version) return null;
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border px-3 py-2">
            <div className="min-w-0">
                <h4 className="text-sm font-medium text-foreground">{t("routing.editors.extension.title")}</h4>
                <p className={settingType.hint}>{t("routing.editors.extension.intro")}</p>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <a
                    href="/api/vscode/extension"
                    download
                    className={cn(buttonVariants({ size: "sm" }), "pointer-coarse:min-h-10")}
                    onClick={() => setDownloaded(true)}
                >
                    {t("routing.editors.extension.install")}
                </a>
                <a
                    href={`vscode://polaris.polaris/connect?url=${encodeURIComponent(base)}`}
                    className={cn(buttonVariants({ size: "sm", variant: "outline" }), "pointer-coarse:min-h-10")}
                >
                    {t("routing.editors.extension.connect")}
                </a>
                <span className={cn(settingType.hint, "min-w-0")}>
                    {t("routing.editors.extension.version", { version })}
                </span>
            </div>
            <p className={settingType.hint} role={downloaded ? "status" : undefined}>
                {t("routing.editors.extension.steps")}
            </p>
        </div>
    );
}
