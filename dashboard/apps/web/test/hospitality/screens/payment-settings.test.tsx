// @vitest-environment jsdom
/**
 * The venue's ways to pay in its settings: a preset is one tap and comes with
 * its rules, a typed name may not repeat one already offered, a saved tender
 * is only ever stopped (old payments still name it) while one added and
 * stopped before saving simply goes, and the tip percentages say when they
 * cannot be used.
 */

import { vi } from "vitest";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { Tender } from "@polaris-app/hospitality/src/model/tenders";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, string>) => (values?.name ? `${key}:${values.name}` : key)
}));

const { TendersEditor, TipsEditor } = await import("@polaris-app/hospitality/src/screens/payment-settings");

const SAVED: Tender = { id: "0196f1d2-0000-7000-8000-0000000000a1", name: "Gift card", inDrawer: false, change: false, refundSameWay: true, archived: false };

let latest: Tender[] = [];
function Harness(props: { start: Tender[] }) {
    const [value, setValue] = useState(props.start);
    latest = value;
    return <TendersEditor value={value} saved={new Set(props.start.map((x) => x.id))} onChange={setValue} />;
}

afterEach(cleanup);

describe("venue tenders editor", () => {
    it("adds a preset with its rules once, and never a second with the same name", () => {
        render(<Harness start={[]} />);
        fireEvent.click(screen.getByRole("button", { name: "Ticket Restaurant" }));
        expect(latest).toEqual([expect.objectContaining({ name: "Ticket Restaurant", inDrawer: true, change: false, refundSameWay: true, archived: false })]);
        expect((screen.getByRole("button", { name: "Ticket Restaurant" }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(screen.getByLabelText("tenders.new"), { target: { value: " ticket restaurant " } });
        expect(screen.getByText("tenders.duplicate")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /tenders.add/ }));
        expect(latest).toHaveLength(1);
        fireEvent.change(screen.getByLabelText("tenders.new"), { target: { value: "Bono" } });
        fireEvent.keyDown(screen.getByLabelText("tenders.new"), { key: "Enter" });
        expect(latest.map((x) => x.name)).toEqual(["Ticket Restaurant", "Bono"]);
    });

    it("stops a saved tender and offers it again; one never saved goes", () => {
        render(<Harness start={[SAVED]} />);
        fireEvent.click(screen.getByRole("button", { name: "tenders.archive:Gift card" }));
        expect(latest).toEqual([{ ...SAVED, archived: true }]);
        expect(screen.getByText("tenders.archived")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "tenders.restore:Gift card" }));
        expect(latest).toEqual([SAVED]);
        fireEvent.click(screen.getByRole("button", { name: "Edenred" }));
        fireEvent.click(screen.getByRole("button", { name: "tenders.archive:Edenred" }));
        expect(latest).toEqual([SAVED]);
    });

    it("switches a rule from its row", () => {
        render(<Harness start={[SAVED]} />);
        fireEvent.click(screen.getByRole("switch", { name: "Gift card: tenders.inDrawer" }));
        expect(latest[0]?.inDrawer).toBe(true);
    });
});

describe("venue tips editor", () => {
    it("shows the percentages only with tips on, and says when they cannot be used", () => {
        const { rerender } = render(<TipsEditor enabled={false} percents="5, 10" valid onEnabled={() => undefined} onPercents={() => undefined} />);
        expect(screen.queryByText("tips.percentsHint")).toBeNull();
        rerender(<TipsEditor enabled percents="5, 99" valid={false} onEnabled={() => undefined} onPercents={() => undefined} />);
        expect(screen.getByText("tips.badPercents")).toBeTruthy();
    });
});

describe("venue tip pool editor", () => {
    it("asks for points only when they are used, and blocks a save while one cannot be read", async () => {
        const { TipPoolEditor } = await import("@polaris-app/hospitality/src/screens/payment-settings");
        const { DEFAULT_TIP_POOL } = await import("@polaris-app/hospitality/src/model/tip-pool");
        const seen: unknown[] = [];
        render(<TipPoolEditor value={{ ...DEFAULT_TIP_POOL, mode: "points" }} onChange={(value) => seen.push(value)} />);
        expect(screen.getByText("tipPool.hints.points")).toBeTruthy();
        const kitchen = screen.getByLabelText(/tipPool.roles.kitchen/) as HTMLInputElement;
        expect(kitchen.value).toBe("0.5");
        fireEvent.change(kitchen, { target: { value: "0,75" } });
        expect(seen.at(-1)).toMatchObject({ mode: "points", points: { kitchen: 0.75, waiter: 1 } });
        fireEvent.change(kitchen, { target: { value: "12" } });
        expect(seen.at(-1)).toBeNull();
        expect(screen.getByText("tipPool.badPoints")).toBeTruthy();
    });

    it("hides the points for any other rule", async () => {
        const { TipPoolEditor } = await import("@polaris-app/hospitality/src/screens/payment-settings");
        const { DEFAULT_TIP_POOL } = await import("@polaris-app/hospitality/src/model/tip-pool");
        render(<TipPoolEditor value={DEFAULT_TIP_POOL} onChange={() => undefined} />);
        expect(screen.getByText("tipPool.hints.none")).toBeTruthy();
        expect(screen.queryByLabelText(/tipPool.roles.kitchen/)).toBeNull();
    });
});
