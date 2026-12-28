"use client";

/**
 * The groups directory.
 *
 * The same shape as the people directory next to it: a search over what is
 * already on the page, one row per group, and everything that changes a group
 * behind the row rather than on it. It used to be a create form pinned to a
 * third of the screen and a stack of cards, which meant a deployment with a
 * dozen groups was a page nobody could scan - every card carried its whole
 * membership, its add-a-member picker and its delete button whether or not
 * anybody was looking at it.
 *
 * Membership is the thing an operator actually comes here to change, so the row
 * shows who is in the group and opens on the dialog that changes it.
 *
 * A roster arrives a page at a time and the rest is read as the dialog scrolls;
 * somebody to add is found by name rather than picked from a list of every
 * account, which on a deployment serving thousands was a select nobody could open.
 */

import { searchItems, type SearchField } from "@polaris/core/search-text";
import { useRouter } from "next/navigation";
import { Avatar, AvatarStack } from "@/components/avatar";
import { Plus, Search, Trash2, UserPlus, Users, X } from "lucide-react";
import { PersonName, PersonRow } from "@/components/person-name";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useMemo, useState, useTransition, type FormEvent, type UIEvent } from "react";
import type { Page } from "@/lib/pagination/cursor";
import { PeoplePicker } from "@/components/people-picker";
import { AccessLimits } from "@/components/access-limits";
import { usePagedList } from "@/components/paged-list/use-paged-list";
import {
    addGroupMemberAction,
    createGroupAction,
    deleteGroupAction,
    findGroupCandidatesAction,
    findGroupsByMemberAction,
    listGroupMembersAction,
    removeGroupMemberAction
} from "./actions";
import {
    Badge,
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    cn,
    settingType,
    removingRow
} from "@polaris/ui";

export interface UserOption {
    id: string;
    name: string;
    email: string;
}
export interface GroupRow {
    id: string;
    name: string;
    description: string | null;
    isSystem: boolean;
    /** How many are in it, all told. */
    memberCount: number;
    /** The first page of who is in it. */
    members: Page<UserOption>;
}

const GROUP_FIELDS: readonly SearchField<GroupRow>[] = [
    { text: (group) => group.name },
    { text: (group) => group.description },
    { text: (group) => group.members.items.map((member) => member.name) },
    { text: (group) => group.members.items.map((member) => member.email) }
];

/** How long typing settles before the server is asked who is in what. */
const SEARCH_SETTLE_MS = 300;

/** How close to the bottom of a roster, in pixels, the next page is asked for. */
const NEAR_END_PX = 160;

