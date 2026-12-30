"use client";

/** The key form, and what has been made with it. */

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { Button, Card, CardBody, cn, Input, settingType } from "@polaris/ui";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { APPLE_DEVICE_LIMIT, type AccountView } from "@/lib/ios-install/shared";
import { checkAppleAccountAction, removeAppleAccountAction, saveAppleAccountAction } from "./actions";

const KEYS_PAGE = "https://appstoreconnect.apple.com/access/integrations/api";

export function IphoneView({ account, secure }: { account: AccountView | null; secure: boolean }) {
    const t = useTranslations("admin");
    const locale = useLocale();
    const router = useRouter();
    const [confirm, confirmDialog] = useConfirm();
    const [pending, start] = useTransition();
    const [replacing, setReplacing] = useState(false);
    const [keyId, setKeyId] = useState("");
    const [issuerId, setIssuerId] = useState("");
    const [p8, setP8] = useState("");
    const [fileName, setFileName] = useState("");
    const [chooseFiles, chooser] = useChooseFiles();
    const [error, setError] = useState<string | null>(null);

    const date = (value: string | null) =>
        value ? new Date(value).toLocaleDateString(locale) : t("iphone.status.notYet");
    const ready = /^[A-Za-z0-9]{10}$/.test(keyId.trim()) && issuerId.trim().length === 36 && p8 !== "";

    const close = () => {
        setReplacing(false);
        setKeyId("");
        setIssuerId("");
        setP8("");
        setFileName("");
        setError(null);
    };

    const pickKey = async () => {
        const [file] = await chooseFiles({ accept: ".p8", onFailed: setError });
        if (!file) return;
        const fits = file.size <= 4096;
        setFileName(fits ? file.name : "");
        // The name Apple gives the file carries the key ID.
        const named = /AuthKey_([A-Z0-9]{10})\.p8/i.exec(file.name)?.[1];
        if (fits && named) setKeyId(named);
        setP8(fits ? await file.text() : "");
    };

    const save = () =>
        start(async () => {
            setError(null);
            const result = await saveAppleAccountAction({ keyId, issuerId, p8 });
            if (result.error) return setError(result.error);
            close();
            router.refresh();
        });

    const check = () =>
        start(async () => {
            await checkAppleAccountAction();
            router.refresh();
        });

    const remove = async () => {
        const removed = await confirm({
            title: t("iphone.remove.title"),
            description: t("iphone.remove.body"),
            confirmLabel: t("iphone.remove.confirm"),
            danger: true,
            run: removeAppleAccountAction
        });
        if (!removed) return;
        close();
        router.refresh();
    };

    const used = (count: number) => t("iphone.status.used", { count, limit: APPLE_DEVICE_LIMIT });
    const rows: ReadonlyArray<[string, string]> = account
        ? [
              [
                  t("iphone.status.team"),
                  account.teamId ? `${account.teamName} (${account.teamId})` : t("iphone.status.notYet")
              ],
              [t("iphone.status.keyId"), account.keyId],
              [t("iphone.status.appId"), account.bundleIdentifier ?? t("iphone.status.notYet")],
              [t("iphone.status.certificate"), date(account.certExpiresAt)],
              [t("iphone.status.profile"), date(account.profileExpiresAt)],
              [t("iphone.status.iphones"), used(account.iphoneCount)],
              [t("iphone.status.ipads"), used(account.ipadCount)],
              [t("iphone.status.memberDevices"), String(account.memberDevices)]
          ]
        : [];

    return (
        <div className="flex flex-col gap-4">
            {!account ? <p className={settingType.body}>{t("iphone.off")}</p> : null}
            {!secure ? <p className={settingType.error}>{t("iphone.insecure")}</p> : null}

            {account ? (
                <Card>
                    <CardBody className="flex flex-col gap-3">
                        <dl className="flex flex-col divide-y divide-border">
                            {rows.map(([label, value]) => (
                                <div key={label} className="flex min-w-0 flex-wrap justify-between gap-2 py-2">
                                    <dt className={settingType.hint}>{label}</dt>
                                    <dd className={cn(settingType.body, "min-w-0 break-all")}>{value}</dd>
                                </div>
                            ))}
                        </dl>
                        {account.lastError ? (
                            <p className={settingType.error}>
                                {account.lastError === "unexpected"
                                    ? t("iphone.errors.failed")
                                    : t("iphone.errors.refused", { detail: account.lastError })}
                            </p>
                        ) : null}
                        <div className="flex flex-wrap gap-2">
                            <Button size="sm" variant="outline" disabled={pending} onClick={check}>
                                {pending ? t("iphone.checking") : t("iphone.check")}
                            </Button>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => (replacing ? close() : setReplacing(true))}
                            >
                                {replacing ? t("iphone.cancel") : t("iphone.replace")}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => void remove()}>
                                {t("iphone.remove.action")}
                            </Button>
                        </div>
                    </CardBody>
                </Card>
            ) : null}

            {!account || replacing ? (
                <Card>
                    <CardBody>
                        <form
                            className="flex flex-col gap-3"
                            onSubmit={(event) => {
                                event.preventDefault();
                                if (ready && !pending) save();
                            }}
                        >
                            <p className={settingType.hint}>
                                {t("iphone.form.intro")}{" "}
                                <a href={KEYS_PAGE} target="_blank" rel="noreferrer" className="text-primary underline">
                                    {t("iphone.form.open")}
                                </a>
                            </p>
                            <div className="flex min-w-0 flex-col items-start gap-1">
                                <span className={settingType.body}>{t("iphone.form.file")}</span>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="max-w-full"
                                    onClick={() => void pickKey()}
                                >
                                    <span className="min-w-0 truncate">
                                        {fileName || t("iphone.form.chooseFile")}
                                    </span>
                                </Button>
                            </div>
                            <label className="flex min-w-0 flex-col gap-1">
                                <span className={settingType.body}>{t("iphone.status.keyId")}</span>
                                <Input
                                    value={keyId}
                                    maxLength={10}
                                    autoComplete="off"
                                    onChange={(event) => setKeyId(event.target.value)}
                                />
                            </label>
                            <label className="flex min-w-0 flex-col gap-1">
                                <span className={settingType.body}>{t("iphone.form.issuerId")}</span>
                                <Input
                                    value={issuerId}
                                    maxLength={36}
                                    autoComplete="off"
                                    onChange={(event) => setIssuerId(event.target.value)}
                                />
                            </label>
                            {error ? <p className={settingType.error}>{error}</p> : null}
                            <div>
                                <Button type="submit" size="sm" variant="primary" disabled={!ready || pending}>
                                    {pending ? t("iphone.checking") : t("iphone.form.save")}
                                </Button>
                            </div>
                        </form>
                    </CardBody>
                </Card>
            ) : null}
            {confirmDialog}
            {chooser}
        </div>
    );
}
