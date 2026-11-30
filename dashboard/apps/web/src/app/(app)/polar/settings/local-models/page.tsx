import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("local-models");

export default function Page() {
    return <SettingsSectionPage id="local-models" />;
}
