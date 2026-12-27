"use client";

/**
 * Bringing Wi-Fi networks in from a file: pick the file, see what comes in and what
 * changes to fit this router, and give each network its password, which a file never
 * holds. Importing applies through the same path as saving a network does.
 */

import * as ui from "@polaris/ui";
import { FileUp } from "lucide-react";
import * as actions from "../equipment/actions";
import { Field } from "../router-field";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { usePasswordBreached } from "@/lib/use-password-safety";
import { wifiPasswordProblem } from "@/lib/router/wifi-password";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import {
    MAX_NETWORKS,
    needsWifiPassword,
    type NetworkPlan
} from "@/lib/router/equipment/networks";
import {
    fitNetworks,
    MAX_WIFI_FILE_BYTES,
    readWifiFile,
    type ImportedNetwork,
    type WifiFile
} from "@/lib/router/equipment/wifi-file";

/** A row's height before it is measured, in pixels. */
const ROW_GUESS = 150;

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
    const [chooseFiles, chooser] = useChooseFiles();
    const [fileName, setFileName] = useState("");
    const [incoming, setIncoming] = useState<WifiFile | null>(null);
    /** The groups of access points the controllers have; null until they are read. */
    const [groups, setGroups] = useState<{ ids: ReadonlySet<string>; missed: boolean } | null>(
        null
    );
    const [asked, setAsked] = useState(0);
    const [problem, setProblem] = useState<string | null>(null);
    const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
    const [passwords, setPasswords] = useState<Record<string, string>>({});
    const [leaked, setLeaked] = useState<Record<string, boolean>>({});

    useEffect(() => {
        let live = true;
        void actions
            .listApGroupsAction()
            .catch(() => null)
            .then((answer) => {
                if (!live) return;
                setGroups(
                    answer && "groups" in answer
                        ? {
                              ids: new Set(answer.groups.map((one) => one.id)),
                              missed: answer.missed
                          }
                        : { ids: new Set(), missed: true }
                );
            });
        return () => {
            live = false;
        };
    }, [asked]);

    // A group is only gone when every controller was read and none has it.
    const known = groups && !groups.missed ? groups.ids : null;
    const read = useMemo(
        () => (incoming ? fitNetworks(plan, incoming.networks, known) : []),
        [plan, incoming, known]
    );
    const chosen = useMemo(
        () => read.filter((one) => !one.noRoom && !left.has(one.network.id)),
        [read, left]
    );
    const checking = groups === null && chosen.some((one) => one.network.wifi.apGroups.length > 0);
    const unread =
        groups?.missed === true &&
        chosen.some((one) => one.network.wifi.apGroups.some((group) => !groups.ids.has(group)));
    const full = plan.networks.length + chosen.length > MAX_NETWORKS;
    const ready =
        chosen.length > 0 &&
        !full &&
        !checking &&
        !unread &&
        chosen.every(
            ({ network }) =>
                !needsWifiPassword(network.wifi) ||
                (wifiPasswordProblem(passwords[network.id] ?? "", [network.name, network.wifi?.ssid]) === null &&
                    !leaked[network.id])
        );

    const include = useCallback(
        (id: string, on: boolean) =>
            setLeft((current) => {
                const next = new Set(current);
                if (on) next.delete(id);
                else next.add(id);
                return next;
            }),
        []
    );
    const type = useCallback(
        (id: string, value: string) => setPasswords((current) => ({ ...current, [id]: value })),
        []
    );
    const tellLeaked = useCallback(
        (id: string, value: boolean) =>
            setLeaked((current) =>
                (current[id] ?? false) === value ? current : { ...current, [id]: value }
            ),
        []
    );

    const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
    const rows = useVirtualizer({
        count: read.length,
        getScrollElement: () => scroller,
        estimateSize: () => ROW_GUESS,
        getItemKey: (index) => read[index]?.network.id ?? index,
        overscan: 4,
        initialRect: { width: 480, height: ROW_GUESS * 4 }
    });
    const drawn = rows.getVirtualItems();
    const last = drawn[drawn.length - 1];

    async function open(file: File) {
        setFileName(file.name);
        setIncoming(null);
        setLeft(new Set());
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
        setIncoming(found);
    }

    async function pick() {
        const [file] = await chooseFiles({ accept: ".json", onFailed: setProblem });
        if (file) await open(file);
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
                        <ui.Button type="button" variant="outline" onClick={() => void pick()}>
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
                        <div
                            ref={setScroller}
                            className="max-h-[50vh] min-w-0 overflow-y-auto overscroll-contain"
                        >
                            <ul
                                className="min-w-0"
                                style={{
                                    paddingTop: drawn[0]?.start ?? 0,
                                    paddingBottom: last ? rows.getTotalSize() - last.end : 0
                                }}
                            >
                                {drawn.map((row) => {
                                    const one = read[row.index];
                                    if (!one) return null;
                                    const { id } = one.network;
                                    return (
                                        <li
                                            key={id}
                                            ref={rows.measureElement}
                                            data-index={row.index}
                                            aria-posinset={row.index + 1}
                                            aria-setsize={read.length}
                                            className="min-w-0 pb-3"
                                        >
                                            <Incoming
                                                one={one}
                                                hadPortal={incoming?.portals.has(id) ?? false}
                                                included={!one.noRoom && !left.has(id)}
                                                password={passwords[id] ?? ""}
                                                onIncluded={include}
                                                onPassword={type}
                                                onLeaked={tellLeaked}
                                            />
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    ) : null}
                    {checking ? (
                        <p role="status" className="text-sm text-muted-foreground">
                            {t("wifiPage.import.checking")}
                        </p>
                    ) : null}
                    {unread ? (
                        <div
                            role="alert"
                            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2"
                        >
                            <p className="min-w-0 flex-[1_1_16rem] break-words text-sm text-danger">
                                {t("wifiPage.import.groupsUnread")}
                            </p>
                            <ui.Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                    setGroups(null);
                                    setAsked((count) => count + 1);
                                }}
                            >
                                {t("tryAgain")}
                            </ui.Button>
                        </div>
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
                {chooser}
            </ui.DialogContent>
        </ui.Dialog>
    );
}

/** One network of the file: whether it comes in, what changes to fit, and its password. */
const Incoming = memo(function Incoming({
    one,
    hadPortal,
    included,
    password,
    onIncluded,
    onPassword,
    onLeaked
}: {
    one: ImportedNetwork;
    /** It had a guest portal, which the file does not carry. */
    hadPortal: boolean;
    included: boolean;
    password: string;
    onIncluded: (id: string, on: boolean) => void;
    onPassword: (id: string, value: string) => void;
    onLeaked: (id: string, leaked: boolean) => void;
}) {
    const t = useTranslations("router");
    const { network } = one;
    const problem = password === "" ? null : wifiPasswordProblem(password, [network.name, network.wifi.ssid]);
    const leaked = usePasswordBreached(problem ? "" : password);
    useEffect(() => onLeaked(network.id, leaked), [onLeaked, network.id, leaked]);
    const field = `import-password-${network.id}`;
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3">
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
                    {one.noRoom ? (
                        <span className="text-xs text-danger">{t("wifiPage.import.noRoom")}</span>
                    ) : null}
                    {one.groupsLost ? (
                        <span className="text-xs text-warning">
                            {t(`wifiPage.import.groupsLost.${one.groupsLost}`)}
                        </span>
                    ) : null}
                    {hadPortal ? (
                        <span className="text-xs text-warning">
                            {t("wifiPage.import.hadPortal")}
                        </span>
                    ) : null}
                </div>
                <ui.Switch
                    checked={included}
                    disabled={one.noRoom}
                    onChange={(on) => onIncluded(network.id, on)}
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
                        problem
                            ? t(`equipment.problems.${problem}`)
                            : leaked
                              ? t("equipment.problems.wifiBreached")
                              : null
                    }
                >
                    <ui.Input
                        id={field}
                        type="password"
                        generate="wifi"
                        onGenerate={(value) => onPassword(network.id, value)}
                        autoComplete="new-password"
                        value={password}
                        onChange={(event) => onPassword(network.id, event.target.value)}
                    />
                </Field>
            ) : null}
        </div>
    );
});
