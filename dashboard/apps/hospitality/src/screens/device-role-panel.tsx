"use client";
/**
 * "This device" in a linked device's View menu: its role, who is serving on
 * it, and the way to change the role. Changing it takes a manager's PIN typed
 * here, since nobody is signed in on the device itself.
 */
import { useState } from "react";
import { Button, Input, Select, useToast } from "@polaris/ui";
import { unwrap, useHospitalityT } from "./i18n";
import { HINT, TOUCH } from "./touch";
import { setOwnDeviceRoleAction } from "../actions/devices";
import { DEVICE_ROLES, type DeviceRole } from "../model/device-roles";
import type { StaffMode } from "../model/staff-mode";

const STAFFED = new Set<DeviceRole>(["handheld", "pos"]);

export function DeviceRolePanel(props: { role: DeviceRole; staffMode: StaffMode; customerScreen: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [role, setRole] = useState<DeviceRole>(props.role);
    const [pin, setPin] = useState("");
    const [pending, setPending] = useState(false);
    const options = DEVICE_ROLES.filter((r) => r !== "customer" || props.customerScreen || r === props.role).map((r) => ({ value: r, label: t(`devices.roles.${r}`) }));
    const ready = role !== props.role && /^\d{4,8}$/.test(pin) && !pending;
    const change = () => {
        if (!ready) return;
        setPending(true);
        unwrap(() => setOwnDeviceRoleAction({ role, pin }), t("errors.saveFailed"))
            .then(() => window.location.reload())
            .catch((caught: Error) => {
                setPin("");
                setPending(false);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };
    return (
        <section className="flex flex-col gap-2" aria-label={t("devices.thisDevice")}>
            <h3 className="text-sm font-semibold">{t("devices.thisDevice")}</h3>
            <p className="text-sm">{t("devices.thisRole", { role: t(`devices.roles.${props.role}`) })}</p>
            {STAFFED.has(props.role) ? <p className={HINT}>{t("devices.staffMode", { mode: t(`staff.modes.${props.staffMode}`) })}</p> : null}
            <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); change(); }}>
                <Select aria-label={t("devices.role")} value={role} onValueChange={(v) => setRole(v as DeviceRole)} options={options} />
                {role !== props.role ? (
                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("approval.pin")} *</span>
                        <Input type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} aria-required />
                    </label>
                ) : null}
                <Button type="submit" className={TOUCH} disabled={!ready} aria-disabled={!ready}>{t("devices.changeRole")}</Button>
            </form>
        </section>
    );
}
