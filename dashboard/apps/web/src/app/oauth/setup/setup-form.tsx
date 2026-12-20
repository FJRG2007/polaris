"use client";

/**
 * Creating the administrator, and whatever this instance asks of them next.
 *
 * When a second factor is required, arming it happens here rather than on the
 * enrollment screen. The screen asks for the password before it will start, which
 * is right for a session that has been open since yesterday and absurd four
 * seconds after somebody chose that password to register with - so this hands the
 * value already in the form over and the step opens on the QR code. Nothing is
 * stored to carry it: the page never navigates, so it is the same state it was
 * always in.
 */

import { useZodForm } from "@/lib/use-zod-form";
import { completeSetupAction } from "./actions";
import { enterDashboard, signInNewAccount } from "@/app/oauth/new-account-sign-in";
import { useState, type FormEvent } from "react";
import { EnrollView } from "@/app/oauth/enroll/enroll-view";
import { usePasswordSafety } from "@/lib/use-password-safety";
import { normalizePersonName, setupSchema } from "@polaris/core";
import { pendingEnrollmentAction, type PendingEnrollment } from "@/app/oauth/enroll/actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { validationMessage } from "@/components/i18n/validation-message";
import { Button, Card, CardBody, CardHeader, CardTitle, Input, PolarisMark } from "@polaris/ui";
import { CodeView } from "@/components/json-view";

type Field = "name" | "username" | "email" | "password";

