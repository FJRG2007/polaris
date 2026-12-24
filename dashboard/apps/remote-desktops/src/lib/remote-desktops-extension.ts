/**
 * Remote desktops as the dashboard sees it: screens under `/remote-desktops`,
 * served from its routes, and who may share a computer. No scheduled job and
 * nothing at boot: the sessions run in the WebSocket sidecar's desktop gateway
 * (`apps/web/desktop-gateway.mjs`), which costs nothing while nobody connects.
 */

import "./share-subjects";
import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];

export const remoteDesktopsExtension: AppExtension = {
    id: "remote-desktops",
    shareResolvers: async () => (await import("./share-resolvers")).remoteDesktopsShareResolvers
};
