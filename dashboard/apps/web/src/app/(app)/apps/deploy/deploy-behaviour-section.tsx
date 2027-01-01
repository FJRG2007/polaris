"use client";

/**
 * What a deploy does to the version already running: a change-over with no gap,
 * or a restart - and then every reason, in words the operator can act on. Beside
 * it the two settings that change it: sharing volumes for the change-over, and
 * the networks of the operator's own the service joins.
 */

import { Plus, Trash2 } from "lucide-react";
import { Badge, Button, Input, Switch } from "@polaris/ui";
import { CardError, CardSkeleton, SaveBar, SettingsCard, useSavedFlash } from "./settings-kit";
import { useEffect, useMemo, useState } from "react";
import type { RestartReason } from "@/lib/deploy/releases";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { DeployBehaviourView } from "@/lib/deploy/deploy-behaviour";
import { externalNetworksSchema } from "@/lib/deploy/external-networks-schema";
import {
    deployBehaviourAction,
    setBlockVulnerableDeploysAction,
    setExternalNetworksAction,
    setOverlapVolumesAction,
    setUpdateImageAction
} from "./deploy-behaviour-actions";
import { ImageVersionsField } from "./image-versions-field";
import * as polls from "./deploy-polls";

/** One row of the networks form, as typed: the aliases as one comma-separated line. */
interface NetworkRow {
    readonly name: string;
    readonly aliases: string;
}

function rowsOf(view: DeployBehaviourView): NetworkRow[] {
    return view.externalNetworks.map((entry) => ({
        name: entry.name,
        aliases: entry.aliases.join(", ")
    }));
}

function listOf(rows: readonly NetworkRow[]) {
    return rows.map((row) => ({
        name: row.name,
        aliases: row.aliases
            .split(",")
            .map((alias) => alias.trim())
            .filter(Boolean)
    }));
}

/** The cards this draws, which the Settings tab places in its sections. */
export type DeployBehaviourPart = "strategy" | "block" | "networks" | "image";

const ALL_PARTS: readonly DeployBehaviourPart[] = ["strategy", "block", "networks"];

/** The settings index entry each card is found by (service-settings-index.ts). */
const PART_ENTRY = {
    strategy: "deployStrategy",
    block: "blockVulnerable",
    networks: "externalNetworks",
    image: "updateImage"
} as const satisfies Record<DeployBehaviourPart, string>;

/**
 * What the cards read and write, loaded once. The cards sit in different
 * sections of the tab, and each instance holding a copy would let one card save
 * over what another had just stored.
 */
