import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("marketplace");

export default function Page() {
    return <SettingsSectionPage id="marketplace" />;
}
