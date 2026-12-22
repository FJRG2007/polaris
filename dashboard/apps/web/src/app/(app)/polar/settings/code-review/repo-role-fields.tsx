"use client";

import { Select, cn, settingType } from "@polaris/ui";
import { AGENT_CLIS, agentCliById } from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CodeModelPicker } from "@/components/polar/code-model-picker";
import type { RepoModelChoices } from "@/lib/agents/repo-model-service";
import { AGENT_ROLES, ROLE_DEFAULTS, type RoleAgents } from "@/lib/agents/agent-roles";
import { AUTOMATIC_PICK, isAutomaticPick, type CodePick } from "@/lib/polar/agents/code-sources";

/** The value the agent picker uses for "nothing set here". */
const INHERIT = "inherit";

/** The look of a form field, for a picker that is not a chip on a composer. */
const FIELD = cn(
    settingType.body,
    "flex h-8 w-full min-w-0 max-w-full items-center justify-start gap-2 rounded-md border border-border bg-field px-2.5 hover:border-border-strong"
);

/** The `provider/model` a session start takes for a pick; empty is the agent's own default. */
function specOf(pick: CodePick): string {
    return isAutomaticPick(pick) || !pick.model ? "" : `${pick.provider}/${pick.model}`;
}

/** The pick a stored `provider/model` is, when a listed source holds it. */
function pickOf(spec: string, choices: RepoModelChoices | null): CodePick | null {
    if (!spec) return AUTOMATIC_PICK;
    for (const source of choices?.sources ?? [])
        for (const model of source.models)
            if (model.model && `${model.provider}/${model.model}` === spec)
                return { source: source.key, provider: model.provider, model: model.model };
    return null;
}

/** The agent and model a coordinator, its workers and a reviewer start on here. */
export function RepoRoleFields({
    value,
    onChange,
    choices
}: {
    value: RoleAgents;
    onChange: (next: RoleAgents) => void;
    /** Every model source, null while they are on their way. */
    choices: RepoModelChoices | null;
}) {
    const t = useTranslations("agents");
    // A role put back to the default is left out rather than kept as
    // undefined, so a page changed and changed back is not dirty.
    const set = (role: (typeof AGENT_ROLES)[number], agent: string, model: string) => {
        const { [role]: _dropped, ...rest } = value;
        onChange(agent ? { ...rest, [role]: { agent, model } } : rest);
    };

    return (
        <section className="flex min-w-0 flex-col gap-3">
            <div className="min-w-0">
                <p className={cn(settingType.body, "font-medium")}>{t("repoRoles.title")}</p>
                <p className={cn(settingType.small, "text-muted-foreground")}>
                    {t("repoRoles.intro")}
                </p>
            </div>
            {AGENT_ROLES.map((role) => {
                const saved = value[role];
                const model = saved?.model ?? "";
                const fallback =
                    agentCliById(ROLE_DEFAULTS[role].agent)?.label ?? ROLE_DEFAULTS[role].agent;
                return (
                    <div
                        key={role}
                        className="grid min-w-0 gap-2 sm:grid-cols-[8rem_minmax(0,1fr)_minmax(0,1fr)] sm:items-start"
                    >
                        <span className={cn(settingType.body, "truncate pt-1.5")}>
                            {t(`repoRoles.roles.${role}`)}
                        </span>
                        <Select
                            aria-label={t("repoRoles.agent", {
                                role: t(`repoRoles.roles.${role}`)
                            })}
                            value={saved?.agent ?? INHERIT}
                            onValueChange={(agent) =>
                                set(
                                    role,
                                    agent === INHERIT ? "" : agent,
                                    agent === saved?.agent ? model : ""
                                )
                            }
                            options={[
                                {
                                    value: INHERIT,
                                    label: t("repoRoles.inherit", { agent: fallback })
                                },
                                ...AGENT_CLIS.map((cli) => ({ value: cli.id, label: cli.label }))
                            ]}
                        />
                        <CodeModelPicker
                            sources={choices?.sources ?? null}
                            problems={choices?.problems ?? null}
                            modelIds={choices?.slugs ?? null}
                            value={pickOf(model, choices)}
                            onChange={(pick) => saved && set(role, saved.agent, specOf(pick))}
                            automatic
                            automaticHint={t("repoRoles.automaticHint")}
                            unknownLabel={model || t("repoRoles.automatic")}
                            triggerClassName={FIELD}
                            disabled={!saved}
                        />
                    </div>
                );
            })}
        </section>
    );
}
