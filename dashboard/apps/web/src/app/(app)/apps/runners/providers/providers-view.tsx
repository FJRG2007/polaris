"use client";

/** The CI accounts runners may borrow and the groups that order them. */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, X } from "lucide-react";
import type { CiAccountView, CiGroupView } from "@/lib/runners/backends/store";
import { removeBackendAction, removeGroupAction, saveBackendAction, saveGroupAction } from "./actions";
import {
    Badge,
    Button,
    Card,
    CardBody,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    Select
} from "@polaris/ui";
import {
    CI_GROUP_MODES,
    CI_PROVIDER_NAMES,
    CIRCLECI_RESOURCE_CLASSES,
    GROUNDBOX_MINUTES_MOST,
    GROUNDBOX_PLATFORMS,
    GROUNDBOX_SIZES,
    buildkiteConfigSchema,
    ciGroupInputSchema,
    circleciConfigSchema,
    groundboxConfigSchema,
    memberKey,
    type CiGroupMember,
    type CiGroupMode,
    type GroundboxPlatform
} from "@polaris/core";

type Translator = ReturnType<typeof useTranslations<"runnerBackends">>;
type Key = NamespaceKey<"runnerBackends">;

interface Pool {
    id: string;
    name: string;
    groupId: string | null;
}

// i18n-ignore system names
const PLATFORM_NAMES: Record<GroundboxPlatform, string> = {
    linux: "Linux x64",
    arm64: "Linux arm64",
    macos: "macOS",
    windows: "Windows"
};

/** A month of machine-medium time on CircleCI's free plan. */
const CIRCLECI_FREE_MINUTES = 3000;

function serviceName(t: Translator, account: CiAccountView): string {
    return account.provider === "github" ? t("github.name") : CI_PROVIDER_NAMES[account.provider];
}

function memberName(t: Translator, member: CiGroupMember, accounts: readonly CiAccountView[]): string {
    if (member.kind === "own") return t("groups.own");
    const account = accounts.find((entry) => entry.backend?.id === member.id);
    return account ? `${serviceName(t, account)} (${account.label})` : t("groups.missing");
}

