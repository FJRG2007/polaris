import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("model-groups");

export default function Page() {
    return <SettingsSectionPage id="model-groups" />;
}
