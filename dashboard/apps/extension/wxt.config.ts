import { defineConfig } from "wxt";
import { searchStyles } from "./scripts/search-styles.mjs";
import { elementPicker } from "./scripts/element-picker.mjs";
import { wasmAssets } from "../../packages/core-rs/scripts/wasm-assets.mjs";

/**
 * What the extension asks the browser for, and deliberately does not.
 *
 * **Every web page, on Chromium.** The list of logins and codes under a login
 * box has to be there on whatever site somebody opens, the way a password
 * manager's is - and a script can only be put inside a page the extension has
 * access to. Asked for one site at a time, from a switch in the popup, it was a
 * feature nobody found: installed, it showed up nowhere. So Chromium's build
 * declares every https and http page like every password manager does, the
 * browser says so once at install, and the popup's "Only some sites" narrows it
 * back for anybody who wants that. The Polaris server's own origin is covered by
 * the same grant, which is also what makes the vault calls exempt from CORS.
 *
 * Firefox's build keeps asking at runtime (`src/lib/server.ts`): manifest v2
 * cannot register a script at runtime at all, so a standing grant would buy
 * nothing there.
 *
 * `activeTab` and `scripting` are what filling a form needs: the tab in front of
 * somebody, at the moment they ask for it, rather than a standing hold on every
 * tab.
 *
 * The popup and the background are one build for both browsers. WXT writes MV3
 * for Chromium and converts to what Firefox takes, so the only per-browser thing
 * here is the Firefox add-on id, which has to be stable for an unsigned build to
 * keep its storage between reloads.
 */