export function useDeployBehaviour(applicationId: string) {
    const t = useTranslations("deployService");
    const [view, setView] = useState<DeployBehaviourView | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [rows, setRows] = useState<NetworkRow[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [networkError, setNetworkError] = useState<string | null>(null);
    const [blockError, setBlockError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [justSaved, markSaved] = useSavedFlash();

    useEffect(() => {
        let active = true;
        void polls.deployBehaviour(applicationId).then(
            (result) => {
                if (!active) return;
                if (result.view) {
                    setView(result.view);
                    setRows(rowsOf(result.view));
                } else setLoadError(result.error ?? t("behaviour.loadFailed"));
            },
            () => active && setLoadError(t("behaviour.loadFailed"))
        );
        return () => {
            active = false;
        };
    }, [applicationId, t]);

    // Checked as it is typed, by the same schema the server saves through. A row
    // still being filled in is incomplete, not wrong: an empty name says nothing.
    const issues = useMemo(() => {
        const found = new Map<string, string>();
        const filled = rows.filter((row) => row.name.trim() !== "");
        const parsed = externalNetworksSchema.safeParse(listOf(filled));
        if (parsed.success) return found;
        for (const issue of parsed.error.issues) {
            const [index, field] = issue.path;
            const key =
                typeof index === "number"
                    ? `${filled[index]?.name.trim() ?? ""}:${String(field ?? "name")}`
                    : "list";
            if (!found.has(key)) found.set(key, issue.message);
        }
        return found;
    }, [rows]);

    return {
        applicationId,
        view,
        setView,
        loadError,
        rows,
        setRows,
        error,
        setError,
        networkError,
        setNetworkError,
        blockError,
        setBlockError,
        saving,
        setSaving,
        justSaved,
        markSaved,
        issues
    };
}

export type DeployBehaviourState = ReturnType<typeof useDeployBehaviour>;

/** The cards `parts` names, drawn from a state `useDeployBehaviour` holds. */
export function DeployBehaviourCards({
    state,
    canConfigure,
    parts = ALL_PARTS
}: {
    state: DeployBehaviourState;
    canConfigure: boolean;
    parts?: readonly DeployBehaviourPart[];
}) {
    const t = useTranslations("deployService");
    const {
        applicationId,
        view,
        setView,
        loadError,
        rows,
        setRows,
        error,
        setError,
        networkError,
        setNetworkError,
        blockError,
        setBlockError,
        saving,
        setSaving,
        justSaved,
        markSaved,
        issues
    } = state;
    const show = (part: DeployBehaviourPart) => parts.includes(part);
    const titleOf = (part: DeployBehaviourPart) =>
        part === "strategy"
            ? t("behaviour.title")
            : part === "block"
              ? t("security.blockTitle")
              : part === "image"
                ? t("behaviour.image")
                : t("behaviour.networks");

    // One card says it, whichever of the cards this draws: the reason is the same.
    if (loadError) {
        const first = parts[0] ?? "strategy";
        return <CardError entry={PART_ENTRY[first]} title={titleOf(first)} message={loadError} />;
    }
    if (!view) {
        return (
            <>
                {parts.map((part) => (
                    <CardSkeleton
                        key={part}
                        entry={PART_ENTRY[part]}
                        title={titleOf(part)}
                        rows={1}
                    />
                ))}
            </>
        );
    }

    const saved = JSON.stringify(listOf(rowsOf(view)));
    const typed = listOf(rows.filter((row) => row.name.trim() !== ""));
    const dirty = JSON.stringify(typed) !== saved;
    const incomplete = rows.some((row) => row.name.trim() === "");

    async function toggleOverlap(next: boolean) {
        if (!view) return;
        const before = view;
        setError(null);
        setView({ ...view, overlapVolumes: next });
        const result = await setOverlapVolumesAction(applicationId, next);
        if (result.error) {
            setView(before);
            setError(result.error);
            return;
        }
        // The promise on screen follows the setting; read it again rather than guess.
        const fresh = await deployBehaviourAction(applicationId);
        if (fresh.view) setView(fresh.view);
    }

    /** Shown at once and put back if the server says no. */
    async function toggleBlock(next: boolean) {
        if (!view || view.blockVulnerableDeploys === next) return;
        const before = view;
        setBlockError(null);
        setView({ ...view, blockVulnerableDeploys: next });
        const result = await setBlockVulnerableDeploysAction(applicationId, next).catch(() => ({
            error: t("security.blockFailed")
        }));
        if (result.error) {
            setView(before);
            setBlockError(result.error);
        }
    }

    /** Shown at once and put back if the server says no. */
    async function toggleImage(next: boolean) {
        if (!view || view.updateImage === next) return;
        const before = view;
        setError(null);
        setView({ ...view, updateImage: next });
        const result = await setUpdateImageAction(applicationId, next).catch(() => ({
            error: t("security.blockFailed")
        }));
        if (result.error) {
            setView(before);
            setError(result.error);
        }
    }

    async function saveNetworks() {
        if (!view || !dirty || issues.size > 0) return;
        const before = view;
        setSaving(true);
        setNetworkError(null);
        setView({ ...view, externalNetworks: externalNetworksSchema.parse(typed) });
        const result = await setExternalNetworksAction(applicationId, typed);
        setSaving(false);
        if (result.error) {
            setView(before);
            setNetworkError(result.error);
        } else {
            setRows(
                typed.map((entry) => ({ name: entry.name, aliases: entry.aliases.join(", ") }))
            );
            markSaved();
        }
    }

    const strategy = view.strategy;
    const listProblem = issues.get("list");
    return (
        <>
            {show("strategy") && (
                <SettingsCard
                    entry="deployStrategy"
                    title={t("behaviour.title")}
                    badge={
                        strategy.mode === "restart" ? (
                            <Badge variant="warning">{t("behaviour.restart")}</Badge>
                        ) : (
                            <Badge variant="success">{t("behaviour.noGap")}</Badge>
                        )
                    }
                    description={
                        strategy.mode === "restart"
                            ? undefined
                            : t(`behaviour.mode.${strategy.mode}`)
                    }
                >
                    {strategy.mode === "restart" && (
                        <ul className="flex list-disc flex-col gap-1 ps-5 text-xs text-muted-foreground">
                            {strategy.reasons.map((reason, index) => (
                                <li key={index}>{reasonText(reason, t)}</li>
                            ))}
                        </ul>
                    )}
                    {view.overlapChoice && (
                        <div className="flex items-start justify-between gap-3 rounded-md bg-surface p-3">
                            <div className="flex min-w-0 flex-col gap-0.5">
                                <span className="text-xs font-medium">
                                    {t("behaviour.overlap")}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {t("behaviour.overlapHint")}
                                </span>
                            </div>
                            <Switch
                                checked={view.overlapVolumes}
                                onChange={(next) => void toggleOverlap(next)}
                                disabled={!canConfigure}
                                aria-label={t("behaviour.overlap")}
                            />
                        </div>
                    )}
                    {error && <p className="text-xs text-danger-ink">{error}</p>}
                </SettingsCard>
            )}

            {show("image") && view.updateImage !== null && (
                <SettingsCard
                    entry="updateImage"
                    title={t("behaviour.image")}
                    description={t("behaviour.imageShort")}
                    learnMore={t("behaviour.imageHint")}
                    actions={
                        <Switch
                            checked={view.updateImage}
                            onChange={(next) => void toggleImage(next)}
                            disabled={!canConfigure}
                            aria-label={t("behaviour.image")}
                        />
                    }
                >
                    {view.updateImage && view.imageTag !== null && (
                        <ImageVersionsField
                            applicationId={applicationId}
                            tag={view.imageTag}
                            saved={view.imageVersions}
                            disabled={!canConfigure}
                            onSaved={(versions) => setView({ ...view, imageVersions: versions })}
                        />
                    )}
                    {error && <p className="text-xs text-danger-ink">{error}</p>}
                </SettingsCard>
            )}

            {show("block") && (
                <SettingsCard
                    entry="blockVulnerable"
                    title={t("security.blockTitle")}
                    description={t("security.blockShort")}
                    learnMore={t("security.blockHint")}
                    actions={
                        <Switch
                            checked={view.blockVulnerableDeploys}
                            onChange={(next) => void toggleBlock(next)}
                            disabled={!canConfigure}
                            aria-label={t("security.blockTitle")}
                        />
                    }
                >
                    {blockError && <p className="text-xs text-danger-ink">{blockError}</p>}
                </SettingsCard>
            )}

            {show("networks") && (
                <SettingsCard
                    entry="externalNetworks"
                    title={t("behaviour.networks")}
                    description={t("behaviour.networksShort")}
                    learnMore={t("behaviour.networksHint", { name: view.defaultAlias })}
                    actions={
                        canConfigure ? (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setRows([...rows, { name: "", aliases: "" }])}
                                disabled={rows.length >= 8}
                            >
                                <Plus aria-hidden /> {t("behaviour.addNetwork")}
                            </Button>
                        ) : undefined
                    }
                    footer={
                        canConfigure ? (
                            <SaveBar
                                dirty={dirty}
                                pending={saving}
                                justSaved={justSaved}
                                invalid={
                                    incomplete
                                        ? t("behaviour.nameMissing")
                                        : issues.size > 0
                                          ? issueText([...issues.values()][0] ?? "", t)
                                          : null
                                }
                                error={networkError}
                                onSave={() => void saveNetworks()}
                                onDiscard={() => setRows(rowsOf(view))}
                            />
                        ) : undefined
                    }
                >
                    {rows.length === 0 && (
                        <p className="text-xs text-foreground-subtle">
                            {t("behaviour.noNetworks")}
                        </p>
                    )}
                    {rows.map((row, index) => {
                        const nameIssue = issues.get(`${row.name.trim()}:name`);
                        const aliasIssue = issues.get(`${row.name.trim()}:aliases`);
                        return (
                            <div key={index} className="flex flex-col gap-1">
                                <div className="flex items-center gap-2">
                                    <Input
                                        value={row.name}
                                        onChange={(event) =>
                                            setRows(
                                                rows.map((r, at) =>
                                                    at === index
                                                        ? { ...r, name: event.target.value }
                                                        : r
                                                )
                                            )
                                        }
                                        placeholder="app_network"
                                        className="h-8 w-40 shrink-0"
                                        disabled={!canConfigure}
                                        aria-label={t("behaviour.networkName")}
                                        aria-invalid={nameIssue ? true : undefined}
                                    />
                                    <Input
                                        value={row.aliases}
                                        onChange={(event) =>
                                            setRows(
                                                rows.map((r, at) =>
                                                    at === index
                                                        ? { ...r, aliases: event.target.value }
                                                        : r
                                                )
                                            )
                                        }
                                        placeholder={view.defaultAlias}
                                        className="h-8 min-w-0 flex-1"
                                        disabled={!canConfigure}
                                        aria-label={t("behaviour.networkAliases")}
                                        aria-invalid={aliasIssue ? true : undefined}
                                    />
                                    {canConfigure && (
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setRows(rows.filter((_, at) => at !== index))
                                            }
                                            className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-danger"
                                            aria-label={t("behaviour.removeNetwork")}
                                            title={t("behaviour.removeNetwork")}
                                        >
                                            <Trash2 className="size-4" />
                                        </button>
                                    )}
                                </div>
                                {(nameIssue || aliasIssue) && (
                                    <p className="text-xs text-danger-ink">
                                        {issueText(nameIssue ?? aliasIssue ?? "", t)}
                                    </p>
                                )}
                            </div>
                        );
                    })}
                    {issues.get("list") && (
                        <p className="text-xs text-danger-ink">
                            {issueText(issues.get("list") ?? "", t)}
                        </p>
                    )}
                    {listProblem && (
                        <p className="text-xs text-danger-ink">{issueText(listProblem, t)}</p>
                    )}
                </SettingsCard>
            )}
        </>
    );
}