export function GroupsAdmin({ groups }: { groups: GroupRow[] }) {
    const t = useTranslations("admin");
    const router = useRouter();
    const [pending, startTransition] = useTransition();
    const [query, setQuery] = useState("");
    const [creating, setCreating] = useState(false);
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<GroupRow | null>(null);

    // The group being managed is looked up rather than held: the dialog stays
    // open across a membership change, and holding the row would leave it
    // showing the membership from before the change it just made.
    const open = groups.find((group) => group.id === openId) ?? null;

    // By the group's name, what it is for, or who is in it: somebody looking for
    // the group a person is in types that person's name. Names and descriptions
    // are matched over the rows already on the page - a deployment's groups are a
    // short list - and members by the server, since only a page of each roster is
    // here.
    const [byMember, setByMember] = useState<{ query: string; ids: Set<string> }>({
        query: "",
        ids: new Set()
    });
    useEffect(() => {
        const term = query.trim();
        if (term.length < 2) return;
        let active = true;
        const timer = setTimeout(() => {
            void findGroupsByMemberAction(term).then((found) => {
                if (active) setByMember({ query: term, ids: new Set(found.ids) });
            });
        }, SEARCH_SETTLE_MS);
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [query]);
    const shown = useMemo(() => {
        const local = new Set(searchItems(groups, query, GROUP_FIELDS).map((group) => group.id));
        const members = byMember.query === query.trim() ? byMember.ids : new Set<string>();
        return groups.filter((group) => local.has(group.id) || members.has(group.id));
    }, [groups, query, byMember]);

    function mutate(run: () => Promise<unknown>): Promise<void> {
        return new Promise((done) =>
            startTransition(async () => {
                await run();
                router.refresh();
                done();
            })
        );
    }

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                    <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        className="ps-9"
                        placeholder={t("groups.search.placeholder")}
                        aria-label={t("groups.search.label")}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                    />
                </div>
                <Button onClick={() => setCreating(true)}>
                    <Plus className="size-4" />
                    {t("groups.newGroup")}
                </Button>
            </div>

            <div className="overflow-hidden rounded-lg border border-border">
                <table className={cn(settingType.body, "w-full")}>
                    <thead
                        className={cn(
                            settingType.small,
                            "bg-surface/60 text-start text-muted-foreground"
                        )}
                    >
                        <tr>
                            <th className="w-full max-w-0 px-3 py-2 font-medium">
                                {t("groups.table.group")}
                            </th>
                            <th className="hidden px-3 py-2 font-medium sm:table-cell">
                                {t("groups.table.members")}
                            </th>
                            <th className="hidden px-3 py-2 font-medium lg:table-cell">
                                {t("groups.table.people")}
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {shown.length === 0 ? (
                            <tr>
                                <td
                                    colSpan={3}
                                    className="px-3 py-8 text-center text-muted-foreground"
                                >
                                    {groups.length === 0
                                        ? t("groups.empty.none")
                                        : t("groups.empty.noMatch")}
                                </td>
                            </tr>
                        ) : (
                            shown.map((group) => (
                                <tr
                                    key={group.id}
                                    tabIndex={0}
                                    role="button"
                                    aria-label={t("groups.open", { name: group.name })}
                                    onClick={() => setOpenId(group.id)}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter" || event.key === " ") {
                                            event.preventDefault();
                                            setOpenId(group.id);
                                        }
                                    }}
                                    inert={leavingId === group.id || undefined}
                                    className={cn(
                                        "cursor-pointer border-t border-border hover:bg-card-hover",
                                        leavingId === group.id && removingRow
                                    )}
                                >
                                    <td className="w-full max-w-0 px-3 py-2">
                                        <div className="flex items-center gap-3">
                                            <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                                                <Users className="size-4" />
                                            </span>
                                            <div className="min-w-0">
                                                <p className="flex items-center gap-1.5 truncate font-medium">
                                                    {group.name}
                                                    {group.isSystem ? (
                                                        <Badge>{t("groups.system")}</Badge>
                                                    ) : null}
                                                </p>
                                                <p className={cn(settingType.hint, "truncate")}>
                                                    {group.description || t("groups.noDescription")}
                                                </p>
                                            </div>
                                        </div>
                                    </td>
                                    <td className="hidden px-3 py-2 sm:table-cell">
                                        {group.memberCount === 0 ? (
                                            <span className={settingType.hint}>
                                                {t("groups.nobodyYet")}
                                            </span>
                                        ) : (
                                            <AvatarStack
                                                people={group.members.items}
                                                total={group.memberCount}
                                            />
                                        )}
                                    </td>
                                    <td
                                        className={cn(
                                            settingType.hint,
                                            "hidden whitespace-nowrap px-3 py-2 lg:table-cell"
                                        )}
                                    >
                                        {t("groups.peopleCount", { count: group.memberCount })}
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {creating ? <NewGroupDialog onClose={() => setCreating(false)} /> : null}

            {open ? (
                <GroupDialog
                    group={open}
                    disabled={pending}
                    onMutate={mutate}
                    onDelete={() => {
                        setOpenId(null);
                        setDeleting(open);
                    }}
                    onClose={() => setOpenId(null)}
                />
            ) : null}

            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(next) => !next && setDeleting(null)}
                name={deleting?.name ?? ""}
                kind="group"
                requireTyping={false}
                title={t("groups.deleteDialog.title")}
                question={t.rich("groups.deleteDialog.question", {
                    name: deleting?.name ?? "",
                    strong: (chunks) => (
                        <span key="name" className="font-medium text-foreground">
                            {chunks}
                        </span>
                    )
                })}
                confirmLabel={t("groups.deleteDialog.confirm")}
                description={t("groups.deleteDialog.description")}
                pending={pending || leavingId !== null}
                onConfirm={() => {
                    const target = deleting;
                    if (!target) return;
                    // Access: the dialog and the row wait for the server.
                    setLeavingId(target.id);
                    void mutate(() => deleteGroupAction(target.id)).then(() => {
                        setLeavingId(null);
                        setDeleting(null);
                    });
                }}
            />
        </div>
    );
}

/** Somebody new to belong to something. Name and description only: what a group
 *  reaches is granted to it elsewhere, on the Policies page. */