export function SetupForm({
    tokenConfigured,
    initialToken
}: {
    tokenConfigured: boolean;
    initialToken: string;
}) {
    const t = useTranslations("auth");
    const tv = useTranslations("validation");
    const form = useZodForm(setupSchema);
    const [values, setValues] = useState({
        name: "",
        username: "",
        email: "",
        password: "",
        token: initialToken
    });
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    /** The second factor this instance still wants, once the account exists. */
    const [enrollment, setEnrollment] = useState<PendingEnrollment | null>(null);
    /** The account was created but signing it in was refused: the next submit only signs in. */
    const [signInOwed, setSignInOwed] = useState(false);
    // Refused before the submit rather than after it. The hook runs
    // passwordMatchesIdentity over the fields beside it and asks the breach corpus;
    // setupSchema and the action refuse both again on the server, which is the copy
    // that decides.
    const identity = [values.name, values.username, values.email];
    const passwordError =
        validationMessage(tv, usePasswordSafety(values.password, identity) ?? undefined) ?? null;

    function update(field: Field, value: string) {
        const next = { ...values, [field]: value };
        setValues(next);
        form.revalidate(next);
    }

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending) return;
        const parsed = form.submit(values);
        if (!parsed || passwordError) {
            if (passwordError) setError(passwordError);
            // To the first field that needs attention, in the order they are drawn.
            const failed = new Set<unknown>();
            const checked = setupSchema.safeParse(values);
            if (!checked.success) for (const issue of checked.error.issues) failed.add(issue.path[0]);
            const order: Field[] = ["name", "username", "email", "password"];
            const first = order.find((field) => failed.has(field)) ?? "password";
            event.currentTarget.querySelector<HTMLInputElement>(`#setup-${first}`)?.focus();
            return;
        }
        setPending(true);
        setError(null);
        const result: { error?: string } = signInOwed ? {} : await completeSetupAction(parsed);
        if (result.error) {
            setPending(false);
            setError(result.error);
            return;
        }
        // Sign the new administrator straight in - no second login step. The
        // account exists now, so a refusal is said here and the next submit
        // only signs in (BUG-0317).
        const refused = await signInNewAccount(parsed.email, parsed.password, t);
        if (refused) {
            setPending(false);
            setError(`${t("setup.signInRefused")} ${refused}`);
            setSignInOwed(true);
            return;
        }
        // Asked now rather than letting the session guard bounce them into the
        // enrollment screen, which is a navigation this password does not survive.
        const owed = await pendingEnrollmentAction().catch(() => null);
        if (owed) {
            setPending(false);
            setEnrollment(owed);
            return;
        }
        enterDashboard();
    }

    if (enrollment) {
        return (
            <EnrollView
                account={enrollment.account}
                name={enrollment.name}
                options={enrollment.options}
                password={values.password}
                onDone={enterDashboard}
            />
        );
    }

    // The setup token arrives through the link the CLI prints - never typed. If it
    // is missing, guide the operator to generate one rather than showing a field.
    if (!initialToken) {
        return (
            <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
                <Card className="w-full max-w-sm">
                    <CardHeader className="items-center">
                        <PolarisMark className="mb-1" />
                        <CardTitle>{t("setup.title")}</CardTitle>
                    </CardHeader>
                    <CardBody>
                        <p className="text-sm text-muted-foreground">{t("setup.linkHint")}</p>
                        <CodeView
                            // i18n-ignore - a command, typed as it is
                            value="polaris setup"
                            language="bash"
                            label={t("setup.title")}
                            className="mt-2"
                        />
                        {tokenConfigured ? null : (
                            <p className="mt-3 text-xs text-warning">{t("setup.noToken")}</p>
                        )}
                    </CardBody>
                </Card>
            </main>
        );
    }

    const fields: Array<{
        name: Field;
        label: string;
        type?: string;
        autoComplete?: string;
        placeholder?: string;
    }> = [
        {
            name: "name",
            label: t("setup.fields.name"),
            autoComplete: "name",
            placeholder: t("setup.fields.namePlaceholder")
        },
        {
            name: "username",
            label: t("setup.fields.username"),
            autoComplete: "username",
            placeholder: t("setup.fields.usernamePlaceholder")
        },
        {
            name: "email",
            label: t("setup.fields.email"),
            type: "email",
            autoComplete: "email",
            placeholder: t("setup.fields.emailPlaceholder")
        },
        {
            name: "password",
            label: t("setup.fields.password"),
            type: "password",
            autoComplete: "new-password",
            placeholder: t("setup.fields.passwordPlaceholder")
        }
    ];

    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            <Card className="w-full max-w-sm">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle>{t("setup.title")}</CardTitle>
                </CardHeader>
                <CardBody>
                    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
                        {fields.map((field) => {
                            // The password carries two refusals the schema cannot
                            // make on its own; the name is written the same way
                            // whatever keyboard it arrives from.
                            const fieldError =
                                validationMessage(tv, form.error(field.name)) ??
                                (field.name === "password" ? passwordError : null);
                            const isName = field.name === "name";
                            return (
                                <div key={field.name} className="flex flex-col gap-1">
                                    <label className="text-sm" htmlFor={`setup-${field.name}`}>
                                        {field.label}
                                    </label>
                                    <Input
                                        id={`setup-${field.name}`}
                                        name={field.name}
                                        aria-describedby={
                                            fieldError ? `setup-${field.name}-error` : undefined
                                        }
                                        type={field.type ?? "text"}
                                        {...(field.type === "password"
                                            ? { generate: "account" as const }
                                            : {})}
                                        autoComplete={field.autoComplete}
                                        placeholder={field.placeholder}
                                        {...(isName
                                            ? {
                                                  autoCapitalize: "words",
                                                  autoCorrect: "off",
                                                  spellCheck: false
                                              }
                                            : {})}
                                        value={values[field.name]}
                                        onChange={(event) => update(field.name, event.target.value)}
                                        // On blur rather than on every keystroke:
                                        // normalizing as somebody types moves the
                                        // caret and breaks composing a name on an
                                        // IME. The server normalizes it again.
                                        onBlur={() => {
                                            if (isName)
                                                update(
                                                    field.name,
                                                    normalizePersonName(values.name)
                                                );
                                            form.markTouched(field.name);
                                        }}
                                        aria-invalid={Boolean(fieldError)}
                                    />
                                    {fieldError ? (
                                        <p
                                            id={`setup-${field.name}-error`}
                                            role="alert"
                                            className="text-xs text-danger"
                                        >
                                            {fieldError}
                                        </p>
                                    ) : null}
                                </div>
                            );
                        })}
                        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
                        <Button type="submit" disabled={pending}>
                            {pending
                                ? t("setup.creating")
                                : signInOwed
                                  ? t("setup.signIn")
                                  : t("setup.create")}
                        </Button>
                    </form>
                </CardBody>
            </Card>
        </main>
    );
}
