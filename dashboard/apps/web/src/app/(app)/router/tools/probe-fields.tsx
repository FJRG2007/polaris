"use client";

/** The fields a ping and a traceroute share: where to, and which way out of the router. */

import { useId } from "react";
import * as ui from "@polaris/ui";
import type { ProbeSources } from "@/lib/router/tools/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { isTarget, type ProbeSource } from "@/lib/router/tools/shapes";

export const AUTO = "auto";

/** The select's value for a source, and back: `auto`, `if:<name>`, `ip:<address>`. */
export function sourceOf(value: string): ProbeSource {
    if (value.startsWith("if:")) return { kind: "interface", name: value.slice(3) };
    if (value.startsWith("ip:")) return { kind: "address", address: value.slice(3) };
    return { kind: "auto" };
}

export function targetProblem(target: string): boolean {
    return target.trim() !== "" && !isTarget(target.trim());
}

export function Field({
    label,
    children,
    htmlFor,
    className
}: {
    label: string;
    htmlFor?: string;
    children: React.ReactNode;
    className?: string;
}) {
    return (
        <div className={`flex min-w-0 flex-col gap-1 ${className ?? ""}`}>
            <label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">
                {label}
            </label>
            {children}
        </div>
    );
}

export function TargetField({
    value,
    onChange,
    onSubmit
}: {
    value: string;
    onChange: (value: string) => void;
    onSubmit: () => void;
}) {
    const t = useTranslations("router");
    const id = useId();
    const invalid = targetProblem(value);
    return (
        <Field label={t("tools.target")} htmlFor={id} className="min-w-56 flex-1">
            <ui.Input
                id={id}
                value={value}
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") onSubmit();
                }}
                placeholder={t("tools.targetPlaceholder")}
                maxLength={253}
                aria-invalid={invalid}
                autoComplete="off"
                spellCheck={false}
            />
            {invalid ? (
                <p role="alert" className="text-xs text-danger">
                    {t("tools.errors.badTarget")}
                </p>
            ) : null}
        </Field>
    );
}

export function SourceField({
    value,
    onChange,
    interfaces,
    addresses
}: {
    value: string;
    onChange: (value: string) => void;
    interfaces: ProbeSources["interfaces"];
    addresses: ProbeSources["addresses"];
}) {
    const t = useTranslations("router");
    return (
        <Field label={t("tools.source")} className="w-56">
            <ui.Select
                aria-label={t("tools.source")}
                value={value}
                onValueChange={onChange}
                searchable
                options={[
                    { value: AUTO, label: t("tools.sourceAuto") },
                    ...interfaces.map((one) => ({
                        value: `if:${one.name}`,
                        label: t("tools.sourceInterface", { name: one.name })
                    })),
                    ...addresses.map((one) => ({
                        value: `ip:${one.address}`,
                        label: t("tools.sourceAddress", {
                            address: one.address,
                            interface: one.interface
                        })
                    }))
                ]}
            />
        </Field>
    );
}