export default defineConfig({
    srcDir: "src",
    modules: ["@wxt-dev/module-react"],
    // The on-page launcher's stylesheet, the dashboard's own (scripts/search-styles.mjs).
    vite: () => ({ plugins: [searchStyles(), elementPicker()] }),
    hooks: {
        /**
         * The Rust core's WebAssembly binding, under `core-rs/` with the
         * manifest that names it (packages/core-rs/scripts/wasm-assets.mjs). It
         * compiles under the extension pages' policy below on manifest v3 and
         * under Firefox's default on v2. A build without it (no Rust toolchain)
         * still works, the facades answering with TypeScript; extension.yml
         * builds it first and checks the packaged copy loads.
         */
        "build:publicAssets": (_wxt, files) => {
            const assets = wasmAssets();
            if (!assets) return;
            for (const file of assets.files) files.push({ absoluteSrc: file.src, relativeDest: `core-rs/${file.name}` });
            files.push({ relativeDest: "core-rs/manifest.json", contents: `${JSON.stringify(assets.manifest)}\n` });
        }
    },
    /**
     * One name per browser, with no version in it.
     *
     * The package is loaded by hand by most of the people who have it, and an
     * unpacked extension is refreshed from the folder it was loaded from - so a
     * filename that changes every release means a new folder every release, and
     * "Load unpacked" again instead of the refresh button. A constant name lets
     * the same download replace the same file in the same place, which is the
     * whole of what updating one of these is.
     *
     * `publicDir` is relative to the project root rather than to `srcDir`, so the
     * icon below lives at `public/icon/128.png` and is copied out as-is.
     */
    zip: {
        artifactTemplate: "polaris-extension-{{browser}}.zip",
        sourcesTemplate: "polaris-extension-sources.zip"
    },
    manifest: ({ browser, manifestVersion }) => ({
        // What the browser shows about the extension, in its own language: the
        // words live in `public/_locales/<language>/messages.json`, English first.
        // Everything inside the extension speaks the account's language instead
        // (`src/lib/words.ts`); these are the few lines the browser draws itself.
        default_locale: "en",
        name: "__MSG_extName__",
        // Polaris, not "Polaris's vault". The logins are what it does today and
        // the only thing described here, but the extension is the product's
        // window in the toolbar rather than one feature of it - and a name that
        // says "vault" is one that has to be argued with every time it grows.
        description: "__MSG_extDescription__",
        // Polaris's own mark. Without this the browser draws the grey puzzle
        // piece, which is what every extension nobody has looked at looks like.
        // One file at every size: the browsers pick the nearest and scale, and a
        // 128 mark scaled down reads better than four separate crops drifting
        // apart. Sizes still have to be declared even when they share a file.
        icons: {
            16: "icon/128.png",
            32: "icon/128.png",
            48: "icon/128.png",
            128: "icon/128.png"
        },
        // `alarms` is what makes the idle lock real rather than something that only
        // happens the next time somebody opens the popup. Under manifest v3 the
        // worker is recycled and takes the key with it; a manifest v2 background
        // page is persistent and never is, so without a timer of its own an
        // unlocked vault on Firefox would stay unlocked until the browser closed.
        // `contextMenus` is Polaris's own entries in the right-click menu on a
        // box you can type into. It carries no install warning.
        // `tabGroups` keeps the tabs Polar opens in one group named Polar, so it
        // is plain which tabs it is using. Chromium only; it carries no warning.
        // `proxy` carries the VPN's traffic, and `privacy` stops WebRTC stepping
        // around it. Chromium answers the proxy's login through `webRequest` and
        // `webRequestAuthProvider`; Firefox sends the login on each request.
        // Chromium does not allow `proxy` to be requested later.
        permissions: [
            "storage",
            "activeTab",
            "scripting",
            "alarms",
            "contextMenus",
            "proxy",
            "privacy",
            // Handing Polaris Desktop on the same computer a pairing nonce
            // (`src/lib/device-pairing.ts`), so the sessions screen can show
            // this browser under that computer by proof rather than by address.
            "nativeMessaging",
            ...(browser === "firefox" ? [] : ["tabGroups", "webRequest", "webRequestAuthProvider"])
        ],
        // Filling from the keyboard, without going through the toolbar. The
        // browser owns the binding - somebody can change or remove it in its own
        // shortcuts screen - and it does nothing at all while the vault is
        // locked, because the alternative is a shortcut that silently opens a
        // password prompt somebody did not ask for.
        commands: {
            "fill-login": {
                suggested_key: { default: "Ctrl+Shift+L", mac: "Command+Shift+L" },
                description: "__MSG_commandFillLogin__"
            },
            // Polar beside the page (`src/entrypoints/sidepanel`), opened and
            // closed by the worker on both browsers, so on a Polaris tab the
            // press goes to the page's own Polar instead (`src/lib/polar-panel`).
            // Firefox's reserved sidebar command never reaches the worker, so it
            // is not used. Chromium suggests Polaris's own key for Polar, Ctrl+J
            // (Command+J on a Mac); Firefox keeps that key for its Downloads
            // window and never hands it to an extension, so there it is Alt+P.
            // A suggested key is applied when the extension is installed: an
            // install that already had Alt+P keeps it until changed in Settings.
            "open-polar": {
                suggested_key:
                    browser === "firefox"
                        ? { default: "Alt+P" }
                        : { default: "Ctrl+J", mac: "Command+J" },
                description: "__MSG_commandOpenPolar__"
            }
        },
        // Every web page on version 3 (see the top of this file), and the
        // runtime request on version 2, under the name version 2 has for it:
        // `optional_host_permissions` does not exist there and WXT does not
        // translate it, and an origin in no optional list is one
        // `permissions.request` refuses - no server could be reached at all.
        ...(manifestVersion === 3
            ? {
                  host_permissions: ["https://*/*", "http://*/*"],
                  /**
                   * Naming and disabling the extension that holds the proxy
                   * while the VPN wants it (`src/lib/vpn.ts`). Asked for from the
                   * popup's button, never at install: as a required permission it
                   * carries the "manage your extensions" warning, and Chromium
                   * disables an installed extension whose update adds one until
                   * somebody re-approves it. Firefox's build leaves it out: there
                   * the VPN never competes for one proxy setting, and
                   * `management.setEnabled` only reaches themes.
                   */
                  optional_permissions: ["management"],
                  /**
                   * WebAssembly, which a vault on Argon2id is opened through.
                   *
                   * Manifest v3 blocks it outright unless the manifest asks: the
                   * default policy is `script-src 'self'`, and under it
                   * `WebAssembly.compile` throws "Wasm code generation disallowed
                   * by embedder" the moment a master password is typed. What that
                   * reached the screen as was the vault refusing a password that
                   * opens it perfectly well on the dashboard - an account locked
                   * out of the extension with nothing to read but its own
                   * refusal, for a setting somebody chose on another screen.
                   *
                   * `wasm-unsafe-eval` is the narrow form: it permits compiling
                   * WebAssembly and nothing else. `eval` and remote script stay
                   * refused, which is the part that matters in a password
                   * manager. Manifest v2 (Firefox) allows WebAssembly under its
                   * own default policy, so its build is left alone.
                   */
                  content_security_policy: {
                      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
                  }
              }
            : { optional_permissions: ["https://*/*", "http://*/*"] }),
        /**
         * On the toolbar from the moment it is installed, on Firefox: without
         * `default_area` the button goes into the extensions panel and somebody
         * has to find it there and pin it. Read once, at the first install, and
         * remembered by add-on id, so it never moves a button somebody has
         * placed. Chromium has no such key: it pins a new extension itself from
         * version 157, and the popup shows how to pin it where it did not
         * (`src/lib/toolbar-pin.ts`). Firefox's build is manifest v2, so the
         * key is `browser_action`, which WXT fills in with the popup and keeps
         * this in; an `action` key here would be dropped.
         */
        ...(browser === "firefox"
            ? {
                  browser_action: { default_area: "navbar" as const },
                  browser_specific_settings: { gecko: { id: "vault@polaris.local" } }
              }
            : {})
    })
});
