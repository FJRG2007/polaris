"use client";

/**
 * Joining on an invite, and whatever this instance asks of the new account next.
 *
 * When a second factor is required, arming it happens here rather than on the
 * enrollment screen: that screen asks for the password before it will start,
 * which is right for a session that has been open since yesterday and absurd four
 * seconds after somebody chose that password to join with. The value already in
 * the form is handed over instead, and nothing is stored to carry it - the page
 * never navigates.
 */

import { captchaProof } from "@/lib/captcha/client";
import { acceptInviteAction } from "./actions";
import { enterDashboard, signInNewAccount } from "@/app/oauth/new-account-sign-in";
import { useZodForm } from "@/lib/use-zod-form";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { EnrollView } from "@/app/oauth/enroll/enroll-view";
import { PasswordState } from "@/components/password-state";
import { usePasswordSafety } from "@/lib/use-password-safety";
import { acceptInviteSchema, normalizePersonName } from "@polaris/core";
import { pendingEnrollmentAction, type PendingEnrollment } from "@/app/oauth/enroll/actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { validationMessage } from "@/components/i18n/validation-message";
import { Button, Card, CardBody, CardHeader, CardTitle, Input, PolarisMark } from "@polaris/ui";

/** The address and the organization, as they stand out in the sentence. */
function emphasis(chunks: ReactNode[]) {
    return (
        <span key={String(chunks[0])} className="font-medium text-foreground">
            {chunks}
        </span>
    );
}

