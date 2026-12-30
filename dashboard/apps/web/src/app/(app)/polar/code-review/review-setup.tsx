"use client";

/**
 * How code review is set up, in the section itself: which model reviews and the
 * ordered models it falls back to, where it runs, and how it reviews (drafts,
 * pushes, instructions). The same card the Agents defaults use, on this
 * person's catch-all tier, so what is saved here is what every run reads.
 */

import { useState } from "react";
import * as core from "@polaris/core";
import { agentText, agentWord } from "@/lib/agents/words";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AgentDefaultsCard, emptyTier } from "@/components/agent-defaults-card";
import type { AgentDefaultsView } from "@/lib/agents/agent-defaults-service";
import { Badge, Card, CardBody, CardHeader, CardTitle, cn, settingType } from "@polaris/ui";
import {
    agentModelChoices,
    saveAgentDefaultsAction
} from "@/app/(app)/polar/code-review/agent-actions";

export interface ExecutionNote {
    readonly visibility: "private" | "public";
    readonly advice: core.ExecutionAdvice;
}

function overrideOf(tier: AgentDefaultsView) {
    return {
        publicRepos: tier.publicRepos,
        privateRepos: tier.privateRepos,
        pullRequests: tier.pullRequests,
        issues: tier.issues,
        gate: tier.gate as core.AgentPolicy["gate"] | null
    };
}

export function ReviewSetup({
    tier,
    platform,
    pools,
    providers,
    notes,
    fallbackModel,
    keys
}: {
    /** Null when this person never saved one: everything inherits. */
    tier: AgentDefaultsView | null;
    platform: AgentDefaultsView;
    pools: Array<{ id: string; name: string }>;
    providers: string[];
    notes: ExecutionNote[];
    fallbackModel: string;
    keys: Readonly<Record<string, "own" | "instance">>;
}) {
    const t = useTranslations("agents");
    const tp = useTranslations("polar");
    const [row, setRow] = useState(tier ?? emptyTier(""));
    const [error, setError] = useState<string | null>(null);

    return (
        <div className="flex flex-col gap-4">
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            <AgentDefaultsCard
                tier={row}
                title={tp("codeReview.setup.title")}
                inherited={core.resolveAgentPolicy(overrideOf(platform))}
                inheritedReview={core.resolveReview(platform.review)}
                inheritedFrom={t("settings.fromDeployment")}
                below={[platform]}
                fallbackModel={fallbackModel}
                keys={keys}
                pools={pools}
                providers={providers}
                loadModels={agentModelChoices}
                save={saveAgentDefaultsAction}
                onChange={setRow}
                onError={setError}
            />
            <Card>
                <CardHeader>
                    <CardTitle>{tp("codeReview.setup.runsTitle")}</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-2">
                    <p className={settingType.hint}>{tp("codeReview.setup.runsHint")}</p>
                    {notes.map((note) => (
                        <div key={note.visibility} className="flex flex-col gap-1">
                            <p className={settingType.small}>
                                <Badge variant="neutral" className="me-1.5">
                                    {note.visibility === "private"
                                        ? tp("codeReview.setup.private")
                                        : tp("codeReview.setup.public")}
                                </Badge>
                                {agentWord(t, "execution", note.advice.execution)}
                                {": "}
                                {agentText(t, note.advice.reason)}
                            </p>
                            {Object.entries(note.advice.unavailable).map(([execution, reason]) => (
                                <p
                                    key={execution}
                                    className={cn(settingType.small, "text-muted-foreground")}
                                >
                                    {agentWord(t, "execution", execution)}
                                    {": "}
                                    {agentText(t, reason ?? "")}
                                </p>
                            ))}
                        </div>
                    ))}
                </CardBody>
            </Card>
        </div>
    );
}
