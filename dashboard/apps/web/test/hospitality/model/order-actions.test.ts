/**
 * The order screen's action bar: what each action can do with the check and
 * the item chosen on it, why it is off when it is, and that taking off a line
 * the kitchen already has is always a void (approval and log), never a delete.
 */

import { describe, expect, it } from "vitest";
import * as bar from "@polaris-app/hospitality/src/model/order-actions";

const base: bar.OrderActionState = { hasOrder: true, drafts: 0, left: 2500, paid: 0, firesSomething: false, sending: false, chosen: null };
const draft: bar.ChosenLine = { kind: "draft", setMenu: false };
const sent: bar.ChosenLine = { kind: "line", status: "sent", setMenu: false, unsent: false, onMenu: true };
const pending: bar.ChosenLine = { kind: "line", status: "pending", setMenu: false, unsent: true, onMenu: true };

describe("hospitality order action bar", () => {
    it("offers Back always, and nothing that needs a check before there is one", () => {
        const fresh = bar.orderActions({ ...base, hasOrder: false, left: 0 });
        expect(fresh.back).toBe(true);
        for (const action of ["discount", "split", "bill", "charge", "remove", "removeAll", "duplicate", "send"] as const) expect(fresh[action]).toBe(false);
        // A note for the kitchen can be written before there is a check; it travels with the first send.
        expect(fresh.notes).toBe(true);
        expect(bar.blockedReason("split", { ...base, hasOrder: false })).toBe("needsOrder");
        expect(bar.blockedReason("remove", { ...base, hasOrder: false })).toBe("chooseLine");
        expect(bar.blockedReason("removeAll", { ...base, hasOrder: false })).toBe("empty");
    });

    it("asks for new items to be sent before the bill or a split, and lets Charge send them first", () => {
        const state = { ...base, drafts: 2 };
        const can = bar.orderActions(state);
        expect([can.bill, can.split, can.charge, can.send]).toEqual([false, false, true, true]);
        expect(bar.blockedReason("charge", state)).toBeNull();
        expect(bar.blockedReason("bill", state)).toBe("sendFirst");
        // A new table's first round can be charged too: the send opens the check.
        expect(bar.orderActions({ ...state, hasOrder: false, left: 0 }).charge).toBe(true);
        // Not while that send is still going.
        expect(bar.orderActions({ ...state, sending: true }).charge).toBe(false);
        expect(bar.blockedReason("charge", { ...state, sending: true })).toBe("sendFirst");
    });

    it("sends while something would fire, and not while a send is going", () => {
        expect(bar.orderActions({ ...base, firesSomething: true }).send).toBe(true);
        expect(bar.orderActions({ ...base, drafts: 1, sending: true }).send).toBe(false);
        expect(bar.blockedReason("send", base)).toBe("nothingToSend");
    });

    it("splits and discounts only what is still to pay", () => {
        expect(bar.orderActions(base).split).toBe(true);
        expect(bar.orderActions({ ...base, left: 0 }).split).toBe(false);
        expect(bar.blockedReason("split", { ...base, left: 0 })).toBe("nothingDue");
        expect(bar.orderActions({ ...base, chosen: sent }).discount).toBe(true);
        // A draft is not on the check yet: its discount waits for the send.
        expect(bar.orderActions({ ...base, chosen: draft }).discount).toBe(false);
        expect(bar.blockedReason("discount", { ...base, chosen: draft })).toBe("sendFirst");
    });

    it("removes the chosen item: a draft at once, an unsent line straight off, a sent one as a void", () => {
        expect(bar.removeKind(null)).toBeNull();
        expect(bar.removeKind(draft)).toBe("draft");
        expect(bar.removeKind(pending)).toBe("unsent");
        expect(bar.removeKind(sent)).toBe("void");
        expect(bar.removeKind({ ...sent, status: "ready" })).toBe("void");
        expect(bar.removeKind({ ...sent, status: "void" })).toBeNull();
        expect(bar.orderActions({ ...base, chosen: sent }).remove).toBe(true);
        expect(bar.orderActions(base).remove).toBe(false);
    });

    it("says Remove for what the kitchen never saw and Void for what it has", () => {
        expect(bar.removeLabel(bar.removeKind(draft))).toBe("remove");
        expect(bar.removeLabel(bar.removeKind(pending))).toBe("remove");
        expect(bar.removeLabel(bar.removeKind(sent))).toBe("void");
        expect(bar.removeLabel(bar.removeKind({ ...sent, status: "ready" }))).toBe("void");
        expect(bar.removeLabel(null)).toBe("remove");
    });

    it("removes the new round first, then closes an untouched check or voids a fired one, never a paid one", () => {
        expect(bar.removeAllKind({ ...base, drafts: 3 }, false)).toBe("drafts");
        expect(bar.removeAllKind({ ...base, drafts: 3, paid: 500 }, false)).toBe("drafts");
        expect(bar.removeAllKind(base, true)).toBe("close");
        expect(bar.removeAllKind(base, false)).toBe("void");
        expect(bar.removeAllKind({ ...base, paid: 500 }, false)).toBeNull();
        expect(bar.removeAllKind({ ...base, hasOrder: false }, false)).toBeNull();
        expect(bar.blockedReason("removeAll", { ...base, paid: 500 })).toBe("paidAlready");
    });

    it("duplicates a draft or a line still on the menu, never a set menu or a void", () => {
        expect(bar.orderActions({ ...base, chosen: draft }).duplicate).toBe(true);
        expect(bar.orderActions({ ...base, chosen: sent }).duplicate).toBe(true);
        expect(bar.orderActions({ ...base, chosen: { ...draft, setMenu: true } }).duplicate).toBe(false);
        expect(bar.orderActions({ ...base, chosen: { ...sent, setMenu: true } }).duplicate).toBe(false);
        expect(bar.orderActions({ ...base, chosen: { ...sent, onMenu: false } }).duplicate).toBe(false);
        expect(bar.orderActions({ ...base, chosen: { ...sent, status: "void" } }).duplicate).toBe(false);
        expect(bar.blockedReason("duplicate", { ...base, chosen: { ...sent, onMenu: false } })).toBe("cannotCopy");
        expect(bar.blockedReason("duplicate", base)).toBe("chooseLine");
    });

    it("opens an item's note on one not sent yet, and the check's note with nothing chosen", () => {
        expect(bar.orderActions({ ...base, chosen: draft }).notes).toBe(true);
        expect(bar.orderActions({ ...base, chosen: sent }).notes).toBe(false);
        expect(bar.blockedReason("notes", { ...base, chosen: sent })).toBe("notesUnsent");
        expect(bar.orderActions(base).notes).toBe(true);
        expect(bar.blockedReason("notes", base)).toBeNull();
    });

    it("locks the check's note once anything on it was sent, and keeps a new item's note open", () => {
        const sentCheck = { ...base, checkSent: true };
        expect(bar.orderActions(sentCheck).notes).toBe(false);
        expect(bar.blockedReason("notes", sentCheck)).toBe("noteSent");
        expect(bar.orderActions({ ...sentCheck, drafts: 1, chosen: draft }).notes).toBe(true);
        expect(bar.blockedReason("notes", { ...sentCheck, chosen: sent })).toBe("notesUnsent");
    });

    it("gives a reason for every action that is off, and none for one that is on", () => {
        const states: bar.OrderActionState[] = [base, { ...base, hasOrder: false, left: 0 }, { ...base, drafts: 1 }, { ...base, chosen: draft }, { ...base, chosen: sent, paid: 100 }, { ...base, left: 0 }, { ...base, checkSent: true }];
        for (const state of states) {
            const can = bar.orderActions(state);
            for (const action of bar.ORDER_ACTIONS) expect(bar.blockedReason(action, state) === null).toBe(can[action]);
        }
    });
});
