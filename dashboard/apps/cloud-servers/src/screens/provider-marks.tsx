import { AkamaiMark, IonosMark } from "@polaris/ui/account-downloads/service-marks";
import type { ProviderId } from "../lib/providers/types";
import type { ReactNode } from "react";
import * as models from "@polaris/ui/account-downloads/model-marks";

/** Each provider's own mark, in its brand color where it has one. Linode is Akamai's now and draws Akamai's. */
const MARKS: Record<ProviderId, (className: string) => ReactNode> = {
    digitalocean: (className) => <models.DigitalOceanMark brand className={className} />,
    hetzner: (className) => <models.HetznerMark brand className={className} />,
    vultr: (className) => <models.VultrMark brand className={className} />,
    linode: (className) => <AkamaiMark className={className} />,
    aws: (className) => <models.AwsMark className={className} />,
    azure: (className) => <models.AzureMark className={className} />,
    gcp: (className) => <models.GoogleCloudMark brand className={className} />,
    ionos: (className) => <IonosMark className={className} />
};

export function ProviderMark({
    provider,
    className = "size-4"
}: {
    provider: ProviderId;
    className?: string;
}) {
    return MARKS[provider](className);
}
