"use client";

/**
 * Adding a provider Polaris does not know: its address first, then what it
 * turned out to be.
 *
 * The address is looked at from the server (`discoverCustomProviderAction`):
 * which API it speaks, how it wants its key, whether it signs in with OAuth,
 * and the models it lists. The form that follows is filled in from that and
 * stays editable; when nothing answered, or the look is skipped, it is filled
 * in by hand. Every field is checked on each keystroke against the schema the
 * server parses (`custom-provider-schema.ts`).
 *
 * Drawn by the deployment's own-providers card and by Add connection's Custom
 * choice. The parent keeps the form and saves it, so a refused save can reopen
 * the dialog with what was typed.
 */

import { useState } from "react";
import { Search } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Discovery } from "@/lib/integrations/provider-discovery";
import {
    providerFormErrors as formErrors,
    prefillFromDiscovery,
    providerDiscoverySchema,
    slugifyProviderName,
    type CustomProviderForm
} from "@/lib/integrations/custom-provider-schema";
import { discoverCustomProviderAction } from "@/app/(app)/admin/apps/[appId]/settings/_polar/providers/actions";
import {
    Button,
    Checkbox,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    settingType
} from "@polaris/ui";

type Field = keyof CustomProviderForm;

const ALL_TOUCHED: Record<Field, boolean> = {
    name: true,
    slug: true,
    baseUrl: true,
    wire: true,
    keyless: true,
    envVar: true,
    defaultModel: true,
    probe: true,
    docsUrl: true
};

