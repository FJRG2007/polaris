"use client";

/**
 * The list of teams, and the dialog that starts one.
 *
 * A row says what the team costs to understand: how many people, and how much it
 * reaches. Opening one is the panel, which is where the roster and the grants
 * actually live - most visits open no team at all, so none of that is fetched
 * until one is.
 */

import { useState } from "react";
import * as core from "@polaris/core";
import { TeamPanel } from "./team-panel";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import type { TeamView } from "@/lib/orgs/org-service";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { createTeamAction, deleteTeamAction } from "@/app/(app)/account/organizations/actions";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    Textarea,
    useResetOnOpen,
    useOptimisticRemove
} from "@polaris/ui";

export function TeamsView({
    orgId,
    orgName,
    teams,
    currentUserId,
    canManage,
    teamLimit
}: {
    orgId: string;
    orgName: string;
    teams: TeamView[];
    currentUserId: string;
    canManage: boolean;
    teamLimit: number;
}) {
    const t = useTranslations("accountOrgs");
    const router = useRouter();
    const [confirm, confirmElement] = useConfirm();
    const [open, setOpen] = useState<TeamView | null>(null);
    const [creating, setCreating] = useState(false);
    const [error, setError] = useState("");

    const removal = useOptimisticRemove(teams, (team) => team.id);
    const full = teamLimit > 0 && teams.length >= teamLimit;

    return (
        <div className="flex flex-col gap-4">
            {error && (
                <p role="alert" className={cn(settingType.body, "bg-danger-soft text-danger-ink rounded-md px-3 py-2")}>
                    {error}
                </p>
            )}

            <Card>
                <CardHeader className="flex-row items-center justify-between">
                    <CardTitle>
                        {t("teams.title")}
                        <span className={cn(settingType.hint, "ms-2 font-normal")}>
                            {teamLimit > 0 ? t("form.ofLimit", { count: teams.length, limit: teamLimit }) : teams.length}
                        </span>
                    </CardTitle>
                    {canManage && (
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={full}
                            onClick={() => setCreating(true)}
                        >
                            <Plus className="size-4 shrink-0" /> {t("teams.new")}
                        </Button>
                    )}
                </CardHeader>
                <CardBody className="p-0">
                    {/* A table, as the account list under Administration draws
                        one: how many people are on a team and what it reaches
                        are read down a column, and a stack of cards makes each
                        of those a search rather than a glance. */}
                    <div className="overflow-x-auto">
                        <table className={cn(settingType.body, "w-full")}>
                            <thead className={cn(settingType.small, "bg-surface/60 text-muted-foreground text-start")}>
                                <tr>
                                    <th className="px-3 py-2 font-medium">{t("teams.columns.team")}</th>
                                    <th className="px-3 py-2 font-medium">{t("teams.columns.people")}</th>
                                    <th className="px-3 py-2 font-medium">{t("teams.columns.reaches")}</th>
                                    <th className="w-10 px-3 py-2" />
                                </tr>
                            </thead>
                            <tbody>
                                {removal.items.length === 0 ? (
                                    <tr>
                                        <td
                                            colSpan={4}
                                            className="text-muted-foreground px-3 py-8 text-center"
                                        >
                                            {t("teams.empty")}
                                        </td>
                                    </tr>
                                ) : (
                        removal.items.map((team) => (
                            <tr
                                key={team.id}
                                className="border-border hover:bg-muted border-t"
                            >
                                <td className="px-3 py-2">
                                    <button
                                        type="button"
                                        className="min-w-0 text-start"
                                        onClick={() => setOpen(team)}
                                    >
                                        <span className="flex min-w-0 flex-col leading-tight">
                                            <span className={cn(settingType.body, "truncate")} title={team.name}>
                                                {team.name}
                                            </span>
                                            <span className={cn(settingType.hint, "truncate")}>
                                                @{team.slug}
                                            </span>
                                        </span>
                                    </button>
                                </td>
                                <td className={cn(settingType.hint, "whitespace-nowrap px-3 py-2 tabular-nums")}>
                                    {team.memberCount}
                                </td>
                                <td className={cn(settingType.hint, "whitespace-nowrap px-3 py-2")}>
                                    {team.spaceCount + team.folderCount === 0
                                        ? t("teams.noGrants")
                                        : t("teams.grants", { count: team.spaceCount + team.folderCount })}
                                </td>
                                <td className="px-3 py-2 text-end">
                                    {canManage && (
                                        <button
                                            type="button"
                                            aria-label={t("teams.deleteLabel", { name: team.name })}
                                            title={t("form.delete")}
                                            className="text-muted-foreground hover:bg-danger-soft hover:text-danger rounded p-1 transition-colors"
                                            onClick={async () => {
                                                const ok = await confirm({
                                                    title: t("teams.deleteTitle", { name: team.name }),
                                                    description: t("teams.deleteBody"),
                                                    confirmLabel: t("form.delete"),
                                                    danger: true
                                                });
                                                if (!ok) return;
                                                void removal.remove(team.id, () => deleteTeamAction(team.id), {
                                                    onRefused: setError,
                                                    onRemoved: () => router.refresh()
                                                });
                                            }}
                                        >
                                            <Trash2 className="size-4 shrink-0" />
                                        </button>
                                    )}
                                </td>
                            </tr>
                                ))
                                )}
                            </tbody>
                        </table>
                    </div>
                    {full && (
                        <p className={settingType.hint}>
                            {t("teams.full", { limit: teamLimit })}
                        </p>
                    )}
                </CardBody>
            </Card>

            <NewTeamDialog
                orgId={orgId}
                open={creating}
                onOpenChange={setCreating}
                onCreated={() => router.refresh()}
            />

            <TeamPanel
                team={open}
                orgName={orgName}
                canAdmin={canManage}
                currentUserId={currentUserId}
                onClose={() => setOpen(null)}
            />
            {confirmElement}
        </div>
    );
}