function NewGroupDialog({ onClose }: { onClose: () => void }) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const router = useRouter();
    const [pending, startTransition] = useTransition();
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [error, setError] = useState("");

    function onCreate(event: FormEvent) {
        event.preventDefault();
        setError("");
        startTransition(async () => {
            const result = await createGroupAction(name.trim(), description.trim() || undefined);
            if (result.error) {
                setError(result.error);
                return;
            }
            router.refresh();
            onClose();
        });
    }

    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("groups.create.title")}</DialogTitle>
                    <DialogDescription>{t("groups.create.description")}</DialogDescription>
                </DialogHeader>

                <form onSubmit={onCreate} className="flex flex-col gap-3">
                    <Input
                        autoFocus
                        placeholder={t("groups.create.name")}
                        aria-label={t("groups.create.name")}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                    />
                    <Input
                        placeholder={t("groups.create.descriptionPlaceholder")}
                        aria-label={t("groups.create.descriptionLabel")}
                        value={description}
                        onChange={(event) => setDescription(event.target.value)}
                    />
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button type="submit" disabled={pending || !name.trim()}>
                            {t("groups.create.submit")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** A page of a roster, as the dialog asks for one. */
function loadMembers(cursor: string | null, params: { groupId: string }, limit?: number) {
    return listGroupMembersAction(params.groupId, cursor, limit);
}

/** One group, opened: who is in it, who can be added, and the way out of it. */
function GroupDialog({
    group,
    disabled,
    onMutate,
    onDelete,
    onClose
}: {
    group: GroupRow;
    disabled: boolean;
    onMutate: (run: () => Promise<unknown>) => Promise<void>;
    onDelete: () => void;
    onClose: () => void;
}) {
    const [leavingMember, setLeavingMember] = useState<string | null>(null);
    const t = useTranslations("admin");
    // The row's first page is this list's first page; a membership change redraws
    // the screen, which hands down a new one and reads again what is scrolled to.
    const roster = usePagedList({
        first: group.members,
        params: { groupId: group.id },
        initialParams: { groupId: group.id },
        load: loadMembers
    });
    const onScroll = (event: UIEvent<HTMLDivElement>) => {
        const box = event.currentTarget;
        if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX) roster.loadMore();
    };

    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto overscroll-contain">
                <DialogHeader>
                    {/* Padded on the right so a long name does not run under the
                        dialog's own close button. */}
                    <DialogTitle className="flex items-center gap-2 pe-6">
                        <span className="truncate" title={group.name}>
                            {group.name}
                        </span>
                        {group.isSystem ? <Badge>{t("groups.system")}</Badge> : null}
                    </DialogTitle>
                    <DialogDescription>
                        {group.description || t("groups.dialog.defaultDescription")}
                    </DialogDescription>
                </DialogHeader>

                <div
                    className="-mx-1 flex max-h-80 flex-col gap-1 overflow-y-auto overscroll-contain px-1"
                    onScroll={onScroll}
                >
                    {roster.items.length === 0 ? (
                        <p className={cn(settingType.body, "py-2 text-muted-foreground")}>
                            {t("groups.dialog.noMembers")}
                        </p>
                    ) : (
                        roster.items.map((member) => (
                            <PersonRow
                                key={member.id}
                                personId={member.id}
                                inert={leavingMember === member.id || undefined}
                                className={cn(
                                    "flex items-center gap-3 rounded-md px-1.5 py-1",
                                    leavingMember === member.id && removingRow
                                )}
                            >
                                <Avatar person={member} size={28} />
                                <div className="min-w-0 flex-1">
                                    <p
                                        className={cn(settingType.body, "truncate")}
                                        title={member.name}
                                    >
                                        <PersonName id={member.id} name={member.name} />
                                    </p>
                                    <p className={cn(settingType.hint, "truncate")}>
                                        {member.email}
                                    </p>
                                </div>
                                <Button
                                    size="icon"
                                    variant="ghost"
                                    disabled={disabled}
                                    title={t("groups.dialog.removeTitle")}
                                    aria-label={t("groups.dialog.removeLabel", {
                                        member: member.name,
                                        group: group.name
                                    })}
                                    onClick={() => {
                                        setLeavingMember(member.id);
                                        void onMutate(() => removeGroupMemberAction(group.id, member.id)).then(
                                            () => setLeavingMember(null)
                                        );
                                    }}
                                >
                                    <X className="size-4" />
                                </Button>
                            </PersonRow>
                        ))
                    )}
                    {roster.loading && roster.items.length > 0 ? (
                        <p className={cn(settingType.hint, "py-2 text-center")}>
                            {t("users.directory.loadingMore")}
                        </p>
                    ) : roster.error ? (
                        <p
                            className={cn(
                                settingType.hint,
                                "flex items-center justify-center gap-2 py-2"
                            )}
                        >
                            {t("users.directory.loadFailed")}
                            <Button size="sm" variant="ghost" onClick={roster.retry}>
                                {t("users.directory.retry")}
                            </Button>
                        </p>
                    ) : roster.hasMore ? (
                        <Button
                            size="sm"
                            variant="ghost"
                            className="self-center"
                            onClick={roster.loadMore}
                        >
                            {t("groups.dialog.showMore", {
                                count: group.memberCount - roster.items.length
                            })}
                        </Button>
                    ) : null}
                </div>

                <div className="mt-3 flex items-center gap-2">
                    <UserPlus
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                        <PeoplePicker
                            picked={[]}
                            label={t("groups.dialog.addLabel")}
                            search={(query) => findGroupCandidatesAction(group.id, query)}
                            onChange={(picked) => {
                                if (disabled) return;
                                for (const person of picked) {
                                    onMutate(() => addGroupMemberAction(group.id, person.id));
                                }
                            }}
                        />
                    </div>
                </div>

                <div className="mt-3 border-t border-border pt-3">
                    <AccessLimits type="group" id={group.id} />
                </div>

                <DialogFooter className={cn(!group.isSystem && "justify-between")}>
                    {!group.isSystem ? (
                        <Button variant="danger" disabled={disabled} onClick={onDelete}>
                            <Trash2 className="size-4" />
                            {t("groups.dialog.delete")}
                        </Button>
                    ) : null}
                    <Button variant="ghost" onClick={onClose}>
                        {t("groups.dialog.done")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
