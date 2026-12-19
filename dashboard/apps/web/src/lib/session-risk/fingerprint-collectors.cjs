/*
 * The browser-side fingerprint collectors, with no dependency of any kind.
 *
 * One source for two readers. Polaris's own sign-in reads these parts for its
 * session risk score (`client.ts` here), and the analytics tracker reads the same
 * ones for a site's visitor id (served as `/polaris-fingerprint.js`, a byte-for-byte
 * copy of this file, kept in step by `scripts/sync-fingerprint.mjs` and a test).
 * Writing them twice would let the two drift apart, and a visitor id that stops
 * matching what the sign-in sees is the kind of bug nobody notices.
 *
 * Every part is read, digested with SHA-256 here, and only the digest leaves the
 * page. The server keys each digest again (HMAC) before anything is stored.
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === "object" && module && module.exports) module.exports = api;
    else root.PolarisFingerprint = api;
})(typeof self !== "undefined" ? self : this, function () {
    "use strict";

    var FONTS = [
        "Arial",
        "Calibri",
        "Cambria",
        "Consolas",
        "Courier New",
        "Georgia",
        "Helvetica",
        "Menlo",
        "Monaco",
        "Roboto",
        "Segoe UI",
        "SF Pro Text",
        "Tahoma",
        "Times New Roman",
        "Ubuntu",
        "Verdana"
    ];

    /** Whether WebCrypto is there to digest with. */
    function secure() {
        return typeof window !== "undefined" && window.isSecureContext === true && Boolean(globalThis.crypto && globalThis.crypto.subtle);
    }

    function toBase64Url(buffer) {
        var bytes = new Uint8Array(buffer);
        var binary = "";
        for (var index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
        return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    /** SHA-256, base64url. Outside a secure context there is no WebCrypto, and the value is cut instead. */
    function digest(value) {
        if (!secure()) return Promise.resolve(String(value).slice(0, 512));
        return crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)).then(toBase64Url);
    }

    function canvasPart() {
        var canvas = document.createElement("canvas");
        canvas.width = 220;
        canvas.height = 30;
        var context = canvas.getContext("2d");
        if (!context) return "";
        context.textBaseline = "top";
        context.font = "14px Arial";
        context.fillStyle = "#f60";
        context.fillRect(100, 1, 62, 20);
        context.fillStyle = "#069";
        context.fillText("Polaris session check", 2, 15);
        return canvas.toDataURL();
    }

    function webglPart() {
        var canvas = document.createElement("canvas");
        var gl = canvas.getContext("webgl");
        if (!gl) return "";
        var info = gl.getExtension("WEBGL_debug_renderer_info");
        var vendor = info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
        var renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        return `${String(vendor)}|${String(renderer)}`;
    }

    function fontsPart() {
        var canvas = document.createElement("canvas");
        var context = canvas.getContext("2d");
        if (!context) return "";
        var sample = "mmmmmmmmmmlli10OO";
        var width = function (font) {
            context.font = `16px ${font}`;
            return context.measureText(sample).width;
        };
        var base = width("monospace");
        return FONTS.filter(function (font) {
            return width(`"${font}", monospace`) !== base;
        }).join(",");
    }

    function hintsPart() {
        var data = navigator.userAgentData;
        return data ? `${data.platform || ""}|${data.mobile ? 1 : 0}` : "";
    }

    function screenPart() {
        return `${screen.width}x${screen.height}x${screen.colorDepth}@${window.devicePixelRatio}`;
    }

    function timezonePart() {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    }

    /**
     * The parts a visitor id is made of, in a fixed order. The first six are the
     * parts the sign-in reads; the rest are the hardware ones that hold still
     * across browsers on one machine.
     */
    var VISITOR_PARTS = [
        ["canvas", canvasPart],
        ["webgl", webglPart],
        ["fonts", fontsPart],
        ["screen", screenPart],
        ["timezone", timezonePart],
        ["hints", hintsPart],
        [
            "cores",
            function () {
                return navigator.hardwareConcurrency ? String(navigator.hardwareConcurrency) : "";
            }
        ],
        [
            "memory",
            function () {
                return navigator.deviceMemory ? String(navigator.deviceMemory) : "";
            }
        ],
        [
            "touch",
            function () {
                return String(navigator.maxTouchPoints || 0);
            }
        ]
    ];

    /**
     * The visitor id's raw material: each part digested, joined by dots, `-` for a
     * part the browser would not give. Null outside a secure context, where there
     * is no WebCrypto to digest with and a raw value would have to leave instead.
     */
    function collectVisitor() {
        if (!secure()) return Promise.resolve(null);
        return Promise.all(
            VISITOR_PARTS.map(function (part) {
                try {
                    var value = part[1]();
                    return value ? digest(value) : "-";
                } catch (error) {
                    return "-";
                }
            })
        ).then(function (digests) {
            return digests.join(".");
        });
    }

    return {
        FONTS: FONTS,
        secure: secure,
        digest: digest,
        canvasPart: canvasPart,
        webglPart: webglPart,
        fontsPart: fontsPart,
        hintsPart: hintsPart,
        screenPart: screenPart,
        timezonePart: timezonePart,
        collectVisitor: collectVisitor
    };
});
