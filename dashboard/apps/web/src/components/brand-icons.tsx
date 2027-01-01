/** Moved to @polaris/ui so the public site draws the same thing. */

import type { SVGProps } from "react";
import { mark } from "@polaris/ui/account-downloads/brand-icons";

export * from "@polaris/ui/account-downloads/brand-icons";

export function CircleCiMark(props: SVGProps<SVGSVGElement>) {
    // From Simple Icons, left in currentColor so it follows the theme.
    return (
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" {...mark(props)}>
            <path
                fill="currentColor"
                d="M8.963 12c0-1.584 1.284-2.855 2.855-2.855 1.572 0 2.856 1.284 2.856 2.855 0 1.572-1.284 2.856-2.856 2.856-1.57 0-2.855-1.284-2.855-2.856zm2.855-12C6.215 0 1.522 3.84.19 9.025c-.01.036-.01.07-.01.12 0 .313.252.576.575.576H5.59c.23 0 .433-.13.517-.333.997-2.16 3.18-3.672 5.712-3.672 3.466 0 6.286 2.82 6.286 6.287 0 3.47-2.82 6.29-6.29 6.29-2.53 0-4.714-1.5-5.71-3.673-.097-.19-.29-.336-.517-.336H.755c-.312 0-.575.253-.575.576 0 .037.014.072.014.12C1.514 20.16 6.214 24 11.818 24c6.624 0 12-5.375 12-12 0-6.623-5.376-12-12-12z"
            />
        </svg>
    );
}

export function BuildkiteMark(props: SVGProps<SVGSVGElement>) {
    // From Simple Icons, left in currentColor so it follows the theme.
    return (
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" {...mark(props)}>
            <path
                fill="currentColor"
                d="M23.613 8.143l-7.668-3.856v7.712l7.668-3.855zM8.166 15.857V8.143L.387 4.287V12l7.78 3.857zM.183 3.958a.382.382 0 01.377-.017l7.606 3.771 7.607-3.771a.386.386 0 01.346 0l7.668 3.857a.386.386 0 01.213.345v7.71a.388.388 0 01-.213.346l-7.668 3.86a.389.389 0 01-.562-.345v-7.09l-7.219 3.58a.392.392 0 01-.344 0L.215 12.346A.387.387 0 010 12V4.287a.385.385 0 01.183-.329z"
            />
        </svg>
    );
}

export function GroundboxMark(props: SVGProps<SVGSVGElement>) {
    // The official mark, groundbox.dev/brand/mark.svg. It carries its own
    // background, so it reads on every theme.
    return (
        <svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" {...mark(props)}>
            <rect width="32" height="32" rx="7" fill="#23211f" stroke="#36322e" />
            <path
                d="M10 11 16 7.5l6 3.5v7L16 21.5 10 18z M10 11l6 3.5 6-3.5 M16 14.5v7"
                fill="none"
                stroke="#faf9f7"
                strokeWidth="1.6"
                strokeLinejoin="round"
            />
            <path d="M8 26h16" stroke="#e27d4e" strokeWidth="2" strokeLinecap="round" />
        </svg>
    );
}
