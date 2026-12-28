"use client";

/**
 * Contacts: who money goes to and comes from, with the names statements call
 * them by (aliases) and what has moved with each. A contact is edited and two
 * are merged in a dialog; the search runs on the server.
 */

import { Contact, Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { contactInput } from "../model/schemas";
import type { ContactView } from "../model/views";
import { useCallback, useEffect, useState } from "react";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { Button, EmptyState, Input, Select, Textarea, cn, removingRow, useToast } from "@polaris/ui";
import { addAliasAction, listContactsAction, mergeContactsAction, removeAliasAction, saveContactAction } from "../actions/books";

export function ContactsScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const money = useMoney();
    // A search result opens the list already searched for it (`?q=`).
    const query = useSearchParams().get("q")?.slice(0, 120) ?? "";
    const [typed, setTyped] = useState(query);
    const [search, setSearch] = useState(query.trim());
    const [editing, setEditing] = useState<ContactView | "new" | null>(null);
    const [merging, setMerging] = useState<ContactView | null>(null);
    useEffect(() => {
        const timer = setTimeout(() => setSearch(typed.trim()), 250);
        return () => clearTimeout(timer);
    }, [typed]);
    const read = useCallback(async () => (await unwrap(() => listContactsAction({ search }), t("errors.readFailed"))).contacts, [search, t]);
    const contacts = useFinanceRead<ContactView[]>(`contacts:${search}`, read);

    return (
        <section className="flex flex-col gap-3">
            <div className="flex min-w-0 items-center gap-2">
                <Input className="min-w-0 flex-1 sm:max-w-xs" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={t("contacts.search")} aria-label={t("contacts.search")} />
                {manager ? (
                    <Button className="ms-auto" onClick={() => setEditing("new")}>
                        <Plus className="size-4 shrink-0" aria-hidden />
                        {t("contacts.new")}
                    </Button>
                ) : null}
            </div>
            {contacts.data === null ? (
                contacts.error ? <ReadFailed message={contacts.error} retry={contacts.refresh} /> : <RowsSkeleton />
            ) : contacts.data.length === 0 ? (
                <EmptyState icon={<Contact className="size-6" />} title={search ? t("contacts.noMatch") : t("contacts.emptyTitle")} description={t("contacts.emptyBody")} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {contacts.data.map((contact) => (
                        <li key={contact.id} className="flex min-w-0 items-center gap-3 px-3 py-2.5">
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate font-medium" title={contact.name}>{contact.name}</span>
                                <span className="truncate text-xs text-muted-foreground" title={contact.aliases.join(", ")}>
                                    {[contact.taxId, contact.aliases.length ? t("contacts.aliasCount", { count: contact.aliases.length }) : ""].filter(Boolean).join(" - ")}
                                </span>
                            </div>
                            <span className="hidden min-w-0 truncate text-xs tabular-nums text-muted-foreground md:inline">
                                {contact.totals.map((total) => `${money(total.inCents, total.currency)} / ${money(-total.outCents, total.currency)}`).join(" - ")}
                            </span>
                            {manager ? (
                                <div className="flex shrink-0 gap-1">
                                    <Button variant="ghost" size="sm" onClick={() => setEditing(contact)}>{t("actions.edit")}</Button>
                                    <Button variant="ghost" size="sm" onClick={() => setMerging(contact)} disabled={contacts.data!.length < 2}>{t("contacts.merge")}</Button>
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            {editing ? <ContactDialog contact={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={contacts.refresh} /> : null}
            {merging && contacts.data ? <MergeDialog contact={merging} others={contacts.data.filter((one) => one.id !== merging.id)} onClose={() => setMerging(null)} onSaved={contacts.refresh} /> : null}
        </section>
    );
}

function ContactDialog(props: { contact: ContactView | null; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const start = props.contact;
    const [name, setName] = useState(start?.name ?? "");
    const [taxId, setTaxId] = useState(start?.taxId ?? "");
    const [email, setEmail] = useState(start?.email ?? "");
    const [phone, setPhone] = useState(start?.phone ?? "");
    const [notes, setNotes] = useState(start?.notes ?? "");
    const [alias, setAlias] = useState("");
    const [aliases, setAliases] = useState<readonly string[]>(start?.aliases ?? []);
    const [leaving, setLeaving] = useState<string | null>(null);
    const toast = useToast();
    const parsed = contactInput.safeParse({ id: start?.id, name, taxId, email, phone, notes });
    const emailBad = email.trim() !== "" && !parsed.success && parsed.error.issues.some((issue) => issue.path[0] === "email");
    const unchanged = start !== null && parsed.success && parsed.data.name === start.name && parsed.data.taxId === start.taxId && parsed.data.email === start.email && parsed.data.phone === start.phone && parsed.data.notes === start.notes;
    const addAlias = async () => {
        if (!start || alias.trim().length < 2) return;
        const value = alias.trim();
        setAliases((before) => [...before, value]);
        setAlias("");
        try {
            await unwrap(() => addAliasAction({ contactId: start.id, alias: value }), t("errors.saveFailed"));
            props.onSaved();
        } catch {
            setAliases((before) => before.filter((one) => one !== value));
        }
    };
    const dropAlias = async (value: string) => {
        if (!start) return;
        setLeaving(value);
        try {
            await unwrap(() => removeAliasAction({ contactId: start.id, alias: value }), t("errors.saveFailed"));
            setAliases((before) => before.filter((one) => one !== value));
            props.onSaved();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setLeaving(null);
        }
    };
    return (
        <FormDialog
            title={start ? t("contacts.edit") : t("contacts.new")}
            ready={parsed.success && !unchanged}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => saveContactAction(parsed.data), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <Field label={t("contacts.name")} required>
                <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoFocus />
            </Field>
            <Field label={t("contacts.taxId")}>
                <Input value={taxId} onChange={(event) => setTaxId(event.target.value)} maxLength={20} autoCapitalize="characters" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("contacts.email")} error={emailBad ? t("contacts.emailInvalid") : null}>
                    <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={200} />
                </Field>
                <Field label={t("contacts.phone")}>
                    <Input type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={40} />
                </Field>
            </div>
            <Field label={t("contacts.notes")}>
                <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={2000} rows={3} />
            </Field>
            {start ? (
                <div className="flex flex-col gap-2 text-sm">
                    <span className="font-medium">{t("contacts.aliases")}</span>
                    <p className="text-xs text-muted-foreground">{t("contacts.aliasesHint")}</p>
                    <ul className="flex flex-wrap gap-1.5">
                        {aliases.map((value) => (
                            <li key={value} inert={leaving === value || undefined} className={cn("flex min-w-0 max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-xs", leaving === value && removingRow)}>
                                <span className="min-w-0 truncate" title={value}>{value}</span>
                                <button type="button" className="shrink-0 text-muted-foreground hover:text-foreground" onClick={() => void dropAlias(value)} aria-label={t("contacts.removeAlias", { name: value })}>
                                    x
                                </button>
                            </li>
                        ))}
                    </ul>
                    <div className="flex gap-2">
                        <Input value={alias} onChange={(event) => setAlias(event.target.value)} maxLength={120} placeholder={t("contacts.aliasPlaceholder")} />
                        <Button type="button" variant="outline" onClick={() => void addAlias()} aria-disabled={alias.trim().length < 2}>{t("contacts.addAlias")}</Button>
                    </div>
                </div>
            ) : null}
        </FormDialog>
    );
}

function MergeDialog(props: { contact: ContactView; others: readonly ContactView[]; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const [mergeId, setMergeId] = useState("");
    return (
        <FormDialog
            title={t("contacts.mergeTitle", { name: props.contact.name })}
            submitLabel={t("contacts.merge")}
            ready={mergeId !== ""}
            onClose={props.onClose}
            submit={async () => {
                await unwrap(() => mergeContactsAction({ keepId: props.contact.id, mergeId }), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <p className="text-sm text-muted-foreground">{t("contacts.mergeBody", { name: props.contact.name })}</p>
            <Field label={t("contacts.mergeWith")} required>
                <Select value={mergeId} onValueChange={setMergeId} options={props.others.map((one) => ({ value: one.id, label: one.name }))} placeholder={t("contacts.mergePick")} />
            </Field>
        </FormDialog>
    );
}
