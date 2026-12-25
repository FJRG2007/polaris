/** How a code's amounts read, and the printable cards. */

import { durationText } from "./duration-field";
import { formatCode } from "@/lib/router/portal/schema";
import type { VoucherView } from "@/lib/router/portal/service";
import type { useTranslations } from "@/components/i18n/i18n-provider";

type Translate = ReturnType<typeof useTranslations>;

export function dataLabel(megabytes: number, t: Translate): string {
    return megabytes >= 1024
        ? t("portal.units.gb", { n: megabytes / 1024 })
        : t("portal.units.mb", { n: megabytes });
}

export function bytesLabel(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return `${index === 0 ? value : value.toFixed(1)} ${units[index]}`;
}

const html = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A printable page of cards, one code each. False when the window was blocked. */
export function printVouchers(vouchers: readonly VoucherView[], network: string, t: Translate) {
    const cards = vouchers
        .map(
            (one) =>
                `<div class="card"><b>${html(network)}</b><div class="code">${html(formatCode(one.code))}</div>${one.assignedName ? `<div>${html(one.assignedName)}</div>` : ""}<small>${[
                    one.limitMinutes ? durationText(one.limitMinutes, t) : "",
                    one.limitMegabytes ? dataLabel(one.limitMegabytes, t) : "",
                    one.devices > 1 ? t("portal.upToDevices", { count: one.devices }) : "",
                    t("portal.validUntil", { date: new Date(one.expiresAt).toLocaleDateString() })
                ]
                    .filter(Boolean)
                    .map(html)
                    .join(" - ")}</small></div>`
        )
        .join("");
    const win = window.open("", "_blank");
    if (!win) return false;
    win.document.write(
        `<!DOCTYPE html><title>${html(network)}</title><style>body{font:13px system-ui;margin:12px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.card{border:1px dashed #666;padding:10px;break-inside:avoid;overflow-wrap:anywhere}.code{font:600 18px ui-monospace,monospace;margin:6px 0;letter-spacing:.05em}</style><div class="grid">${cards}</div>`
    );
    win.document.close();
    win.focus();
    win.print();
    return true;
}
