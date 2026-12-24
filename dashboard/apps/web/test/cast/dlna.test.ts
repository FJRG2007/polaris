/** DLNA discovery parsing and the messages a renderer is sent. */

import { describe, expect, it } from "vitest";
import {
    clock,
    didl,
    locationOfAnswer,
    rendererFromDescription,
    searchMessage,
    seconds,
    soapBody,
    soapFields,
    transportState
} from "@/lib/cast/dlna";
import { parseActiveApp, parseApps, parseDeviceInfo } from "@/lib/cast/roku";

const DESCRIPTION = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<friendlyName>TCL 55 Living room</friendlyName><manufacturer>TCL</manufacturer><modelName>55C645</modelName><UDN>uuid:abc</UDN>
<serviceList>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/AVT/control</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/RC/control</controlURL></service>
</serviceList></device></root>`;

describe("ssdp", () => {
    it("asks for renderers, of the group or of one address", () => {
        expect(searchMessage()).toContain("ST: urn:schemas-upnp-org:device:MediaRenderer:1");
        expect(searchMessage(undefined, "10.0.0.7:1900")).toContain("HOST: 10.0.0.7:1900");
        expect(searchMessage().endsWith("\r\n\r\n")).toBe(true);
    });

    it("reads the description address out of an answer and ignores the rest", () => {
        expect(locationOfAnswer("HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nLOCATION: http://10.0.0.7:49152/desc.xml\r\nST: x\r\n\r\n")).toBe("http://10.0.0.7:49152/desc.xml");
        expect(locationOfAnswer("M-SEARCH * HTTP/1.1\r\nLOCATION: http://x/\r\n")).toBeNull();
        expect(locationOfAnswer("HTTP/1.1 200 OK\r\nLOCATION: ftp://x/\r\n")).toBeNull();
    });
});

describe("renderer description", () => {
    it("finds the control addresses as absolute URLs", () => {
        expect(rendererFromDescription(DESCRIPTION, "http://10.0.0.7:49152/desc.xml")).toEqual({
            name: "TCL 55 Living room",
            model: "55C645",
            manufacturer: "TCL",
            udn: "uuid:abc",
            transportUrl: "http://10.0.0.7:49152/AVT/control",
            volumeUrl: "http://10.0.0.7:49152/RC/control"
        });
    });

    it("is nothing without an AVTransport, or for text that is not XML", () => {
        expect(rendererFromDescription(DESCRIPTION.replace(/AVTransport:1/, "Other:1"), "http://x/")).toBeNull();
        expect(rendererFromDescription("nope", "http://x/")).toBeNull();
    });
});

describe("soap", () => {
    it("escapes what it carries, so a title cannot break out of the envelope", () => {
        const body = soapBody("urn:s", "Play", [["Title", '<a href="x">&']]);
        expect(body).toContain("&lt;a href=&quot;x&quot;&gt;&amp;");
        expect(body).not.toContain("<a href");
    });

    it("describes the item as video or audio", () => {
        expect(didl("http://x/a.mp4", "A", "video/mp4")).toContain("object.item.videoItem");
        expect(didl("http://x/a.mp3", "A", "audio/mpeg")).toContain("object.item.audioItem.musicTrack");
        expect(didl("http://x/a?b=1&c=2", "A", "video/mp4")).toContain("a?b=1&amp;c=2");
    });

    it("reads a response's fields", () => {
        const xml = '<s:Envelope xmlns:s="x"><s:Body><u:GetTransportInfoResponse xmlns:u="y"><CurrentTransportState>PLAYING</CurrentTransportState></u:GetTransportInfoResponse></s:Body></s:Envelope>';
        expect(soapFields(xml)).toEqual({ CurrentTransportState: "PLAYING" });
        expect(soapFields("garbage")).toEqual({});
    });

    it("translates positions and transport states", () => {
        expect(clock(3725)).toBe("1:02:05");
        expect(seconds("0:01:30.000")).toBe(90);
        expect(seconds("NOT_IMPLEMENTED")).toBeNull();
        expect(transportState("PAUSED_PLAYBACK")).toBe("paused");
        expect(transportState("TRANSITIONING")).toBe("buffering");
        expect(transportState("NO_MEDIA_PRESENT")).toBe("stopped");
        expect(transportState(undefined)).toBe("unknown");
    });
});

describe("roku ecp", () => {
    it("reads device info", () => {
        const info = parseDeviceInfo("<device-info><user-device-name>Den</user-device-name><model-name>C835</model-name><vendor-name>TCL</vendor-name><is-tv>true</is-tv><power-mode>Ready</power-mode></device-info>");
        expect(info).toMatchObject({ name: "Den", model: "C835", vendor: "TCL", isTv: true, power: "Ready" });
        expect(parseDeviceInfo("<html/>")).toBeNull();
    });

    it("lists apps and names the running one", () => {
        const apps = parseApps('<apps><app id="12" type="appl" version="1">Netflix</app><app id="837">YouTube</app></apps>');
        expect(apps).toEqual([{ id: "12", name: "Netflix" }, { id: "837", name: "YouTube" }]);
        expect(parseActiveApp('<active-app><app id="12">Netflix</app></active-app>')).toBe("12");
        expect(parseActiveApp("<active-app><app>Roku</app></active-app>")).toBeNull();
    });
});
