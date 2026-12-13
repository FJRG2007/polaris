import { cn } from "@polaris/ui";
import { Router } from "lucide-react";
import { GoogleMark, TpLinkMark } from "@/components/brand-icons";
import type { RouterBrand } from "@/lib/router-guide";
import type { ComponentType, SVGProps } from "react";
import * as marks from "@/components/service-marks";

/**
 * Each router brand's own mark, beside its name in the router pickers. Livebox is
 * Orange's, Google Wifi is Google's and UniFi is Ubiquiti's, so those draw their
 * maker's mark. A brand with no official mark to source draws the plain router.
 */
const MARKS: Partial<Record<RouterBrand, ComponentType<SVGProps<SVGSVGElement>>>> = {
    huawei: marks.HuaweiMark,
    tplink: TpLinkMark,
    asus: marks.AsusMark,
    fritzbox: marks.FritzMark,
    netgear: marks.NetgearMark,
    mikrotik: marks.MikroTikMark,
    unifi: marks.UbiquitiMark,
    openwrt: marks.OpenWrtMark,
    movistar: marks.MovistarMark,
    livebox: marks.OrangeMark,
    vodafone: marks.VodafoneMark,
    nokia: marks.NokiaMark,
    xiaomi: marks.XiaomiMark,
    linksys: marks.LinksysMark,
    googlewifi: GoogleMark
};

export function RouterBrandMark({
    brand,
    className = "size-4"
}: {
    brand: RouterBrand;
    className?: string;
}) {
    const Mark = MARKS[brand];
    return Mark ? (
        <Mark className={className} />
    ) : (
        <Router className={cn(className, "text-muted-foreground")} />
    );
}
