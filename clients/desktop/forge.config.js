// @ts-check
/**
 * Packaging: a Squirrel installer for Windows, a .dmg and a .zip for macOS, and
 * a .deb and an AppImage for Linux.
 *
 * Unsigned unless the signing secrets are in the environment - see README.md for
 * their names. Nothing is signed with a value that is not there.
 */

const path = require("node:path");
const { FusesPlugin } = require("@electron-forge/plugin-fuses");
const { FuseV1Options, FuseVersion } = require("@electron/fuses");
const { LINUX_LAUNCHER } = require("./build/linux-launcher.cjs");
const { chmodSync, existsSync, renameSync, writeFileSync } = require("node:fs");

const ICON = path.join(__dirname, "assets", "icon");
const env = process.env;
const LINK_MIME_TYPES = ["x-scheme-handler/polaris", "x-scheme-handler/mailto"];

/** macOS: signed with a Developer ID when one is given, notarized when the Apple
 *  account is given as well. Hardened runtime is what notarization requires. */
const macSigning = env.APPLE_SIGNING_IDENTITY
    ? {
          osxSign: {
              identity: env.APPLE_SIGNING_IDENTITY,
              optionsForFile: () => ({
                  hardenedRuntime: true,
                  entitlements: path.join(__dirname, "entitlements.plist")
              })
          },
          ...(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID
              ? {
                    osxNotarize: {
                        appleId: env.APPLE_ID,
                        appleIdPassword: env.APPLE_APP_SPECIFIC_PASSWORD,
                        teamId: env.APPLE_TEAM_ID
                    }
                }
              : {})
      }
    : {};

/** Windows: the executable and the installer, signed with a code-signing
 *  certificate file when one is given. */
const windowsCertificate =
    env.WINDOWS_CERTIFICATE_FILE && existsSync(env.WINDOWS_CERTIFICATE_FILE)
        ? { certificateFile: env.WINDOWS_CERTIFICATE_FILE, certificatePassword: env.WINDOWS_CERTIFICATE_PASSWORD ?? "" }
        : null;