export function CustomProviderDialog({
    form,
    onChange,
    refusal,
    taken,
    keyNext = false,
    startOnForm,
    onClose,
    onSave
}: {
    form: CustomProviderForm;
    onChange: (form: CustomProviderForm) => void;
    /** Why the last save was refused, worded. */
    refusal: string | null;
    /** Slugs already listed, refused while typed. */
    taken: ReadonlySet<string>;
    /** A key dialog follows the save. */
    keyNext?: boolean;
    /** Open on the form rather than the address: a refused save reopening. */
    startOnForm: boolean;
    onClose: () => void;
    onSave: (form: CustomProviderForm) => void;
}) {
    const t = useTranslations("components");
    const [step, setStep] = useState<"find" | "form">(startOnForm ? "form" : "find");
    const [address, setAddress] = useState(form.baseUrl);
    const [key, setKey] = useState("");
    const [looking, setLooking] = useState(false);
    const [found, setFound] = useState<Discovery | null>(null);
    const [lookError, setLookError] = useState<string | null>(null);
    const [addressTouched, setAddressTouched] = useState(false);
    const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});

    const addressOk = providerDiscoverySchema.safeParse({ baseUrl: address }).success;

    const look = async () => {
        setAddressTouched(true);
        if (!addressOk || looking) return;
        setLooking(true);
        setLookError(null);
        const result = await runAction(
            () => discoverCustomProviderAction({ baseUrl: address, key: key || undefined }),
            setLookError
        );
        setLooking(false);
        // The key was only for the look: it is not kept past it.
        setKey("");
        if (!result) return;
        if (!result.ok) {
            setLookError(t(`customProvider.find.errors.${result.reason}`));
            return;
        }
        setFound(result.discovery);
        onChange(prefillFromDiscovery(result.discovery, result.baseUrl, form));
        setTouched({});
        setStep("form");
    };

    const errors = formErrors(form);
    const slug = form.slug.trim() || slugifyProviderName(form.name);
    if (!errors.name && !errors.slug && taken.has(slug))
        errors[form.slug.trim() ? "slug" : "name"] = "taken";
    const ready = Object.keys(errors).length === 0;
    const set = (name: Field) => (value: string) => {
        onChange({ ...form, [name]: value });
        setTouched((now) => ({ ...now, [name]: true }));
    };
    // An empty field is unfinished, not wrong: it is marked required and the
    // button waits, but no refusal is drawn under it.
    const shown = (name: Field): string | null => {
        const code = errors[name];
        return touched[name] && form[name].trim() !== "" && code
            ? t(`customProvider.errors.${code}`)
            : null;
    };

    const field = (
        name: Field,
        required: boolean,
        placeholder: string,
        extra?: { list?: string }
    ) => {
        const message = shown(name);
        return (
            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                <span>
                    {t(`customProvider.fields.${name}`)}
                    {required ? (
                        <span aria-hidden="true"> *</span>
                    ) : (
                        <span className="text-muted-foreground">
                            {" "}
                            {t("customProvider.optional")}
                        </span>
                    )}
                </span>
                <Input
                    value={form[name]}
                    placeholder={placeholder}
                    autoComplete="off"
                    spellCheck={false}
                    required={required}
                    aria-invalid={message !== null}
                    list={extra?.list}
                    onChange={(event) => set(name)(event.target.value)}
                />
                {message ? <span className={settingType.error}>{message}</span> : null}
            </label>
        );
    };

    const models = found?.state === "found" ? found.models : [];

    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("customProvider.title")}</DialogTitle>
                    <DialogDescription>
                        {step === "find"
                            ? t("customProvider.find.intro")
                            : t("customProvider.intro")}
                    </DialogDescription>
                </DialogHeader>
                {step === "find" ? (
                    <form
                        className="flex flex-col gap-3"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void look();
                        }}
                    >
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            <span>
                                {t("customProvider.find.address")}
                                <span aria-hidden="true"> *</span>
                            </span>
                            <Input
                                autoFocus
                                value={address}
                                placeholder="api.example.com"
                                autoComplete="off"
                                spellCheck={false}
                                inputMode="url"
                                required
                                maxLength={500}
                                aria-invalid={addressTouched && address.trim() !== "" && !addressOk}
                                onChange={(event) => {
                                    setAddress(event.target.value);
                                    setAddressTouched(true);
                                }}
                            />
                            {addressTouched && address.trim() !== "" && !addressOk ? (
                                <span className={settingType.error}>
                                    {t("customProvider.errors.address")}
                                </span>
                            ) : null}
                        </label>
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            <span>
                                {t("customProvider.find.key")}
                                <span className="text-muted-foreground">
                                    {" "}
                                    {t("customProvider.optional")}
                                </span>
                            </span>
                            <Input
                                type="password"
                                value={key}
                                autoComplete="off"
                                spellCheck={false}
                                maxLength={4096}
                                onChange={(event) => setKey(event.target.value)}
                            />
                            <span className={settingType.hint}>
                                {keyNext
                                    ? t("customProvider.find.keyHint")
                                    : t("customProvider.find.keyHintOnly")}
                            </span>
                        </label>
                        {lookError ? <p className={settingType.error}>{lookError}</p> : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button
                                type="button"
                                variant="ghost"
                                onClick={() => {
                                    if (addressOk && !form.baseUrl)
                                        onChange({ ...form, baseUrl: address });
                                    setStep("form");
                                }}
                            >
                                {t("customProvider.find.byHand")}
                            </Button>
                            <Button
                                type="submit"
                                aria-disabled={!addressOk || looking}
                                aria-busy={looking}
                            >
                                <Search className="size-4 shrink-0" />
                                {looking
                                    ? t("customProvider.find.looking")
                                    : t("customProvider.find.look")}
                            </Button>
                        </div>
                    </form>
                ) : (
                    <form
                        className="flex flex-col gap-3"
                        onSubmit={(event) => {
                            event.preventDefault();
                            setTouched(ALL_TOUCHED);
                            if (ready) onSave(form);
                        }}
                    >
                        {found ? <Findings found={found} /> : null}
                        {field("name", true, "Acme AI")}
                        {field("slug", false, slugifyProviderName(form.name) || "acme-ai")}
                        {field("baseUrl", true, "https://api.example.com/v1")}
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            <span>{t("customProvider.fields.wire")}</span>
                            <Select
                                value={form.wire}
                                onValueChange={set("wire")}
                                options={[
                                    { value: "openai", label: t("customProvider.wire.openai") },
                                    {
                                        value: "anthropic",
                                        label: t("customProvider.wire.anthropic")
                                    }
                                ]}
                                aria-label={t("customProvider.fields.wire")}
                            />
                            <span className={settingType.hint}>{t("customProvider.wireHint")}</span>
                        </label>
                        <label className={cn(settingType.body, "flex min-w-0 items-start gap-2")}>
                            <Checkbox
                                className="mt-0.5 shrink-0"
                                checked={form.keyless === "yes"}
                                onChange={(event) => set("keyless")(event.target.checked ? "yes" : "")}
                            />
                            <span className="flex min-w-0 flex-col">
                                <span>{t("customProvider.fields.keyless")}</span>
                                <span className={settingType.hint}>{t("customProvider.keylessHint")}</span>
                            </span>
                        </label>
                        {field("envVar", true, "ACME_API_KEY")}
                        {field(
                            "defaultModel",
                            true,
                            "acme-large",
                            models.length ? { list: "custom-provider-models" } : undefined
                        )}
                        {models.length ? (
                            <datalist id="custom-provider-models">
                                {models.map((model) => (
                                    <option key={model} value={model} />
                                ))}
                            </datalist>
                        ) : null}
                        {field("probe", false, "https://api.example.com/v1/models")}
                        {field("docsUrl", false, "https://docs.example.com")}
                        {refusal ? <p className={settingType.error}>{refusal}</p> : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            {startOnForm ? null : (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    onClick={() => setStep("find")}
                                >
                                    {t("customProvider.back")}
                                </Button>
                            )}
                            <Button type="button" variant="ghost" onClick={onClose}>
                                {t("customProvider.cancel")}
                            </Button>
                            <Button type="submit" aria-disabled={!ready}>
                                {t("customProvider.save")}
                            </Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

/** What the look found, in a few lines above the form. */
function Findings({ found }: { found: Discovery }) {
    const t = useTranslations("components");
    const lines: string[] = [];
    if (found.state === "found") {
        lines.push(t(`customProvider.found.format.${found.format}`));
        lines.push(t(`customProvider.found.auth.${found.auth}`));
        lines.push(t("customProvider.found.models", { count: found.modelCount }));
        if (found.keyAccepted) lines.push(t("customProvider.found.keyAccepted"));
        if (found.keyRefused) lines.push(t("customProvider.found.keyRefused"));
    } else if (found.state === "unknown") {
        lines.push(t("customProvider.found.unknown"));
        if (found.auth !== "unknown") lines.push(t(`customProvider.found.auth.${found.auth}`));
    } else if (found.state === "refused") {
        lines.push(t("customProvider.found.refused"));
    } else {
        lines.push(t("customProvider.found.unreachable"));
    }
    const oauth = found.state === "found" || found.state === "unknown" ? found.oauth : null;
    return (
        <div className="bg-muted/40 flex min-w-0 flex-col gap-1 rounded-md border px-3 py-2">
            <p className={cn(settingType.body, "font-medium")}>
                {found.state === "found"
                    ? t("customProvider.found.title")
                    : t("customProvider.found.manualTitle")}
            </p>
            {lines.map((line) => (
                <p key={line} className={cn(settingType.hint, "break-words")}>
                    {line}
                </p>
            ))}
            {oauth ? (
                <p
                    className={cn(settingType.hint, "break-all")}
                    title={oauth.authorizationEndpoint}
                >
                    {t("customProvider.found.oauth", { issuer: oauth.issuer })}
                </p>
            ) : null}
        </div>
    );
}
