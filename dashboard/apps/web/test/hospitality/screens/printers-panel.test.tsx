// @vitest-environment jsdom
/**
 * The printers panel as the owner uses it: add a network printer by typing or
 * by searching the network, add one plugged into this device from the
 * browser's chooser, fall back to the print dialog, change a saved printer,
 * print a test page - and a way this browser cannot reach says why instead of
 * offering a Save that cannot work.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const P1 = "0196f1d2-0000-7000-8000-0000000000b1";
const P2 = "0196f1d2-0000-7000-8000-0000000000b2";

const state = vi.hoisted(() => ({
    printers: [] as Record<string, unknown>[],
    env: { secure: true, appleMobile: false } as Record<string, unknown>,
    toasts: [] as { title: string }[]
}));
const actions = vi.hoisted(() => ({
    readPrintingAction: vi.fn(async () => ({ ok: true, printers: state.printers, till: null, stations: {}, stationNames: ["kitchen", "bar"], backup: {} })),
    addPrinterAction: vi.fn(async (input: Record<string, unknown>) => ({ ok: true, printer: { ...input, id: P2, problem: null } })),
    updatePrinterAction: vi.fn(async (input: Record<string, unknown>) => ({ ok: true, printer: { ...input, id: input.printerId, problem: null } })),
    removePrinterAction: vi.fn(async () => ({ ok: true, removed: true })),
    setTillPrinterAction: vi.fn(async (input: { printerId: string | null }) => ({ ok: true, till: input.printerId })),
    setStationPrinterAction: vi.fn(async () => ({ ok: true })),
    setBackupPrinterAction: vi.fn(async () => ({ ok: true })),
    printTestPageAction: vi.fn(async () => ({ ok: true, printed: "printed" })),
    discoverPrintersAction: vi.fn(async () => ({ ok: true, found: [{ address: "192.168.1.77", model: "TM-T20II" }] }))
}));

const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join("|")}` : key);
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => t,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/actions/till", () => actions);
vi.mock("@polaris-app/hospitality/src/device-print/send", async (load) => ({
    ...(await load<object>()),
    browserEnvironment: () => state.env
}));
vi.mock("@polaris/ui", async (load) => ({
    ...(await load<object>()),
    useToast: () => ({ show: (toast: { title: string }) => void state.toasts.push(toast) }),
    Select: (props: { value: string; onValueChange: (v: string) => void; options: Array<{ value: string; label: string }> }) => (
        <select value={props.value} onChange={(e) => props.onValueChange(e.target.value)}>
            {props.options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    )
}));

// This device's own storage, the same in every test environment.
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, String(value)),
    removeItem: (key: string) => void stored.delete(key),
    clear: () => stored.clear()
});

const { PrintersPanel } = await import("@polaris-app/hospitality/src/screens/printers-panel");
const { readPairings } = await import("@polaris-app/hospitality/src/device-print/pairings");

const NETWORK = { id: P1, name: "Barra", transport: "lan", address: "192.168.1.50", paper: "80", commandSet: "escpos", codepage: "cp858", cutter: true, holder: null, deviceLabel: null, problem: null };

beforeEach(() => {
    state.printers = [NETWORK];
    state.env = { secure: true, appleMobile: false };
    state.toasts = [];
    localStorage.clear();
    for (const action of Object.values(actions)) action.mockClear();
});
afterEach(cleanup);

const combo = (name: string) => screen.getByRole("combobox", { name: new RegExp(name.replace(/\./g, "\\.")) }) as HTMLSelectElement;

async function openAdd() {
    const user = userEvent.setup();
    render(<PrintersPanel venueId={VENUE} />);
    await screen.findByRole("button", { name: "print.test.button:Barra" });
    await user.click(screen.getByRole("button", { name: /print\.printers\.add/ }));
    return user;
}

describe("the printers panel", () => {
    it("adds a network printer by its address, with the language, characters and cutter it was given", async () => {
        const user = await openAdd();
        await user.type(screen.getByRole("textbox", { name: /print\.printers\.name/ }), "Cocina");
        await user.type(screen.getByPlaceholderText("192.168.1.50"), " 192.168.1.60 ");
        await user.selectOptions(combo("print.printers.language"), "star");
        await user.selectOptions(combo("print.printers.codepage"), "cp1252");
        await user.click(screen.getByRole("switch", { name: "print.printers.cutter" }));
        await user.click(screen.getByRole("button", { name: "print.printers.save" }));
        await waitFor(() => expect(actions.addPrinterAction).toHaveBeenCalledOnce());
        expect(actions.addPrinterAction.mock.calls[0]![0]).toMatchObject({
            venueId: VENUE,
            name: "Cocina",
            transport: "lan",
            address: "192.168.1.60",
            commandSet: "star",
            codepage: "cp1252",
            cutter: false,
            holder: null
        });
        expect(state.toasts.at(-1)?.title).toBe("print.printers.savedTest");
    });

    it("keeps Save off until the address is one on the local network", async () => {
        const user = await openAdd();
        await user.type(screen.getByRole("textbox", { name: /print\.printers\.name/ }), "Cocina");
        await user.type(screen.getByPlaceholderText("192.168.1.50"), "8.8.8.8");
        expect(screen.getByRole("button", { name: "print.printers.save" }).getAttribute("aria-disabled")).toBe("true");
        expect(screen.getByText("print.printers.addressInvalid")).toBeTruthy();
    });

    it("finds a printer on the network and fills its address and model in one tap", async () => {
        const user = await openAdd();
        await user.click(screen.getByRole("button", { name: /print\.connect\.search/ }));
        await user.click(await screen.findByRole("button", { name: "print.connect.found:TM-T20II|192.168.1.77" }));
        expect((screen.getByPlaceholderText("192.168.1.50") as HTMLInputElement).value).toBe("192.168.1.77");
        expect((screen.getByRole("textbox", { name: /print\.printers\.name/ }) as HTMLInputElement).value).toBe("TM-T20II");
    });

    it("says when the search found nothing", async () => {
        actions.discoverPrintersAction.mockResolvedValueOnce({ ok: true, found: [] });
        const user = await openAdd();
        await user.click(screen.getByRole("button", { name: /print\.connect\.search/ }));
        expect(await screen.findByText("print.connect.noneFound")).toBeTruthy();
    });

    it("says why USB is not offered in a browser without it, and offers no Save", async () => {
        const user = await openAdd();
        await user.type(screen.getByRole("textbox", { name: /print\.printers\.name/ }), "Caja");
        await user.selectOptions(combo("print.printers.connection"), "usb");
        expect(screen.getByText("print.connect.browser")).toBeTruthy();
        expect(screen.queryByRole("button", { name: /print\.connect\.choose/ })).toBeNull();
        expect(screen.getByRole("button", { name: "print.printers.save" }).getAttribute("aria-disabled")).toBe("true");
    });

    it("says an iPad needs the print dialog or a network printer for Bluetooth", async () => {
        state.env = { secure: true, appleMobile: true };
        const user = await openAdd();
        await user.selectOptions(combo("print.printers.connection"), "bluetooth");
        expect(screen.getByText("print.connect.apple")).toBeTruthy();
    });

    it("adds a USB printer picked from the browser's chooser, keeps it on this device and guesses its paper", async () => {
        const device = { vendorId: 0x0416, productId: 0x5011, serialNumber: "SN1", productName: "POS-58", manufacturerName: "Xprinter" };
        state.env = { secure: true, appleMobile: false, usb: { getDevices: async () => [], requestDevice: vi.fn(async () => device) } };
        const user = await openAdd();
        await user.selectOptions(combo("print.printers.connection"), "usb");
        expect(screen.getByRole("button", { name: "print.printers.save" }).getAttribute("aria-disabled")).toBe("true");
        await user.click(screen.getByRole("button", { name: /print\.connect\.choose/ }));
        expect(await screen.findByText("print.connect.chosen:USB Xprinter POS-58")).toBeTruthy();
        await user.click(screen.getByRole("button", { name: "print.printers.save" }));
        await waitFor(() => expect(actions.addPrinterAction).toHaveBeenCalledOnce());
        const sent = actions.addPrinterAction.mock.calls[0]![0];
        expect(sent).toMatchObject({ transport: "usb", name: "USB Xprinter POS-58", paper: "58", commandSet: "escpos", deviceLabel: "USB Xprinter POS-58" });
        expect(sent.holder).toMatch(/^[0-9a-f]{32}$/);
        await waitFor(() => expect(readPairings()[P2]).toEqual({ transport: "usb", vendorId: 0x0416, productId: 0x5011, serialNumber: "SN1" }));
    });

    it("adds the print dialog as a page printer on this device", async () => {
        const user = await openAdd();
        await user.type(screen.getByRole("textbox", { name: /print\.printers\.name/ }), "iPad");
        await user.selectOptions(combo("print.printers.connection"), "system");
        expect(screen.queryByRole("combobox", { name: /print\.printers\.codepage/ })).toBeNull();
        await user.click(screen.getByRole("button", { name: "print.printers.save" }));
        await waitFor(() => expect(actions.addPrinterAction).toHaveBeenCalledOnce());
        expect(actions.addPrinterAction.mock.calls[0]![0]).toMatchObject({ transport: "system", commandSet: "page" });
        await waitFor(() => expect(readPairings()[P2]).toEqual({ transport: "system" }));
    });

    it("lists the computer's printers in the desktop app and saves the one chosen", async () => {
        const desktop = { list: vi.fn(async () => [{ name: "XP-80C", isDefault: true }]), raw: vi.fn(), page: vi.fn() };
        state.env = { secure: true, appleMobile: false, desktop };
        const user = await openAdd();
        await user.selectOptions(combo("print.printers.connection"), "desktop");
        await waitFor(() => expect(combo("print.connect.osPrinter")).toBeTruthy());
        await user.selectOptions(combo("print.connect.osPrinter"), "XP-80C");
        await user.click(screen.getByRole("button", { name: "print.printers.save" }));
        await waitFor(() => expect(actions.addPrinterAction).toHaveBeenCalledOnce());
        expect(actions.addPrinterAction.mock.calls[0]![0]).toMatchObject({ transport: "desktop", name: "XP-80C", deviceLabel: "XP-80C" });
        await waitFor(() => expect(readPairings()[P2]).toEqual({ transport: "desktop", osPrinter: "XP-80C" }));
    });

    it("changes a saved printer in place", async () => {
        const user = userEvent.setup();
        render(<PrintersPanel venueId={VENUE} />);
        await user.click(await screen.findByRole("button", { name: "print.printers.edit:Barra" }));
        const name = screen.getByRole("textbox", { name: /print\.printers\.name/ }) as HTMLInputElement;
        expect(name.value).toBe("Barra");
        expect((screen.getByPlaceholderText("192.168.1.50") as HTMLInputElement).value).toBe("192.168.1.50");
        await user.selectOptions(combo("print.printers.paper"), "58");
        await user.click(screen.getByRole("button", { name: "print.printers.save" }));
        await waitFor(() => expect(actions.updatePrinterAction).toHaveBeenCalledOnce());
        expect(actions.updatePrinterAction.mock.calls[0]![0]).toMatchObject({ printerId: P1, name: "Barra", paper: "58", address: "192.168.1.50" });
        expect(actions.addPrinterAction).not.toHaveBeenCalled();
    });

    it("prints a test page and says it was sent", async () => {
        const user = userEvent.setup();
        render(<PrintersPanel venueId={VENUE} />);
        await user.click(await screen.findByRole("button", { name: "print.test.button:Barra" }));
        await waitFor(() => expect(actions.printTestPageAction).toHaveBeenCalledWith({ venueId: VENUE, printerId: P1 }));
        await waitFor(() => expect(state.toasts.at(-1)?.title).toBe("print.test.sent"));
    });

    it("says which device a plugged-in printer is on", async () => {
        state.printers = [{ ...NETWORK, transport: "usb", address: "", holder: "someone-elses-device", deviceLabel: "USB POS-80" }];
        render(<PrintersPanel venueId={VENUE} />);
        expect(await screen.findByText(/print\.transports\.usb - USB POS-80 - print\.printers\.otherDevice/)).toBeTruthy();
    });
});