module.exports = {
    packagerConfig: {
        name: "Polaris",
        executableName: "polaris",
        appBundleId: "io.github.fjrg2007.polaris",
        // macOS reads the links an app answers from its bundle, Linux from the
        // desktop entries below (LINK_MIME_TYPES); Windows registers them itself.
        // mailto makes Polaris one of the mail apps offered; Windows' list is
        // written at runtime (src/main/mail-handler.ts).
        protocols: [
            { name: "Polaris", schemes: ["polaris"] },
            { name: "Mail link", schemes: ["mailto"] }
        ],
        appCategoryType: "public.app-category.developer-tools",
        // macOS asks before a call reaches the microphone or camera, and
        // before a device plugin taps an app's audio to set its volume (the
        // Stream 100's knobs, macOS 14.2+), and shows these words when it does.
        extendInfo: {
            NSMicrophoneUsageDescription: "Polaris uses the microphone for calls in Chat.",
            NSCameraUsageDescription: "Polaris uses the camera for video calls in Chat.",
            NSAudioCaptureUsageDescription: "Polaris sets the volume of each app from your controller's knobs.",
            NSAppleEventsUsageDescription: "Polaris shows the song Spotify is playing on your profile."
        },
        icon: ICON,
        // Native binaries cannot be loaded from inside the archive: node-pty's,
        // and the Rust core's binding (dist/native, build/bundle.mjs), which loads
        // from app.asar.unpacked/dist/native (build/core-rs-smoke.mjs checks it).
        asar: { unpack: "{**/node_modules/node-pty/**,**/dist/native/*.node}" },
        // The VPN service, built by CI (vpn-helper/stage.mjs). A package made
        // without it still runs: only connecting the VPN says it cannot.
        // The browser extension's native messaging host, built by CI
        // (native-host/build.sh) and found at resources/native-host. A package
        // made without it still runs: only pairing with the extension is off.
        extraResource: [
            // macOS: Polar's helper for using the computer (computer-helper/build.sh).
            path.join(__dirname, "computer-helper", "stage", "computer-helper"),
            path.join(__dirname, "vpn-helper", "stage", "vpn-helper"),
            path.join(__dirname, "native-host", "stage", "native-host")
        ].filter((folder) => existsSync(folder)),
        // The main process and preloads are bundled into dist/ (build/bundle.mjs),
        // so the app needs no node_modules: ship dist/ and package.json, plus
        // node-pty, the one native module (the runner's terminals), which
        // cannot be bundled.
        prune: false,
        ignore: (/** @type {string} */ file) => {
            if (!file) return false;
            const relative = file.replace(/^[\\/]/, "").replaceAll("\\", "/");
            if (relative === "node_modules" || relative === "node_modules/node-pty") return false;
            if (relative.startsWith("node_modules/node-pty/"))
                return !/^node_modules\/node-pty\/(package\.json$|lib(\/|$)|prebuilds(\/|$)|build(\/|$))/.test(relative) || relative.endsWith(".pdb");
            return !(relative === "package.json" || relative === "dist" || relative.startsWith("dist/"));
        },
        ...(windowsCertificate ? { windowsSign: windowsCertificate } : {}),
        ...macSigning
    },
    hooks: {
        /** Linux: the executable is replaced by the launcher (build/linux-launcher.cjs),
         *  which decides whether Chromium's sandbox can start on this system. */
        postPackage: async (_config, options) => {
            if (options.platform !== "linux") return;
            for (const out of options.outputPaths) {
                const exe = path.join(out, "polaris");
                if (!existsSync(exe)) continue;
                renameSync(exe, path.join(out, "polaris.bin"));
                writeFileSync(exe, LINUX_LAUNCHER);
                chmodSync(exe, 0o755);
            }
        }
    },
    plugins: [
        // Switches compiled into the Electron binary: it cannot be run as plain
        // Node or be handed Node options or an inspector from outside, and it
        // loads only the app.asar it shipped with, checked against the digest
        // packaged into it (Windows and macOS).
        new FusesPlugin({
            version: FuseVersion.V1,
            [FuseV1Options.RunAsNode]: false,
            [FuseV1Options.EnableCookieEncryption]: true,
            [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
            [FuseV1Options.EnableNodeCliInspectArguments]: false,
            [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
            [FuseV1Options.OnlyLoadAppFromAsar]: true
        })
    ],
    makers: [
        {
            name: "@electron-forge/maker-squirrel",
            platforms: ["win32"],
            config: {
                // Not "polaris": Squirrel owns %LOCALAPPDATA%\\<name>, wiping it on install,
                // and the extension, Stream Deck and CLI installers keep their files
                // in %LOCALAPPDATA%\\Polaris.
                name: "polaris-desktop",
                setupExe: "Polaris-Setup.exe",
                setupIcon: `${ICON}.ico`,
                ...(windowsCertificate ?? {})
            }
        },
        {
            name: "@electron-forge/maker-dmg",
            platforms: ["darwin"],
            // No name: forge then names it Polaris-<version>-<arch>.dmg, so the
            // arm64 and x64 images can sit in one release.
            config: { icon: `${ICON}.icns` }
        },
        {
            name: "@electron-forge/maker-zip",
            platforms: ["darwin"]
        },
        {
            name: "@electron-forge/maker-deb",
            platforms: ["linux"],
            config: {
                options: {
                    name: "polaris-desktop",
                    productName: "Polaris",
                    bin: "polaris",
                    icon: `${ICON}.png`,
                    categories: ["Development", "Utility"],
                    mimeType: LINK_MIME_TYPES,
                    // Takes back the browser manifests for the extension's native host.
                    scripts: { postrm: path.join(__dirname, "build", "deb-postrm.sh") }
                }
            }
        },
        {
            name: "@reforged/maker-appimage",
            platforms: ["linux"],
            config: {
                options: {
                    bin: "polaris",
                    icon: `${ICON}.png`,
                    categories: ["Development", "Utility"],
                    mimeType: LINK_MIME_TYPES,
                    // A runtime downloaded and checked against its digest by the
                    // workflow; without one the maker fetches the moving
                    // "continuous" build, which is fine for a local try only.
                    ...(env.APPIMAGE_RUNTIME ? { runtime: env.APPIMAGE_RUNTIME } : {})
                }
            }
        }
    ]
};
