"use client";

/** The apps of a repository that holds several, to choose the ones to deploy and name them. */

import { Checkbox, Input } from "@polaris/ui";
import type { RepoApp } from "@/lib/deploy/repo-apps";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function RepoAppsField({
    apps,
    chosen,
    names,
    onChange,
    onName
}: {
    apps: readonly RepoApp[];
    /** The folders ticked. */
    chosen: ReadonlySet<string>;
    /** The names typed, by folder. One that is not here keeps the app's own. */
    names: ReadonlyMap<string, string>;
    onChange: (chosen: ReadonlySet<string>) => void;
    onName: (directory: string, name: string) => void;
}) {
    const t = useTranslations("deploy");
    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">
                {t("view.repoApps.title")}
            </legend>
            <ul className="flex max-h-64 min-w-0 flex-col divide-y divide-border/60 overflow-y-auto overscroll-contain rounded-md border border-border/60">
                {apps.map((app) => (
                    <li key={app.directory}>
                        <label className="flex min-w-0 items-center gap-3 px-3 py-2">
                            <Checkbox
                                checked={chosen.has(app.directory)}
                                onChange={(event) => {
                                    const next = new Set(chosen);
                                    if (event.target.checked) next.add(app.directory);
                                    else next.delete(app.directory);
                                    onChange(next);
                                }}
                                aria-label={app.directory}
                            />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium" title={app.name}>
                                    {app.name}
                                </span>
                                <span
                                    className="block truncate text-xs text-muted-foreground"
                                    title={app.directory}
                                >
                                    {app.directory}
                                </span>
                            </span>
                            <span className="max-w-32 shrink-0 truncate text-xs text-muted-foreground">
                                {/* i18n-ignore: a file name */}
                                {app.builder === "dockerfile" ? "Dockerfile" : app.framework}
                            </span>
                        </label>
                        {chosen.has(app.directory) && (
                            <div className="pb-2 pe-3 ps-10">
                                <Input
                                    value={names.get(app.directory) ?? app.name}
                                    onChange={(event) => onName(app.directory, event.target.value)}
                                    aria-label={t("view.repoApps.name", {
                                        directory: app.directory
                                    })}
                                />
                            </div>
                        )}
                    </li>
                ))}
            </ul>
            <p className="text-xs text-muted-foreground/70">{t("view.repoApps.hint")}</p>
        </fieldset>
    );
}
