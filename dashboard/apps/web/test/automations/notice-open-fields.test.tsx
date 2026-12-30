// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/i18n/use-nav-label", () => ({ useNavLabel: () => (label: string) => label }));
vi.mock("@/app/(app)/automations/actions", () => ({
    noticePagesAction: vi.fn(),
    noticeRecordsAction: vi.fn()
}));
vi.mock("@/components/paged-picker", () => ({ PagedPicker: () => <div>record-picker</div> }));

const { NoticeOpenFields } = await import("@/components/automations/notice-open-fields");

afterEach(cleanup);

describe("the When tapped, open field", () => {
    it("starts on the automation with no picker", () => {
        render(<NoticeOpenFields value={undefined} onChange={() => undefined} />);
        expect(screen.getByText("delivery.open.label")).toBeTruthy();
        expect(screen.getByText("delivery.open.automation")).toBeTruthy();
        expect(screen.queryByText("record-picker")).toBeNull();
    });

    it("shows the picker of the record a step already names", () => {
        render(
            <NoticeOpenFields
                value={{ kind: "record", app: "home", type: "device", id: "01890000-0000-7000-8000-000000000001" }}
                onChange={() => undefined}
            />
        );
        expect(screen.getByText("record-picker")).toBeTruthy();
    });
});
