"use client";

/**
 * What each group at the identity provider gives in Polaris: a role in an
 * organization, with a team if one is picked, or a role in Polaris itself.
 *
 * Edited as one list and saved at once. The groups the last sign-in carried are
 * offered as they were sent, because half the providers send an id where the
 * administrator expects a name.
 */

import * as core from "@polaris/core";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { SsoGroupsView } from "@/lib/sso-groups";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    saveSsoGroupsAction,
    searchSsoOrgsAction,
    ssoGroupsAction,
    ssoOrgOptionsAction
} from "./group-actions";
import { AsyncSelect, Button, cn, Input, Select, settingType, Skeleton, useToast } from "@polaris/ui";

/** The picker's value for a role in Polaris itself rather than in an organization. */
const POLARIS = "polaris";

interface Row {
    readonly key: number;
    readonly group: string;
    /** An organization's id, `POLARIS`, or "" while nothing is picked. */
    readonly place: string;
    readonly placeName: string | null;
    readonly role: string;
    readonly teamId: string | null;
}

let nextKey = 0;
const blank = (group = ""): Row => ({
    key: ++nextKey,
    group,
    place: "",
    placeName: null,
    role: "",
    teamId: null
});

function rowsOf(view: SsoGroupsView): Row[] {
    return view.rules.map(({ rule, orgName }) => ({
        ...blank(rule.group),
        ...(rule.kind === "org"
            ? { place: rule.orgId, placeName: orgName, role: rule.role, teamId: rule.teamId }
            : { place: POLARIS, role: rule.roleId })
    }));
}

function ruleOf(row: Row): unknown {
    return row.place === POLARIS
        ? { kind: "polaris", group: row.group, roleId: row.role }
        : { kind: "org", group: row.group, orgId: row.place, role: row.role, teamId: row.teamId };
}

const shape = (rows: readonly Row[]): string => JSON.stringify(rows.map(ruleOf));

export function GroupRules({
    providerId,
    attribute,
    onEdit
}: {
    providerId: string;
    /** The attribute the provider lists groups in, or null when none is set. */
    attribute: string | null;
    onEdit: () => void;
}) {
    const t = useTranslations("admin");
    const format = useDisplayFormat();
    const toast = useToast();
    const [view, setView] = useState<SsoGroupsView | null>(null);
    const [failed, setFailed] = useState(false);
    const [rows, setRows] = useState<Row[]>([]);
    const [saved, setSaved] = useState("[]");
    const [pending, setPending] = useState(false);
    const [problem, setProblem] = useState<number | "all" | null>(null);

    useEffect(() => {
        let live = true;
        void ssoGroupsAction(providerId)
            .catch(() => null)
            .then((found) => {
                if (!live) return;
                if (!found) return setFailed(true);
                const loaded = rowsOf(found);
                setView(found);
                setRows(loaded);
                setSaved(shape(loaded));
            });
        return () => {
            live = false;
        };
    }, [providerId]);

    const parsed = core.ssoGroupRulesSchema.safeParse(rows.map(ruleOf));
    const changed = shape(rows) !== saved;
    const unused = (view?.last?.groups ?? []).filter(
        (group) => !rows.some((row) => core.sameSsoGroup(row.group, group))
    );

    function change(key: number, next: Partial<Row>): void {
        setProblem(null);
        setRows((list) => list.map((row) => (row.key === key ? { ...row, ...next } : row)));
    }

    async function save(): Promise<void> {
        if (!parsed.success || !changed || pending) return;
        const sent = shape(rows);
        setPending(true);
        setProblem(null);
        const outcome = await saveSsoGroupsAction(providerId, parsed.data).catch(() => ({
            ok: false as const,
            at: null
        }));
        setPending(false);
        if (!outcome.ok) return setProblem(outcome.at ?? "all");
        setSaved(sent);
        toast.show({ title: t("sso.groups.saved") });
    }

    return (
        <section className="flex flex-col gap-3 border-t border-border pt-4">
            <div className="min-w-0">
                <h3 className={cn(settingType.body, "font-medium")}>{t("sso.groups.title")}</h3>
                <p className={settingType.hint}>{t("sso.groups.hint")}</p>
            </div>
            {failed ? (
                <p className={settingType.error}>{t("sso.groups.loadFailed")}</p>
            ) : attribute === null ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className={cn(settingType.body, "min-w-0 flex-[1_1_14rem] text-muted-foreground")}>
                        {t("sso.groups.noAttribute")}
                    </p>
                    <Button type="button" size="sm" variant="secondary" onClick={onEdit}>
                        {t("sso.groups.setAttribute")}
                    </Button>
                </div>
            ) : !view ? (
                <Skeleton className="h-16 w-full" />
            ) : (
                <>
                    {rows.map((row, index) => (
                        <RuleRow
                            key={row.key}
                            row={row}
                            roles={view.roles}
                            wrong={problem === index}
                            onChange={(next) => change(row.key, next)}
                            onRemove={() => {
                                setProblem(null);
                                setRows((list) => list.filter((one) => one.key !== row.key));
                            }}
                        />
                    ))}
                    {view.last ? (
                        <div className="flex flex-col gap-1.5">
                            <p className={settingType.hint}>
                                {view.last.groups.length === 0
                                    ? t("sso.groups.lastNone", { when: format.dateTime(view.last.at) })
                                    : t("sso.groups.last", { when: format.dateTime(view.last.at) })}
                            </p>
                            {unused.length > 0 && (
                                <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto overscroll-contain">
                                    {unused.map((group) => (
                                        <Button
                                            key={group}
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            className="max-w-full"
                                            title={group}
                                            onClick={() => setRows((list) => [...list, blank(group)])}
                                        >
                                            <Plus className="size-3.5 shrink-0" />
                                            <span className="min-w-0 truncate">{group}</span>
                                        </Button>
                                    ))}
                                </div>
                            )}
                        </div>
                    ) : null}
                    {problem === "all" ? (
                        <p className={settingType.error}>{t("sso.problems.failed")}</p>
                    ) : null}
                    <div className="flex flex-wrap justify-between gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={rows.length >= core.SSO_MAX_GROUP_RULES}
                            onClick={() => setRows((list) => [...list, blank()])}
                        >
                            <Plus className="size-4" /> {t("sso.groups.add")}
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            disabled={pending || !parsed.success || !changed}
                            onClick={() => void save()}
                        >
                            {pending ? t("sso.form.saving") : t("sso.form.save")}
                        </Button>
                    </div>
                </>
            )}
        </section>
    );
}