type T = NamespaceTranslator<"deployService">;

/** One reason a deploy restarts the service, as a sentence that says what to do. */
function reasonText(reason: RestartReason, t: T): string {
    switch (reason.code) {
        case "hostPort":
            return t("behaviour.reason.hostPort", {
                port: reason.port,
                protocol: reason.protocol.toUpperCase()
            });
        case "volumes":
            return t("behaviour.reason.volumes", { names: reason.names.join(", ") });
        case "newVolumes":
            return t("behaviour.reason.newVolumes", { names: reason.names.join(", ") });
        case "compose":
            return t("behaviour.reason.compose");
        case "edge":
            return t("behaviour.reason.edge");
        case "history":
            return t("behaviour.reason.history");
        case "unreadable":
            return t("behaviour.reason.unreadable");
    }
}

/** A schema issue, which the shared schema gives as a key of the server's own
 *  namespace, in this screen's words. */
function issueText(message: string, t: T): string {
    const key = message.replace(/^issues\./, "");
    switch (key) {
        case "networkName":
            return t("behaviour.issue.networkName");
        case "networkReserved":
            return t("behaviour.issue.networkReserved");
        case "networkAlias":
            return t("behaviour.issue.networkAlias");
        case "networkTwice":
            return t("behaviour.issue.networkTwice");
        default:
            return t("behaviour.issue.networkTooMany");
    }
}
