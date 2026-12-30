"use client";

/** A page's look, who may read it, and the snippets to show it elsewhere. */

import { unwrap, useStatusT } from "./i18n";
import { Field, FormDialog } from "./forms";
import type { PageDetail } from "../lib/manage";
import { hostUi } from "@polaris/app-host/client";
import { useState, type ChangeEvent } from "react";
import { saveAccessAction, saveBrandingAction } from "../actions/manage";
import { Button, CopyButton, Input, Select, Textarea, useToast } from "@polaris/ui";
import {
    ACCESS_MODES,
    LOGO_MAX,
    PAGE_LOCALES,
    THEMES,
    accessInput,
    brandingInput,
    normalizeAllowList
} from "../model/access";

export function LookSection({ page, onChanged }: { page: PageDetail; onChanged: () => void }) {
    const t = useStatusT();
    const appUrl = hostUi.appUrl.useAppUrl();
    const [open, setOpen] = useState<"look" | "access" | null>(null);
    const address = `${appUrl}/status/${page.slug}`;
    const api = `${appUrl}/api/status-pages`;
    const snippets = [
        ["JSON", `${api}/json/${page.slug}`],
        [t("embed.badge"), `[![status](${api}/badge/${page.slug})](${address})`],
        [t("embed.widget"), `<script src="${api}/widget/${page.slug}" async></script>`]
    ] as const;
    return (
        <section className="mt-10 space-y-3">
            <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setOpen("look")}>
                    {t("look.title")}
                </Button>
                <Button variant="outline" onClick={() => setOpen("access")}>
                    {t("access.title")}
                </Button>
            </div>
            <h3 className="text-sm font-semibold">{t("embed.title")}</h3>
            {(page.access ?? "public") !== "public" ? (
                <p className="text-xs text-muted-foreground">{t("embed.private")}</p>
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {snippets.map(([label, value]) => (
                        <li key={label} className="flex items-center gap-2 px-4 py-2">
                            <span className="min-w-0 flex-1">
                                <span className="block text-xs font-medium">{label}</span>
                                <code
                                    className="block truncate text-xs text-muted-foreground"
                                    title={value}
                                >
                                    {value}
                                </code>
                            </span>
                            <CopyButton value={value} />
                        </li>
                    ))}
                </ul>
            )}
            {open === "look" ? (
                <LookDialog page={page} onClose={() => setOpen(null)} onSaved={onChanged} />
            ) : null}
            {open === "access" ? (
                <AccessDialog page={page} onClose={() => setOpen(null)} onSaved={onChanged} />
            ) : null}
        </section>
    );
}

function ImageField({
    label,
    value,
    onChange
}: {
    label: string;
    value: string;
    onChange: (value: string) => void;
}) {
    const t = useStatusT();
    const toast = useToast();
    const read = (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            const data = String(reader.result);
            if (data.length > LOGO_MAX) toast.show({ title: t("look.tooBig") });
            else onChange(data);
        };
        reader.readAsDataURL(file);
    };
    return (
        <Field label={label}>
            {(id) => (
                <div className="flex flex-wrap items-center gap-2">
                    {value ? <img src={value} alt="" className="h-8 max-w-32 object-contain" /> : null}
                    <Input
                        id={id}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/x-icon"
                        onChange={read}
                        className="min-w-0 flex-1"
                    />
                    {value ? (
                        <Button type="button" variant="ghost" size="sm" onClick={() => onChange("")}>
                            {t("look.clear")}
                        </Button>
                    ) : null}
                </div>
            )}
        </Field>
    );
}

