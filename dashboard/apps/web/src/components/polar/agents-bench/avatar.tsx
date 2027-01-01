"use client";

import { cn } from "@polaris/ui";
import { agentCliById } from "@polaris/core";
import { AgentLogo } from "@/components/logos";
import { BookOpen, Bot, Code2, Headset, Inbox, Star, TrendingUp, Zap } from "lucide-react";

export const AVATAR_ICONS = {
    bot: Bot,
    sales: TrendingUp,
    support: Headset,
    research: BookOpen,
    code: Code2,
    inbox: Inbox,
    star: Star,
    bolt: Zap
};

/** An agent's face: the coding tool's own logo when it runs on one and has no
 *  other, else the icon picked for it. */
export function AgentAvatar({
    avatar,
    engine,
    className
}: {
    avatar: string;
    engine: string;
    className?: string;
}) {
    const tool = avatar === "" ? agentCliById(engine) : null;
    const Icon = AVATAR_ICONS[avatar as keyof typeof AVATAR_ICONS] ?? Bot;
    return (
        <span
            aria-hidden
            className={cn(
                "inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary [&_svg]:size-[60%] [&_img]:size-[60%]",
                className
            )}
        >
            {tool ? <AgentLogo id={tool.id} label="" /> : <Icon />}
        </span>
    );
}
