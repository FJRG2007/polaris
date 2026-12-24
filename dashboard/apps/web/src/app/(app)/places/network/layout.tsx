import type { ReactNode } from "react";
import { Messages } from "@/components/i18n/messages";

/** The home automation network is the Router app's, shown where the house is run. */
export default function HomeNetworkLayout({ children }: { children: ReactNode }) {
    return <Messages namespaces={["router"]}>{children}</Messages>;
}
