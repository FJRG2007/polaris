/**
 * What the manifest asks the browser for.
 *
 * Read from the config's own function rather than from a built folder, so this
 * answers for what the next build will ship. Two things are pinned: that an
 * Argon2id vault can be opened at all under manifest v3, and that asking for it
 * did not quietly widen what else may run inside a password manager.
 */

import config from "../wxt.config";
import { describe, expect, it } from "vitest";

type ManifestEnv = { browser: string; manifestVersion: 2 | 3 };

function manifestFor(env: ManifestEnv): Record<string, unknown> {
    const build = config.manifest as unknown as (env: ManifestEnv) => Record<string, unknown>;
    return build(env);
}

function policy(manifest: Record<string, unknown>): string {
    const csp = manifest["content_security_policy"] as { extension_pages?: string } | undefined;
    return csp?.extension_pages ?? "";
}

describe("the toolbar button", () => {
    // Firefox puts a new button in its extensions panel unless the manifest
    // names the toolbar; manifest v2 reads it from `browser_action`.
    it("starts on Firefox's toolbar", () => {
        const manifest = manifestFor({ browser: "firefox", manifestVersion: 2 });
        expect(manifest["browser_action"]).toEqual({ default_area: "navbar" });
    });

    // Chromium has no such key and rejects nothing for it, but it stays out of
    // a manifest that has no use for it.
    it("adds nothing to Chromium's", () => {
        const manifest = manifestFor({ browser: "chrome", manifestVersion: 3 });
        expect(manifest["browser_action"]).toBeUndefined();
        expect(manifest["action"]).toBeUndefined();
    });
});

describe("the Chromium manifest", () => {
    // Without this, `WebAssembly.compile` throws inside the worker and a vault on
    // Argon2id refuses the master password that opens it everywhere else.
    it("allows the WebAssembly an Argon2id vault is opened through", () => {
        expect(policy(manifestFor({ browser: "chrome", manifestVersion: 3 }))).toContain(
            "'wasm-unsafe-eval'"
        );
    });

    it("allows nothing else to run", () => {
        const found = policy(manifestFor({ browser: "chrome", manifestVersion: 3 }));
        // The narrow directive only: `unsafe-eval` would let anything injected
        // into this extension's own pages run as code.
        expect(found).not.toContain("'unsafe-eval'");
        expect(found).not.toContain("unsafe-inline");
        expect(found).toContain("script-src 'self'");
        expect(found).toContain("object-src 'self'");
    });

    it("asks for the right-click menu, which carries no install warning", () => {
        const manifest = manifestFor({ browser: "chrome", manifestVersion: 3 });
        expect(manifest["permissions"]).toContain("contextMenus");
    });

    it("may reach Polaris Desktop's native messaging host, to pair with it", () => {
        for (const [browser, manifestVersion] of [["chrome", 3], ["firefox", 2]] as const) {
            expect(manifestFor({ browser, manifestVersion })["permissions"]).toContain("nativeMessaging");
        }
    });

    it("holds every web page, and nothing that is not one", () => {
        // What puts the list of logins under a login box on every site, the way
        // a password manager's is. Web pages only: no file://, no browser pages.
        const manifest = manifestFor({ browser: "chrome", manifestVersion: 3 });
        expect(manifest["host_permissions"]).toEqual(["https://*/*", "http://*/*"]);
        expect(manifest["optional_host_permissions"]).toBeUndefined();
    });

    // Required, it would carry an install warning and disable every installed
    // copy until somebody re-approved the update that added it.
    it("asks to manage extensions only on the VPN's button, never at install", () => {
        const manifest = manifestFor({ browser: "chrome", manifestVersion: 3 });
        expect(manifest["optional_permissions"]).toEqual(["management"]);
        expect(manifest["permissions"]).not.toContain("management");
    });
});

describe("the Firefox manifest", () => {
    // Manifest v2 runs WebAssembly under its own default policy, and the v3
    // spelling of this key is not one v2 reads - so the build that does not need
    // it does not carry it.
    it("carries no content policy of its own", () => {
        expect(
            manifestFor({ browser: "firefox", manifestVersion: 2 })["content_security_policy"]
        ).toBeUndefined();
    });

    it("keeps the optional list under the name version 2 reads", () => {
        const manifest = manifestFor({ browser: "firefox", manifestVersion: 2 });
        expect(manifest["optional_permissions"]).toEqual(["https://*/*", "http://*/*"]);
        expect(manifest["optional_host_permissions"]).toBeUndefined();
    });
});
