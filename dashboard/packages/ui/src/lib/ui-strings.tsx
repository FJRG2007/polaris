"use client";

/**
 * The few words the shared components say on their own - a Cancel, a "type the
 * name to confirm", a Copy.
 *
 * This package draws but does not know the language, so those words arrive from
 * whoever renders it: in English unless an app wraps its pages in
 * `UiStringsProvider` with its own, and overridable per use where one screen
 * needs different wording (`ConfirmDeleteDialog`'s `strings`).
 */

import { createContext, useContext, type ReactNode } from "react";

export interface UiStrings {
    readonly cancel: string;
    /** The heading of a delete, when the caller does not give one. `kind` is the
     *  caller's own English word for the thing ("project"). */
    readonly deleteTitle: (kind: string) => string;
    /** The button of a delete, when the caller does not give one. */
    readonly deleteConfirm: (kind: string) => string;
    /** The button of a delete while the server has not answered. */
    readonly deleting: string;
    /** The plain question, with the name already drawn. */
    readonly deleteQuestion: (name: ReactNode) => ReactNode;
    /** The line above the field a name is retyped into, with the name drawn. */
    readonly typeToConfirm: (name: ReactNode) => ReactNode;
    readonly copy: string;
    /** A copy button's accessible name, for the value it copies. */
    readonly copyNamed: (label: string) => string;
    /** A dialog's close button, read out rather than drawn. */
    readonly close: string;
    /** The eye on a password field. */
    readonly showPassword: string;
    readonly hidePassword: string;
    /** The button that fills a new password in, and what is announced after. */
    readonly generatePassword: string;
    readonly passwordGenerated: string;
    /** A chart's reading for a moment nothing was measured, and for a range with
     *  nothing in it at all. */
    readonly noData: string;
    readonly noDataInRange: string;
    /** Beside a chart's headline: the window's mean and its highest reading. */
    readonly seriesAverage: string;
    readonly seriesPeak: string;
    /** The hex field of a color picker, alone and beside the caller's label. */
    readonly hexColour: string;
    readonly hexOf: (label: string) => string;
    /** The unit picker beside a size. */
    readonly unit: string;
    /** A long list's search box, its empty result, and the line under a cut list. */
    readonly selectSearch: string;
    readonly selectEmpty: string;
    readonly selectMore: (hidden: number) => string;
    /** A notification's reply box and buttons, and what it says when they fail. */
    readonly reply: string;
    readonly send: string;
    readonly sent: string;
    readonly dismiss: string;
    readonly couldNotSend: string;
    readonly didNotWork: string;
    /** The phone's menu button, and the panel it opens. */
    readonly openNavigation: string;
    readonly navigation: string;
    /** A resizable panel's own menu. */
    readonly resetToDefault: string;
    readonly resetLayout: string;
    /** The day bars of a status page and of a monitor. */
    readonly statusBars: {
        readonly operational: string;
        readonly degradedShort: string;
        readonly degraded: string;
        readonly outage: string;
        readonly noData: string;
        readonly noDataYet: string;
        readonly checking: string;
        readonly loading: string;
        readonly today: string;
        readonly beforeTracking: string;
        readonly noIncidents: string;
        readonly uptime: (percent: string) => string;
        readonly daysAgo: (count: number) => string;
        readonly incidentFor: (title: string, duration: string) => string;
        readonly downFor: (duration: string) => string;
        readonly strip: (label: string, count: number) => string;
    };
    /** A table of DNS records: its columns, each record's state, and what its
     *  copy buttons copy. */
    readonly dns: {
        readonly type: string;
        readonly name: string;
        readonly content: string;
        readonly status: string;
        readonly done: string;
        readonly waiting: string;
        readonly conflict: string;
        readonly nameOf: (name: string) => string;
        readonly valueOf: (value: string) => string;
    };
}

export const ENGLISH_UI_STRINGS: UiStrings = {
    cancel: "Cancel",
    deleteTitle: (kind) => `Delete ${kind}`,
    deleteConfirm: (kind) => `Delete ${kind}`,
    deleting: "Deleting...",
    deleteQuestion: (name) => <>Delete {name}?</>,
    typeToConfirm: (name) => <>Type {name} to confirm.</>,
    copy: "Copy",
    copyNamed: (label) => `Copy ${label}`,
    close: "Close",
    showPassword: "Show password",
    hidePassword: "Hide password",
    generatePassword: "Generate password",
    passwordGenerated: "Password generated and shown",
    noData: "No data",
    noDataInRange: "No data in this range",
    seriesAverage: "avg",
    seriesPeak: "peak",
    hexColour: "Hex color",
    hexOf: (label) => `${label}: hex`,
    unit: "Unit",
    selectSearch: "Search",
    selectEmpty: "No matches",
    selectMore: (hidden) => `${hidden} more: keep typing to find them`,
    reply: "Reply",
    send: "Send",
    sent: "Sent",
    dismiss: "Dismiss",
    couldNotSend: "That could not be sent",
    didNotWork: "That did not work",
    openNavigation: "Open navigation",
    navigation: "Navigation",
    resetToDefault: "Reset to default",
    resetLayout: "Reset layout",
    statusBars: {
        operational: "Operational",
        degradedShort: "Degraded",
        degraded: "Degraded performance",
        outage: "Outage",
        noData: "No data",
        noDataYet: "No data yet",
        checking: "Checking...",
        loading: "Loading...",
        today: "Today",
        beforeTracking: "Before tracking",
        noIncidents: "No incidents",
        uptime: (percent) => `${percent} uptime`,
        daysAgo: (count) => `${count} days ago`,
        incidentFor: (title, duration) => `${title} for ${duration}`,
        downFor: (duration) => `${duration} down`,
        strip: (label, count) => `${label}, last ${count} days`
    },
    dns: {
        type: "Type",
        name: "Name",
        content: "Content",
        status: "Status",
        done: "In place",
        waiting: "Not seen yet",
        conflict: "Points elsewhere",
        nameOf: (name) => `name ${name}`,
        valueOf: (value) => `value ${value}`
    }
};

const UiStringsContext = createContext<UiStrings>(ENGLISH_UI_STRINGS);

export function UiStringsProvider({
    strings,
    children
}: {
    strings: UiStrings;
    children: ReactNode;
}) {
    return <UiStringsContext.Provider value={strings}>{children}</UiStringsContext.Provider>;
}

export function useUiStrings(): UiStrings {
    return useContext(UiStringsContext);
}