export function ProvidersView({
    accounts,
    groups,
    pools,
    repos
}: {
    accounts: CiAccountView[];
    groups: CiGroupView[];
    pools: Pool[];
    repos: string[];
}) {
    const t = useTranslations("runnerBackends");
    const router = useRouter();
    const [confirm, confirmDialog] = useConfirm();
    const [error, setError] = useState<string | null>(null);
    const [account, setAccount] = useState<CiAccountView | null>(null);
    const [group, setGroup] = useState<CiGroupView | "new" | null>(null);

    async function remove(title: string, description: string, run: () => Promise<{ error?: string }>) {
        setError(null);
        await confirm({
            title,
            description,
            danger: true,
            run: async () => {
                const result = await run();
                if (result.error) setError(result.error);
                router.refresh();
            }
        });
    }

    function status(entry: CiAccountView) {
        const backend = entry.backend;
        if (!backend) return <Badge>{t("accounts.notSetUp")}</Badge>;
        if (!backend.ready) {
            return <Badge variant="danger">{t(`failures.${backend.lastFailure ?? "setup"}` as Key)}</Badge>;
        }
        if (backend.cooldownUntil) {
            return <Badge variant="warning">{t(`failures.${backend.lastFailure ?? "start"}` as Key)}</Badge>;
        }
        if (backend.monthlyMinutes !== null &&
            backend.minutesUsed !== null &&
            backend.minutesUsed >= backend.monthlyMinutes) {
            return <Badge variant="warning">{t("failures.quota")}</Badge>;
        }
        return <Badge variant="success">{t("accounts.ready")}</Badge>;
    }

    /** What Groundbox refused, with what to do about it. */
    function blocker(entry: CiAccountView) {
        const backend = entry.backend;
        if (entry.provider !== "groundbox" || !backend || (backend.ready && !backend.cooldownUntil)) return null;
        const failure = backend.lastFailure;
        if (failure !== "plan" && failure !== "platform" && failure !== "size" && failure !== "closed") return null;
        const config = groundboxConfigSchema.safeParse(backend.config);
        return (
            <p className="w-full text-xs text-muted-foreground">
                {t(`groundbox.errors.${failure === "closed" ? "runners" : failure}` as Key, {
                    platform: PLATFORM_NAMES[config.success ? config.data.platform : "linux"]
                })}
            </p>
        );
    }

    return (
        <div className="flex flex-col gap-6">
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}

            <section className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-medium">{t("accounts.title")}</h2>
                    <Button asChild size="sm" variant="secondary">
                        <Link href="/account/connections" prefetch={false}>
                            <Plus className="size-4" /> {t("accounts.link")}
                        </Link>
                    </Button>
                </div>
                {accounts.length === 0 ? (
                    <EmptyState title={t("accounts.empty")} description={t("accounts.emptyHint")} />
                ) : (
                    <ul className="flex flex-col gap-2">
                        {accounts.map((entry) => (
                            <li key={entry.connectionId}>
                                <Card>
                                    <CardBody className="flex flex-wrap items-center gap-2">
                                        <span
                                            className="min-w-0 flex-1 basis-48 truncate text-sm font-medium"
                                            title={entry.label}
                                        >
                                            {serviceName(t, entry)} - {entry.label}
                                        </span>
                                        {entry.backend ? (
                                            <span className="text-xs text-muted-foreground">
                                                {entry.backend.minutesUsed === null
                                                    ? t("accounts.usageUnknown")
                                                    : entry.backend.monthlyMinutes === null
                                                      ? t("accounts.used", { used: entry.backend.minutesUsed })
                                                      : t("accounts.usedOf", {
                                                            used: entry.backend.minutesUsed,
                                                            limit: entry.backend.monthlyMinutes
                                                        })}
                                            </span>
                                        ) : null}
                                        {status(entry)}
                                        <Button size="sm" variant="secondary" onClick={() => setAccount(entry)}>
                                            {entry.backend ? t("accounts.edit") : t("accounts.setUp")}
                                        </Button>
                                        {entry.backend ? (
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                aria-label={t("accounts.stop", { name: entry.label })}
                                                title={t("accounts.stop", { name: entry.label })}
                                                onClick={() =>
                                                    void remove(
                                                        t("accounts.stop", { name: entry.label }),
                                                        t("accounts.stopHint"),
                                                        () => removeBackendAction(entry.backend!.id)
                                                    )
                                                }
                                            >
                                                <Trash2 className="size-4" />
                                            </Button>
                                        ) : null}
                                        {blocker(entry)}
                                    </CardBody>
                                </Card>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-medium">{t("groups.title")}</h2>
                    <Button size="sm" variant="secondary" onClick={() => setGroup("new")}>
                        <Plus className="size-4" /> {t("groups.add")}
                    </Button>
                </div>
                {groups.length === 0 ? (
                    <EmptyState title={t("groups.empty")} description={t("groups.emptyHint")} />
                ) : (
                    <ul className="flex flex-col gap-2">
                        {groups.map((entry) => (
                            <li key={entry.id}>
                                <Card>
                                    <CardBody className="flex flex-wrap items-center gap-2">
                                        <span className="min-w-0 flex-1 basis-48">
                                            <span className="block truncate text-sm font-medium" title={entry.name}>
                                                {entry.name}
                                            </span>
                                            <span className="block text-xs text-muted-foreground">
                                                {entry.members.map((m) => memberName(t, m, accounts)).join(", ")}
                                            </span>
                                        </span>
                                        <Badge>{t(`modes.${entry.mode}` as Key)}</Badge>
                                        <span className="text-xs text-muted-foreground">
                                            {t("groups.pools", { count: entry.poolIds.length })}
                                        </span>
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            aria-label={t("groups.edit", { name: entry.name })}
                                            title={t("groups.edit", { name: entry.name })}
                                            onClick={() => setGroup(entry)}
                                        >
                                            <Pencil className="size-4" />
                                        </Button>
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            aria-label={t("groups.remove", { name: entry.name })}
                                            title={t("groups.remove", { name: entry.name })}
                                            onClick={() =>
                                                void remove(
                                                    t("groups.remove", { name: entry.name }),
                                                    t("groups.removeHint"),
                                                    () => removeGroupAction(entry.id)
                                                )
                                            }
                                        >
                                            <Trash2 className="size-4" />
                                        </Button>
                                    </CardBody>
                                </Card>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            {account ? <AccountDialog account={account} repos={repos} onClose={() => setAccount(null)} /> : null}
            {group ? (
                <GroupDialog
                    group={group === "new" ? null : group}
                    accounts={accounts}
                    pools={pools}
                    onClose={() => setGroup(null)}
                />
            ) : null}
            {confirmDialog}
        </div>
    );
}

function Labeled({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
    return (
        <label className="flex flex-col gap-1 text-sm">
            <span>{label}</span>
            {children}
            {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
        </label>
    );
}

function AccountDialog({
    account,
    repos,
    onClose
}: {
    account: CiAccountView;
    repos: string[];
    onClose: () => void;
}) {
    const t = useTranslations("runnerBackends");
    const router = useRouter();
    const [pending, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);
    const circle = account.provider === "circleci";
    const github = account.provider === "github";
    const groundbox = account.provider === "groundbox";
    const held = (account.backend?.config ?? {}) as Record<string, string | undefined>;
    const [fields, setFields] = useState<Record<string, string>>(
        groundbox
            ? {
                  platform: held.platform ?? "linux",
                  vcpus: String(held.vcpus ?? 4),
                  maxMinutes: String(held.maxMinutes ?? GROUNDBOX_MINUTES_MOST)
              }
            : {
                repo: held.repo ?? repos[0] ?? "",
                ...(circle
                    ? {
                          projectSlug: held.projectSlug ?? "",
                          branch: held.branch ?? "main",
                          resourceClass: held.resourceClass ?? "medium"
                      }
                    : {
                          organization: held.organization ?? "",
                          clusterId: held.clusterId ?? "",
                          queue: held.queue ?? "",
                          arch: held.arch ?? "x64"
                      })
              }
    );
    const [minutes, setMinutes] = useState(
        account.backend ? String(account.backend.monthlyMinutes ?? "") : circle ? String(CIRCLECI_FREE_MINUTES) : ""
    );

    const config = Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, value.trim()]));
    const schema = groundbox ? groundboxConfigSchema : circle ? circleciConfigSchema : buildkiteConfigSchema;
    const valid = github || schema.safeParse(config).success;
    const limit = minutes.trim() === "" ? null : Number(minutes);
    const limitValid = limit === null || (Number.isInteger(limit) && limit > 0);

    const set = (name: string) => (value: string) => setFields((current) => ({ ...current, [name]: value }));
    const text = (name: string) => (
        <Labeled key={name} label={t(`fields.${name}` as Key)} hint={t(`hints.${name}` as Key)}>
            <Input
                value={fields[name] ?? ""}
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => set(name)(event.target.value)}
            />
        </Labeled>
    );
    const choice = (name: string, values: readonly string[]) => (
        <Labeled label={t(`fields.${name}` as Key)}>
            <Select
                value={fields[name] ?? ""}
                onValueChange={set(name)}
                options={values.map((value) => ({ value, label: value }))}
            />
        </Labeled>
    );

    function save() {
        setError(null);
        startTransition(async () => {
            const result = await saveBackendAction({
                connectionId: account.connectionId,
                config: github ? {} : config,
                monthlyMinutes: limit
            });
            router.refresh();
            if (result.error) setError(result.error);
            else onClose();
        });
    }

    return (
        <Dialog open onOpenChange={(next) => (next || pending ? undefined : onClose())}>
            <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>
                        {serviceName(t, account)} - {account.label}
                    </DialogTitle>
                    <DialogDescription>
                        {github
                            ? t("github.steps")
                            : groundbox
                              ? t("groundbox.steps")
                              : circle
                                ? t("circleci.steps")
                                : t("buildkite.steps")}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    {github || groundbox ? null : repos.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("errors.noRepo")}</p>
                    ) : (
                        <Labeled label={t("fields.repo")} hint={circle ? t("circleci.repo") : t("buildkite.repo")}>
                            <Select
                                value={fields.repo ?? ""}
                                onValueChange={set("repo")}
                                options={repos.map((value) => ({ value, label: value }))}
                            />
                        </Labeled>
                    )}
                    {github ? null : groundbox ? (
                        <>
                            <Labeled label={t("fields.platform")} hint={t("hints.platform")}>
                                <Select
                                    value={fields.platform ?? "linux"}
                                    onValueChange={(value) => {
                                        const sizes = GROUNDBOX_SIZES[value as GroundboxPlatform];
                                        setFields((current) => ({
                                            ...current,
                                            platform: value,
                                            // A size the new system does not sell moves to one it does.
                                            vcpus: sizes.includes(Number(current.vcpus))
                                                ? (current.vcpus ?? "")
                                                : String(sizes[0])
                                        }));
                                    }}
                                    options={GROUNDBOX_PLATFORMS.map((value) => ({
                                        value,
                                        label: PLATFORM_NAMES[value]
                                    }))}
                                />
                            </Labeled>
                            {choice(
                                "vcpus",
                                GROUNDBOX_SIZES[(fields.platform ?? "linux") as GroundboxPlatform].map(String)
                            )}
                            {text("maxMinutes")}
                        </>
                    ) : circle ? (
                        <>
                            {text("projectSlug")}
                            {text("branch")}
                            {choice("resourceClass", CIRCLECI_RESOURCE_CLASSES)}
                        </>
                    ) : (
                        <>
                            {text("organization")}
                            {text("clusterId")}
                            {text("queue")}
                            {choice("arch", ["x64", "arm64"])}
                        </>
                    )}
                    <Labeled label={t("fields.monthlyMinutes")} hint={t("hints.monthlyMinutes")}>
                        <Input
                            type="number"
                            min={1}
                            inputMode="numeric"
                            value={minutes}
                            onChange={(event) => setMinutes(event.target.value)}
                        />
                    </Labeled>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <Button disabled={!valid || !limitValid || pending} onClick={save}>
                        {pending ? t("accounts.checking") : t("accounts.save")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function GroupDialog({
    group,
    accounts,
    pools,
    onClose
}: {
    group: CiGroupView | null;
    accounts: CiAccountView[];
    pools: Pool[];
    onClose: () => void;
}) {
    const t = useTranslations("runnerBackends");
    const router = useRouter();
    const [pending, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);
    const [name, setName] = useState(group?.name ?? "");
    const [mode, setMode] = useState<CiGroupMode>(group?.mode ?? "fallback");
    const [members, setMembers] = useState<CiGroupMember[]>(group?.members ?? [{ kind: "own" }]);
    const [chosen, setChosen] = useState<string[]>(group?.poolIds ?? []);

    const all: CiGroupMember[] = [
        { kind: "own" },
        ...accounts.flatMap((entry) => (entry.backend ? [{ kind: "backend" as const, id: entry.backend.id }] : []))
    ];
    const used = new Set(members.map(memberKey));
    const free = all.filter((member) => !used.has(memberKey(member)));
    const valid = ciGroupInputSchema.safeParse({ name, mode, members }).success;

    function move(index: number, by: number) {
        const next = [...members];
        const [entry] = next.splice(index, 1);
        next.splice(index + by, 0, entry!);
        setMembers(next);
    }

    function save() {
        setError(null);
        startTransition(async () => {
            const result = await saveGroupAction(group?.id ?? null, { name, mode, members }, chosen);
            router.refresh();
            if (result.error) setError(result.error);
            else onClose();
        });
    }

    const icon = (label: string, onClick: () => void, child: React.ReactNode, disabled = false) => (
        <Button size="icon" variant="ghost" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
            {child}
        </Button>
    );

    return (
        <Dialog open onOpenChange={(next) => (next || pending ? undefined : onClose())}>
            <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{group ? t("groups.edit", { name: group.name }) : t("groups.add")}</DialogTitle>
                    <DialogDescription>
                        {t("groups.intro")} {t("github.when")}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <Labeled label={t("fields.name")}>
                        <Input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
                    </Labeled>
                    <Labeled label={t("fields.mode")} hint={t(`modeHints.${mode}` as Key)}>
                        <Select
                            value={mode}
                            onValueChange={(value) => setMode(value as CiGroupMode)}
                            options={CI_GROUP_MODES.map((value) => ({ value, label: t(`modes.${value}` as Key) }))}
                        />
                    </Labeled>
                    <ol className="flex flex-col gap-1">
                        {members.map((member, index) => (
                            <li key={memberKey(member)} className="flex items-center gap-1 text-sm">
                                <span className="min-w-0 flex-1 truncate">
                                    {index + 1}. {memberName(t, member, accounts)}
                                </span>
                                {icon(t("groups.up"), () => move(index, -1), <ArrowUp className="size-4" />, index === 0)}
                                {icon(
                                    t("groups.down"),
                                    () => move(index, 1),
                                    <ArrowDown className="size-4" />,
                                    index === members.length - 1
                                )}
                                {icon(
                                    t("groups.drop"),
                                    () => setMembers(members.filter((_, at) => at !== index)),
                                    <X className="size-4" />,
                                    members.length === 1
                                )}
                            </li>
                        ))}
                    </ol>
                    {free.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                            {free.map((member) => (
                                <Button
                                    key={memberKey(member)}
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => setMembers([...members, member])}
                                >
                                    <Plus className="size-4" /> {memberName(t, member, accounts)}
                                </Button>
                            ))}
                        </div>
                    ) : null}
                    <fieldset className="flex flex-col gap-1">
                        <legend className="text-sm">{t("groups.usedBy")}</legend>
                        {pools.length === 0 ? (
                            <p className="text-xs text-muted-foreground">{t("groups.noPools")}</p>
                        ) : (
                            pools.map((pool) => (
                                <label key={pool.id} className="flex items-center gap-2 text-sm">
                                    <input
                                        type="checkbox"
                                        checked={chosen.includes(pool.id)}
                                        onChange={(event) =>
                                            setChosen(
                                                event.target.checked
                                                    ? [...chosen, pool.id]
                                                    : chosen.filter((id) => id !== pool.id)
                                            )
                                        }
                                    />
                                    <span className="min-w-0 truncate" title={pool.name}>{pool.name}</span>
                                </label>
                            ))
                        )}
                    </fieldset>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <Button disabled={!valid || pending} onClick={save}>
                        {pending ? t("groups.saving") : t("groups.save")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