/** What each organization offers, asked once however many rules name it. */
const offered = new Map<string, ReturnType<typeof ssoOrgOptionsAction>>();

function useOrgOptions(place: string) {
    const [options, setOptions] = useState<Awaited<ReturnType<typeof ssoOrgOptionsAction>>>(null);
    useEffect(() => {
        let live = true;
        setOptions(null);
        if (!place || place === POLARIS) return;
        const answer = offered.get(place) ?? ssoOrgOptionsAction(place).catch(() => null);
        offered.set(place, answer);
        // Kept for the rows drawn together, not for as long as the page is open.
        setTimeout(() => offered.delete(place), 30_000);
        void answer.then((found) => live && setOptions(found));
        return () => {
            live = false;
        };
    }, [place]);
    return options;
}

function RuleRow({
    row,
    roles,
    wrong,
    onChange,
    onRemove
}: {
    row: Row;
    roles: SsoGroupsView["roles"];
    wrong: boolean;
    onChange: (next: Partial<Row>) => void;
    onRemove: () => void;
}) {
    const t = useTranslations("admin");
    const options = useOrgOptions(row.place);
    const inPolaris = row.place === POLARIS;
    const roleOptions = useMemo(
        () =>
            inPolaris
                ? roles.map((role) => ({ value: role.id, label: role.name }))
                : (options?.roles ?? []).map((role) => ({ value: role.slug, label: role.name })),
        [inPolaris, roles, options]
    );
    return (
        <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
            <div className="flex items-center gap-2">
                <Input
                    value={row.group}
                    onChange={(event) => onChange({ group: event.target.value })}
                    placeholder={t("sso.groups.group")}
                    aria-label={t("sso.groups.group")}
                    maxLength={256}
                    className="min-w-0 flex-1"
                />
                <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={onRemove}
                    aria-label={t("sso.groups.remove", { group: row.group })}
                >
                    <Trash2 className="size-4" />
                </Button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <AsyncSelect<{ id: string; name: string; slug: string }>
                    aria-label={t("sso.groups.place")}
                    placeholder={t("sso.groups.place")}
                    searchPlaceholder={t("sso.groups.placeSearch")}
                    value={row.place || null}
                    selectedLabel={inPolaris ? t("sso.groups.polaris") : (row.placeName ?? undefined)}
                    fixed={[{ value: POLARIS, label: t("sso.groups.polaris") }]}
                    cacheKey="sso-group-orgs"
                    load={({ query, cursor }) => searchSsoOrgsAction({ query, cursor })}
                    itemValue={(org) => org.id}
                    itemLabel={(org) => org.name}
                    itemDetail={(org) => org.slug}
                    onValueChange={(place, org) =>
                        onChange({ place, placeName: org?.name ?? null, role: "", teamId: null })
                    }
                />
                <Select
                    aria-label={t("sso.groups.role")}
                    placeholder={t("sso.groups.role")}
                    value={row.role}
                    options={roleOptions}
                    disabled={roleOptions.length === 0}
                    onValueChange={(role) => onChange({ role })}
                />
                {!inPolaris && (
                    <Select
                        aria-label={t("sso.groups.team")}
                        value={row.teamId ?? ""}
                        options={[
                            { value: "", label: t("sso.groups.noTeam") },
                            ...(options?.teams ?? []).map((team) => ({
                                value: team.id,
                                label: team.name
                            }))
                        ]}
                        disabled={(options?.teams.length ?? 0) === 0}
                        onValueChange={(team) => onChange({ teamId: team || null })}
                    />
                )}
            </div>
            {wrong ? <p className={settingType.error}>{t("sso.groups.gone")}</p> : null}
        </div>
    );
}
