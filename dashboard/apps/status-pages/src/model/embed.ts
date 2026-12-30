/** A badge and a widget for somebody else's site. Pure. */

import type { ComponentState } from "./uptime";

export const BADGE_KINDS = ["status", "uptime", "latency"] as const;
export type BadgeKind = (typeof BADGE_KINDS)[number];

export const STATE_COLOR: Readonly<Record<ComponentState, string>> = {
    operational: "#2da44e",
    degraded: "#bf8700",
    partial: "#d1680b",
    down: "#cf222e",
    maintenance: "#6f42c1",
    unknown: "#6e7781"
};

function escapeXml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

/** A two-part badge. Widths are estimated: a badge has no layout engine. */
export function badgeSvg(label: string, message: string, color: string): string {
    const width = (text: string) => Math.ceil(text.length * 6.6) + 12;
    const left = width(label);
    const right = width(message);
    const total = left + right;
    const title = escapeXml(`${label}: ${message}`);
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="20" role="img" aria-label="${title}">` +
        `<title>${title}</title>` +
        `<rect width="${left}" height="20" fill="#24292f"/>` +
        `<rect x="${left}" width="${right}" height="20" fill="${color}"/>` +
        `<g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">` +
        `<text x="${left / 2}" y="14">${escapeXml(label)}</text>` +
        `<text x="${left + right / 2}" y="14">${escapeXml(message)}</text>` +
        `</g></svg>`
    );
}

/** A script that draws a small status link where it is included. Every value
 *  is written as a JSON string and set as text, never as markup. */
export function widgetScript(input: { url: string; text: string; color: string }): string {
    const data = JSON.stringify(input).replace(/</g, "\\u003c");
    return `(function(){var d=${data},s=document.currentScript;if(!s)return;
var a=document.createElement("a");a.href=d.url;a.target="_blank";a.rel="noopener";
a.style.cssText="display:inline-flex;align-items:center;gap:6px;font:13px sans-serif;color:inherit;text-decoration:none";
var i=document.createElement("span");i.style.cssText="width:8px;height:8px;border-radius:50%;background:"+d.color;
a.appendChild(i);a.appendChild(document.createTextNode(d.text));s.parentNode.insertBefore(a,s);})();
`;
}
