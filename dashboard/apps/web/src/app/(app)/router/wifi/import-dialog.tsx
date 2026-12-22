"use client";

/**
 * Bringing Wi-Fi networks in from a file: pick the file, see what comes in and what
 * changes to fit this router, and give each network its password, which a file never
 * holds. Importing applies through the same path as saving a network does.
 */

import * as ui from "@polaris/ui";
import { FileUp } from "lucide-react";
import { Field } from "../router-field";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePasswordBreached } from "@/lib/use-password-safety";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    MAX_NETWORKS,
    needsWifiPassword,
    WIFI_PASSWORD,
    type NetworkPlan
} from "@/lib/router/equipment/networks";
import {
    fitNetworks,
    MAX_WIFI_FILE_BYTES,
    readWifiFile,
    type ImportedNetwork
} from "@/lib/router/equipment/wifi-file";

export function WifiImportDialog({
    plan,
    busy,
    onImport,
    onClose
}: {
    /** The router's networks as they are: what comes in is fitted around them. */
    plan: NetworkPlan;
    busy: boolean;
    onImport: (next: NetworkPlan, passwords: Record<string, string>) => void;
    onClose: () => void;
}) {
    const t = useTranslations("router");
    const picker = useRef<HTMLInputElement>(null);
    const [fileName, setFileName] = useState("");
    const [read, setRead] = useState<readonly ImportedNetwork[]>([]);
    const [problem, setProblem] = useState<string | null>(null);
    const [left, setLeft] = useState<readonly string[]>([]);
    const [passwords, setPasswords] = useState<Record<string, string>>({});
    const [leaked, setLeaked] = useState<Record<string, boolean>>({});

    const chosen = useMemo(
        () => read.filter((one) => !left.includes(one.network.id)),
        [read, left]
    );
    const full = plan.networks.length + chosen.length > MAX_NETWORKS;
    const ready =
        chosen.length > 0 &&
        !full &&
        chosen.every(
            ({ network }) =>
                !needsWifiPassword(network.wifi) ||
                (WIFI_PASSWORD.test(passwords[network.id] ?? "") && !leaked[network.id])
        );

    async function open(file: File) {
        setFileName(file.name);
        setRead([]);
        setLeft([]);
        setPasswords({});
        setLeaked({});
        const found =
            file.size > MAX_WIFI_FILE_BYTES
                ? { problem: "notOurs" as const }
                : readWifiFile(await file.text().catch(() => ""));
        if ("problem" in found) {
            setProblem(
                "name" in found && found.name
                    ? t("wifiPage.import.problems.invalidNamed", { name: found.name })
                    : t(`wifiPage.import.problems.${found.problem}`)
            );
            return;
        }
        setProblem(null);
        setRead(fitNetworks(plan, found.networks));
    }

    function submit() {
        if (!ready || busy) return;
        const typed = Object.fromEntries(
            chosen.flatMap(({ network }) =>
                needsWifiPassword(network.wifi) ? [[network.id, passwords[network.id]!]] : []
            )
        );
        onImport(
            { ...plan, networks: [...plan.networks, ...chosen.map((one) => one.network)] },
            typed
        );
    }

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("wifiPage.import.title")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("wifiPage.import.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                        <input
                            ref={picker}
                            type="file"
                            accept=".json,application/json"
                            className="sr-only"
                            tabIndex={-1}
                            aria-label={t("wifiPage.import.choose")}
                            onChange={(event) => {
                                const file = event.target.files?.[0];
                                // The same file can be picked again after it is fixed.
                                event.target.value = "";
                                if (file) void open(file);
                            }}
                        />
                        <ui.Button
                            type="button"
                            variant="outline"
                            onClick={() => picker.current?.click()}
                        >
                            <FileUp className="size-4" aria-hidden />
                            {t("wifiPage.import.choose")}
                        </ui.Button>
                        <span
                            className="min-w-0 flex-1 truncate text-sm text-muted-foreground"
                            title={fileName}
                        >
                            {fileName}
                        </span>
                    </div>
                    {problem ? (
                        <p role="alert" className="min-w-0 break-words text-sm text-danger">
                            {problem}
                        </p>
                    ) : null}
                    {read.length > 0 ? (
                        <ul className="flex max-h-[50vh] min-w-0 flex-col gap-3 overflow-y-auto">
                            {read.map((one) => (
                                <Incoming
                                    key={one.network.id}
                                    one={one}
                                    included={!left.includes(one.network.id)}
                                    password={passwords[one.network.id] ?? ""}
                                    onIncluded={(on) =>
                                        setLeft((current) =>
                                            on
                                                ? current.filter((id) => id !== one.network.id)
                                                : [...current, one.network.id]
                                        )
                                    }
                                    onPassword={(value) =>
                                        setPasswords((current) => ({
                                            ...current,
                                            [one.network.id]: value
                                        }))
                                    }
                                    onLeaked={(value) =>
                                        setLeaked((current) => ({
                                            ...current,
                                            [one.network.id]: value
                                        }))
                                    }
                                />
                            ))}
                        </ul>
                    ) : null}
                    {full ? (
                        <p role="alert" className="text-sm text-danger">
                            {t("wifiPage.full")}
                        </p>
                    ) : null}
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="ghost" onClick={onClose}>
                            {t("cancel")}
                        </ui.Button>
                        <ui.Button type="submit" aria-disabled={!ready || busy}>
                            {t("wifiPage.import.confirm", { count: chosen.length })}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

/** One network of the file: whether it comes in, what changes to fit, and its password. */
function Incoming({
    one,
    included,
    password,
    onIncluded,
    onPassword,
    onLeaked
}: {
    one: ImportedNetwork;
    included: boolean;
    password: string;
    onIncluded: (on: boolean) => void;
    onPassword: (value: string) => void;
    onLeaked: (leaked: boolean) => void;
}) {
    const t = useTranslations("router");
    const { network } = one;
    const bad = password !== "" && !WIFI_PASSWORD.test(password);
    const leaked = usePasswordBreached(bad ? "" : password, 8);
    const tell = useRef(onLeaked);
    tell.current = onLeaked;
    useEffect(() => tell.current(leaked), [leaked]);
    const field = `import-password-${network.id}`;
    return (
        <li className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3">
            <div className="flex min-w-0 items-start gap-3">
                <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium" title={network.wifi.ssid}>
                        {network.wifi.ssid}
                    </span>
                    <span className="min-w-0 break-words text-xs text-muted-foreground">
                        {network.name} - {t("equipment.vlanBadge", { vlan: network.vlan })} -{" "}
                        {network.cidr}
                    </span>
                    {one.renamed ? (
                        <span className="text-xs text-warning">{t("wifiPage.import.renamed")}</span>
                    ) : null}
                    {one.moved ? (
                        <span className="text-xs text-warning">{t("wifiPage.import.moved")}</span>
                    ) : null}
                </div>
                <ui.Switch
                    checked={included}
                    onChange={onIncluded}
                    aria-label={t("wifiPage.import.include", { name: network.wifi.ssid })}
                />
            </div>
            {/* A Wi-Fi passphrase for devices to join, as in the network dialog.
                enigma:allow-identity-password */}
            {included && needsWifiPassword(network.wifi) ? (
                <Field
                    id={field}
                    label={`${t("wifiPassword")}${password === "" ? " *" : ""}`}
                    error={
                        bad
                            ? t("equipment.problems.badWifiPassword")
                            : leaked
                              ? t("equipment.problems.wifiBreached")
                              : null
                    }
                >
                    <ui.Input
                        id={field}
                        type="password"
                        generate="wifi"
                        onGenerate={onPassword}
                        autoComplete="new-password"
                        value={password}
                        onChange={(event) => onPassword(event.target.value)}
                    />
                </Field>
            ) : null}
        </li>
    );
}
