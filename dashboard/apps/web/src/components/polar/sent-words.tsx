"use client";

/** What the person sent, exactly as they wrote it, except for the code they
 *  fenced: that is drawn as code. Nothing else in it is read as Markdown. */

import { fencedRuns } from "@/lib/polar/fenced-runs";
import { CodeBlock } from "@/components/rich-text/code-block";

export function SentWords({ children }: { children: string }) {
    return (
        <>
            {fencedRuns(children).map((run, index) =>
                run.code ? (
                    <CodeBlock key={index} code={run.text} language={run.language} />
                ) : (
                    <p key={index} className="whitespace-pre-wrap">
                        {run.text}
                    </p>
                )
            )}
        </>
    );
}