export function AcceptInviteForm({
    token,
    code,
    email,
    needsPassword,
    orgName = null
}: {
    /** The invite arrived either as a link or as a code. */
    token?: string;
    code?: string;
    email: string;
    /** It also asks for a one-time password, handed over separately. */
    needsPassword: boolean;
    /** The organization accepting it also joins, when it was sent from one. */
    orgName?: string | null;
}) {
    const t = useTranslations("auth");
    const tv = useTranslations("validation");
    const form = useZodForm(acceptInviteSchema);
    const [values, setValues] = useState({ name: "", username: "", password: "" });
    const [oneTimePassword, setOneTimePassword] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    /** The second factor this instance still wants, once the account exists. */
    const [enrollment, setEnrollment] = useState<PendingEnrollment | null>(null);
    /** The address of the account the invite already made, once signing it in was refused: the next submit only signs in. */
    const [created, setCreated] = useState<string | null>(null);
    // Refused before the submit rather than after it: the address is the invite's,
    // and the name and username are being chosen in the fields above. The hook runs
    // passwordMatchesIdentity over these and asks the breach corpus; claimInviteSchema
    // refuses both again on the server, which is the copy that decides.
    const identity = [values.name, values.username, email];
    const passwordError =
        validationMessage(tv, usePasswordSafety(values.password, identity) ?? undefined) ?? null;
    const fieldError = (field: "name" | "username" | "password") =>
        validationMessage(tv, form.error(field));

    const base = useId();
    const ids = {
        name: `${base}-name`,
        username: `${base}-username`,
        password: `${base}-password`,
        oneTime: `${base}-one-time`
    };
    const incomplete =
        !form.complete(values) ||
        Boolean(passwordError) ||
        (needsPassword && oneTimePassword === "");

    function update(field: "name" | "username" | "password", value: string) {
        const next = { ...values, [field]: value };
        setValues(next);
        form.revalidate(next);
    }

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending) return;
        const parsed = form.submit(values);
        // The button says it is not live with aria-disabled, never `disabled`: a
        // disabled default button makes the browser drop Enter without a word.
        // Enter reveals what is missing and moves to the first field that needs it.
        if (!parsed || passwordError || incomplete) {
            if (passwordError) setError(passwordError);
            else if (parsed && needsPassword && oneTimePassword === "")
                setError(t("form.fieldsIncomplete"));
            const first = !values.name.trim()
                ? ids.name
                : !values.username.trim()
                  ? ids.username
                  : !values.password || passwordError || !parsed
                    ? ids.password
                    : ids.oneTime;
            event.currentTarget.querySelector<HTMLInputElement>(`[id="${first}"]`)?.focus();
            return;
        }
        setPending(true);
        setError(null);
        const result: { email?: string; error?: string } = created
            ? { email: created }
            : await acceptInviteAction(
                  {
                      token: token ?? "",
                      code: code ?? "",
                      oneTimePassword,
                      name: parsed.name,
                      username: parsed.username,
                      password: parsed.password
                  },
                  await captchaProof()
              );
        if (result.error || !result.email) {
            setPending(false);
            setError(result.error ?? t("invite.errors.failed"));
            return;
        }
        // The account exists now, so a refusal is said here and the next submit
        // only signs in (BUG-0317).
        const refused = await signInNewAccount(result.email, parsed.password, t);
        if (refused) {
            setPending(false);
            setError(`${t("invite.signInRefused")} ${refused}`);
            setCreated(result.email);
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

    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            <Card className="w-full max-w-sm">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle>{t("invite.title")}</CardTitle>
                </CardHeader>
                <CardBody>
                    <p className="mb-3 text-sm text-muted-foreground">
                        {orgName
                            ? t.rich("invite.joiningAsOrg", {
                                  email,
                                  org: orgName,
                                  strong: emphasis
                              })
                            : t.rich("invite.joiningAs", { email, strong: emphasis })}
                    </p>
                    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
                        <div className="flex flex-col gap-1">
                            <label className="text-sm" htmlFor={ids.name}>
                                {t("invite.name")}
                            </label>
                            <Input
                                id={ids.name}
                                aria-describedby={fieldError("name") ? `${ids.name}-error` : undefined}
                                autoComplete="name"
                                autoCapitalize="words"
                                autoCorrect="off"
                                spellCheck={false}
                                value={values.name}
                                onChange={(event) => update("name", event.target.value)}
                                // On blur rather than on every keystroke: normalizing
                                // as somebody types moves the caret and breaks
                                // composing a name on an IME. The server normalizes
                                // it again, and that is the copy that is stored.
                                onBlur={() => {
                                    update("name", normalizePersonName(values.name));
                                    form.markTouched("name");
                                }}
                                aria-invalid={Boolean(form.error("name"))}
                            />
                            {fieldError("name") ? (
                                <p id={`${ids.name}-error`} role="alert" className="text-xs text-danger">
                                    {fieldError("name")}
                                </p>
                            ) : null}
                        </div>
                        <div className="flex flex-col gap-1">
                            <label className="text-sm" htmlFor={ids.username}>
                                {t("invite.username")}
                            </label>
                            <Input
                                id={ids.username}
                                aria-describedby={
                                    fieldError("username") ? `${ids.username}-error` : undefined
                                }
                                autoComplete="username"
                                placeholder={t("invite.usernamePlaceholder")}
                                value={values.username}
                                onChange={(event) => update("username", event.target.value)}
                                onBlur={() => form.markTouched("username")}
                                aria-invalid={Boolean(form.error("username"))}
                            />
                            {fieldError("username") ? (
                                <p id={`${ids.username}-error`} role="alert" className="text-xs text-danger">
                                    {fieldError("username")}
                                </p>
                            ) : null}
                        </div>
                        <div className="flex flex-col gap-1">
                            <label className="text-sm" htmlFor={ids.password}>
                                {t("invite.password")}
                            </label>
                            {/* Checked against the breach corpus as it is typed and
                                against the account's own identity, by
                                usePasswordSafety above; both are refused again on
                                the server, which is the enforcement point. */}
                            <Input
                                id={ids.password}
                                aria-describedby={
                                    (fieldError("password") ?? passwordError)
                                        ? `${ids.password}-error`
                                        : undefined
                                }
                                type="password"
                                generate="account"
                                autoComplete="new-password"
                                placeholder={t("invite.passwordPlaceholder")}
                                value={values.password}
                                onChange={(event) => update("password", event.target.value)}
                                onBlur={() => form.markTouched("password")}
                                aria-invalid={Boolean(form.error("password") ?? passwordError)}
                            />
                            {(fieldError("password") ?? passwordError) ? (
                                <p id={`${ids.password}-error`} role="alert" className="text-xs text-danger">
                                    {fieldError("password") ?? passwordError}
                                </p>
                            ) : null}
                            {/* And what is true about it either way. The refusal
                                above only appears once the password is long
                                enough to be judged, so without this the breach
                                check is invisible until it fails. */}
                            <PasswordState password={values.password} />
                        </div>
                        {needsPassword ? (
                            <div className="flex flex-col gap-1">
                                <label className="text-sm" htmlFor={ids.oneTime}>
                                    {t("invite.oneTimePassword")}
                                </label>
                                <Input
                                    id={ids.oneTime}
                                    type="password"
                                    autoComplete="off"
                                    value={oneTimePassword}
                                    onChange={(event) => setOneTimePassword(event.target.value)}
                                />
                                <p className="text-xs text-muted-foreground">
                                    {t("invite.oneTimePasswordHint")}
                                </p>
                            </div>
                        ) : null}
                        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
                        {/* Not live before there is anything to send. A submit
                            that offers itself over an empty form teaches people
                            to press it and read the failure, which is the
                            slowest way to fill one in - and here the failure
                            costs a round trip that creates nothing. */}
                        <Button
                            type="submit"
                            disabled={pending}
                            aria-disabled={incomplete}
                        >
                            {pending
                                ? t("invite.joining")
                                : created
                                  ? t("setup.signIn")
                                  : t("invite.join")}
                        </Button>
                    </form>
                </CardBody>
            </Card>
        </main>
    );
}