function NewTeamDialog({
    orgId,
    open,
    onOpenChange,
    onCreated
}: {
    orgId: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCreated: () => void;
}) {
    const t = useTranslations("accountOrgs");
    const [name, setName] = useState("");
    const [slug, setSlug] = useState("");
    const [slugTouched, setSlugTouched] = useState(false);
    const [description, setDescription] = useState("");
    const [error, setError] = useState("");
    useResetOnOpen(open, () => {
        setName("");
        setSlug("");
        setSlugTouched(false);
        setDescription("");
        setError("");
    });

    const parsed = core.teamSchema.safeParse({ name, slug, description });

    const reset = () => {
        setName("");
        setSlug("");
        setSlugTouched(false);
        setDescription("");
        setError("");
    };

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                onOpenChange(next);
                if (!next) reset();
            }}
        >
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("teams.create.title")}</DialogTitle>
                    <DialogDescription>{t("teams.create.body")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={async (event) => {
                        event.preventDefault();
                        if (!parsed.success) return;
                        setError("");
                        const result = await runAction(
                            () => createTeamAction(orgId, parsed.data),
                            setError
                        );
                        if (!result || result.error) {
                            if (result?.error) setError(result.error);
                            return;
                        }
                        onOpenChange(false);
                        reset();
                        onCreated();
                    }}
                >
                    <label className={cn(settingType.hint, "flex flex-col gap-1")}>
                        {t("form.name")}
                        <Input
                            value={name}
                            autoFocus
                            placeholder={t("teams.create.namePlaceholder")}
                            onChange={(event) => {
                                setName(event.target.value);
                                if (!slugTouched) setSlug(core.suggestSlug(event.target.value));
                            }}
                        />
                    </label>
                    <label className={cn(settingType.hint, "flex flex-col gap-1")}>
                        {t("form.handle")}
                        <Input
                            value={slug}
                            placeholder={t("teams.create.handlePlaceholder")}
                            onChange={(event) => {
                                setSlugTouched(true);
                                setSlug(event.target.value);
                            }}
                        />
                    </label>
                    <label className={cn(settingType.hint, "flex flex-col gap-1")}>
                        {t("form.description")}
                        <Textarea
                            value={description}
                            rows={2}
                            placeholder={t("teams.create.descriptionPlaceholder")}
                            onChange={(event) => setDescription(event.target.value)}
                        />
                    </label>
                    {error && (
                        <p
                            role="alert"
                            className={cn(settingType.body, "bg-danger-soft text-danger-ink rounded-md px-3 py-2")}
                        >
                            {error}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                            {t("form.cancel")}
                        </Button>
                        <Button type="submit" disabled={!parsed.success}>
                            {t("form.create")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
