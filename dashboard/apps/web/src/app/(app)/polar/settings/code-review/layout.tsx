import type { ReactNode } from "react";
import { CodeReviewNav } from "./code-review-nav";
import { sectionMetadata } from "../section-page";
import { Messages } from "@/components/i18n/messages";

export const generateMetadata = () => sectionMetadata("code-review");

/** Code review's pages: its repositories, what ran, the coordinated work and
 *  what every repository inherits. They draw their words from the agents
 *  namespace. */
export default function CodeReviewLayout({ children }: { children: ReactNode }) {
    return (
        <Messages namespaces={["agents", "deployConfig", "admin", "polar", "components"]}>
            <CodeReviewNav />
            {children}
        </Messages>
    );
}
