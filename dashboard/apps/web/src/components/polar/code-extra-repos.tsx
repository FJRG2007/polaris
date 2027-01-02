"use client";

/** The other repositories a task starts with, picked from the connected ones. */

import * as ui from "@polaris/ui";
import { Check, FolderPlus } from "lucide-react";
import { TOUCH_TARGET } from "@/components/use-phone";
import { EXTRA_REPOS_MAX } from "@/lib/agents/extra-repos";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function CodeExtraRepos({
    repos,
    value,
    onChange,
    disabled
}: {
    repos: readonly { id: string; name: string }[];
    value: readonly string[];
    onChange: (next: readonly string[]) => void;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    // One that became the first repository is not counted twice.
    const picked = value.filter((id) => repos.some((repo) => repo.id === id));
    const toggle = (id: string) =>
        onChange(picked.includes(id) ? picked.filter((each) => each !== id) : [...picked, id]);
    return (
        <ui.DropdownMenu>
            <ui.DropdownMenuTrigger asChild>
                <ui.Button variant="ghost" size="sm" className={TOUCH_TARGET} disabled={disabled}>
                    <FolderPlus className="size-4 shrink-0" />
                    {picked.length
                        ? t("code.extraRepos.some", { count: picked.length })
                        : t("code.extraRepos.add")}
                </ui.Button>
            </ui.DropdownMenuTrigger>
            <ui.DropdownMenuContent
                align="start"
                className="max-h-72 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain"
            >
                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                    {repos.length ? t("code.extraRepos.hint") : t("code.extraRepos.none")}
                </p>
                {repos.map((repo) => {
                    const on = picked.includes(repo.id);
                    return (
                        <ui.DropdownMenuItem
                            key={repo.id}
                            disabled={!on && picked.length >= EXTRA_REPOS_MAX}
                            aria-checked={on}
                            role="menuitemcheckbox"
                            onSelect={(event) => {
                                event.preventDefault();
                                toggle(repo.id);
                            }}
                        >
                            <Check className={ui.cn("size-4 shrink-0", !on && "invisible")} />
                            <span className="min-w-0 truncate" title={repo.name}>{repo.name}</span>
                        </ui.DropdownMenuItem>
                    );
                })}
            </ui.DropdownMenuContent>
        </ui.DropdownMenu>
    );
}
