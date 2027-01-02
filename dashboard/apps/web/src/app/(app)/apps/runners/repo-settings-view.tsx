"use client";

import { useKept } from "./kept";
import { CiKept } from "./ci-card";
import { RowsWaiting } from "./waiting";
import { RepoPolicyCard } from "./repos/repos-view";
import { SecretsView } from "./secrets/secrets-view";
import type { ComponentProps, ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export interface SettingsFacts {
    cards: Array<ComponentProps<typeof RepoPolicyCard> & { id: string }>;
    /** More than one pool serves it, and whether they decide alike. */
    shared: { count: number; uniform: boolean } | null;
    secretPools: ComponentProps<typeof SecretsView>["pools"];
}

export function RepoSettingsView({ facts, ci }: { facts: SettingsFacts; ci: ReactNode }) {
    const t = useTranslations("runners");
    const { cards, shared, secretPools } = facts;
    return (
        <div className="flex flex-col gap-6">
            {ci}
            <section className="flex flex-col gap-3">
                {shared ? (
                    <p className={shared.uniform ? "text-xs text-muted-foreground" : "text-xs text-warning"}>
                        {shared.uniform
                            ? t("view.settings.shared", { count: shared.count })
                            : t("view.settings.differs")}
                    </p>
                ) : null}
                {cards.map(({ id, ...card }) => (
                    <RepoPolicyCard key={id} {...card} />
                ))}
            </section>
            <section className="flex flex-col gap-2">
                <h2 className="text-sm font-medium">{t("secrets.title")}</h2>
                <p className="text-xs text-muted-foreground">{t("secrets.description")}</p>
                <SecretsView pools={secretPools} />
            </section>
        </div>
    );
}

export function SettingsKept({ repo }: { repo: string }) {
    const facts = useKept<SettingsFacts>(`settings.${repo}`);
    return facts ? <RepoSettingsView facts={facts} ci={<CiKept repoKey={repo} />} /> : <RowsWaiting rows={2} />;
}