function LookDialog({
    page,
    onClose,
    onSaved
}: {
    page: PageDetail;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const stored = {
        id: page.id,
        logo: page.logo ?? "",
        favicon: page.favicon ?? "",
        accentColor: page.accentColor ?? "",
        theme: page.theme ?? "",
        locale: page.locale ?? "",
        timezone: page.timezone ?? "",
        customCss: page.customCss ?? "",
        headerText: page.headerText ?? "",
        footerText: page.footerText ?? ""
    };
    const [values, setValues] = useState(stored);
    const set = (patch: Partial<typeof values>) =>
        setValues((current) => ({ ...current, ...patch }));
    return (
        <FormDialog
            open
            onOpenChange={(next) => !next && onClose()}
            title={t("look.title")}
            schema={brandingInput}
            values={values}
            saved={stored}
            submitLabel={t("actions.save")}
            onSubmit={async () => {
                await unwrap(() => saveBrandingAction(values), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <ImageField
                        label={t("look.logo")}
                        value={values.logo}
                        onChange={(logo) => set({ logo })}
                    />
                    <ImageField
                        label={t("look.favicon")}
                        value={values.favicon}
                        onChange={(favicon) => set({ favicon })}
                    />
                    <Field label={t("look.accent")} error={errors.accentColor} hint="#7c3aed">
                        {(id) => (
                            <Input
                                id={id}
                                value={values.accentColor}
                                maxLength={7}
                                onChange={(event) => set({ accentColor: event.target.value })}
                            />
                        )}
                    </Field>
                    <Field label={t("look.theme")}>
                        {(id) => (
                            <Select
                                id={id}
                                value={values.theme || "auto"}
                                onValueChange={(value) =>
                                    set({ theme: value === "auto" ? "" : value })
                                }
                                options={THEMES.map((value) => ({
                                    value: value || "auto",
                                    label: t(`look.themes.${value || "auto"}`)
                                }))}
                            />
                        )}
                    </Field>
                    <Field label={t("look.language")}>
                        {(id) => (
                            <Select
                                id={id}
                                value={values.locale || "auto"}
                                onValueChange={(value) =>
                                    set({ locale: value === "auto" ? "" : value })
                                }
                                options={PAGE_LOCALES.map((value) => ({
                                    value: value || "auto",
                                    label: value || t("look.themes.auto")
                                }))}
                            />
                        )}
                    </Field>
                    <Field label={t("look.timezone")} error={errors.timezone} hint="Europe/Madrid">
                        {(id) => (
                            <Input
                                id={id}
                                value={values.timezone}
                                maxLength={64}
                                onChange={(event) => set({ timezone: event.target.value })}
                            />
                        )}
                    </Field>
                    {(["headerText", "footerText", "customCss"] as const).map((key) => (
                        <Field key={key} label={t(`look.${key}`)} error={errors[key]}>
                            {(id) => (
                                <Textarea
                                    id={id}
                                    rows={3}
                                    value={values[key]}
                                    maxLength={key === "customCss" ? 20_000 : 2000}
                                    onChange={(event) => set({ [key]: event.target.value })}
                                />
                            )}
                        </Field>
                    ))}
                </>
            )}
        </FormDialog>
    );
}

// A page key handed to its readers, not an account password: there is no
// identity to compare it with. enigma:allow-no-breach-check enigma:allow-identity-password
function AccessDialog({
    page,
    onClose,
    onSaved
}: {
    page: PageDetail;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const [access, setAccess] = useState(page.access ?? "public");
    const [password, setPassword] = useState("");
    const [list, setList] = useState((page.allowList ?? []).join("\n"));
    const values = { id: page.id, access, password, allowList: normalizeAllowList(list) };
    return (
        <FormDialog
            open
            onOpenChange={(next) => !next && onClose()}
            title={t("access.title")}
            schema={accessInput}
            values={values}
            blocked={access === "password" && !password && !page.hasPassword}
            submitLabel={t("actions.save")}
            onSubmit={async () => {
                await unwrap(() => saveAccessAction(values), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Field label={t("access.who")}>
                        {(id) => (
                            <Select
                                id={id}
                                value={access}
                                onValueChange={setAccess}
                                options={ACCESS_MODES.map((value) => ({
                                    value,
                                    label: t(`access.modes.${value}`)
                                }))}
                            />
                        )}
                    </Field>
                    {access === "password" ? (
                        <Field
                            label={t("access.password")}
                            required={!page.hasPassword}
                            error={errors.password}
                            hint={page.hasPassword ? t("access.keep") : t("access.atLeast")}
                        >
                            {(id) => (
                                <Input
                                    id={id}
                                    type="password"
                                    autoComplete="new-password"
                                    value={password}
                                    maxLength={200}
                                    onChange={(event) => setPassword(event.target.value)}
                                />
                            )}
                        </Field>
                    ) : null}
                    {access === "allowlist" ? (
                        <Field
                            label={t("access.list")}
                            required
                            error={errors.allowList}
                            hint={t("access.listHint")}
                        >
                            {(id) => (
                                <Textarea
                                    id={id}
                                    rows={4}
                                    value={list}
                                    onChange={(event) => setList(event.target.value)}
                                />
                            )}
                        </Field>
                    ) : null}
                    {access !== "public" ? (
                        <p className="text-xs text-muted-foreground">{t("access.subscribers")}</p>
                    ) : null}
                </>
            )}
        </FormDialog>
    );
}
