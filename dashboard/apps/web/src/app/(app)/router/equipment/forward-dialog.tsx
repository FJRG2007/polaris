"use client";

/** A port open from the internet on a RouterOS router: one port or a range, on one line or all. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { newNetworkId } from "@/lib/router/equipment/networks";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { forwardsClash, rosForwardSchema, type RosForward } from "@/lib/router/equipment/forwards";

const EVERY_LINE = "all";

function portOf(text: string): number {
    return Number(text.replace(/\D/g, ""));
}

export function RosForwardDialog({
    initial,
    lines,
    others,
    onClose,
    onSave
}: {
    /** The forward being edited; null opens an empty one. */
    initial: RosForward | null;
    lines: readonly { id: string; name: string }[];
    /** Every other forward, to tell a port that is taken. */
    others: readonly RosForward[];
    onClose: () => void;
    onSave: (forward: RosForward) => void;
}) {
    const t = useTranslations("router");
    const [protocol, setProtocol] = useState<"tcp" | "udp">(initial?.protocol ?? "tcp");
    const [port, setPort] = useState(initial ? String(initial.port) : "");
    const [portEnd, setPortEnd] = useState(initial?.portEnd ? String(initial.portEnd) : "");
    const [address, setAddress] = useState(initial?.address ?? "");
    const [toPort, setToPort] = useState(initial ? String(initial.toPort) : "");
    const [wan, setWan] = useState(initial?.wan ?? EVERY_LINE);
    const [id] = useState(() => initial?.id ?? newNetworkId());
    const parsed = rosForwardSchema.safeParse({
        id,
        wan: wan === EVERY_LINE ? null : wan,
        protocol,
        port: portOf(port),
        portEnd: portEnd.trim() === "" ? null : portOf(portEnd),
        address: address.trim(),
        toPort: portOf(toPort || port)
    });
    const taken = parsed.success && others.some((one) => forwardsClash(one, parsed.data));
    const badRange =
        !parsed.success && parsed.error.issues.some((one) => one.message === "badRange");
    const portBad = [port, portEnd, toPort].some(
        (text) => text.trim() !== "" && !(portOf(text) >= 1 && portOf(text) <= 65535)
    );
    const valid = parsed.success && !taken;

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t(initial ? "editForward" : "addForward")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("forwardBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field id="rf-protocol" label={t("protocol")} hint={t("protocolHint")}>
                        <ui.Select
                            id="rf-protocol"
                            aria-label={t("protocol")}
                            value={protocol}
                            onValueChange={(value) => setProtocol(value === "udp" ? "udp" : "tcp")}
                            options={[
                                { value: "tcp", label: t("tcp") },
                                { value: "udp", label: t("udp") }
                            ]}
                        />
                    </Field>
                    <Field id="rf-line" label={t("equipment.forwardLine")}>
                        <ui.Select
                            id="rf-line"
                            aria-label={t("equipment.forwardLine")}
                            value={wan}
                            onValueChange={setWan}
                            options={[
                                { value: EVERY_LINE, label: t("equipment.forwardEveryLine") },
                                ...lines.map((line) => ({ value: line.id, label: line.name }))
                            ]}
                        />
                    </Field>
                    <Field id="rf-port" label={`${t("openPort")} *`} hint={t("openPortHint")}>
                        <ui.Input
                            id="rf-port"
                            className="font-mono"
                            placeholder="443"
                            inputMode="numeric"
                            value={port}
                            onChange={(event) => setPort(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="rf-port-end"
                        label={t("equipment.forwardPortEnd")}
                        hint={t("equipment.forwardPortEndHint")}
                    >
                        <ui.Input
                            id="rf-port-end"
                            className="font-mono"
                            inputMode="numeric"
                            value={portEnd}
                            onChange={(event) => setPortEnd(event.target.value)}
                        />
                    </Field>
                    <Field id="rf-address" label={`${t("toAddress")} *`}>
                        <ui.Input
                            id="rf-address"
                            className="font-mono"
                            placeholder="10.0.0.20"
                            value={address}
                            onChange={(event) => setAddress(event.target.value)}
                        />
                    </Field>
                    <Field id="rf-to-port" label={t("toPort")} hint={t("toPortHint")}>
                        <ui.Input
                            id="rf-to-port"
                            className="font-mono"
                            placeholder={port || "443"}
                            inputMode="numeric"
                            value={toPort}
                            onChange={(event) => setToPort(event.target.value)}
                        />
                    </Field>
                </div>
                {taken ? (
                    <p role="alert" className="text-xs text-danger">
                        {t("equipment.wanProblems.forwardTaken")}
                    </p>
                ) : null}
                {badRange ? (
                    <p role="alert" className="text-xs text-danger">
                        {t("equipment.wanProblems.badRange")}
                    </p>
                ) : null}
                {portBad ? (
                    <p role="alert" className="text-xs text-danger">
                        {t("badOpenPort")}
                    </p>
                ) : null}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" size="sm" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        aria-disabled={!valid}
                        onClick={() => parsed.success && valid && onSave(parsed.data)}
                    >
                        {t("save")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
