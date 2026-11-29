"use client";

import { SecurityAdmin } from "./security-admin";
import { loadSecurityAdminAction } from "./data";
import { CardSkeleton } from "../region-skeletons";
import { AfterPaint } from "@/components/after-paint";
import { PlayerAddressesCard } from "./player-addresses-card";
import { PasswordMigrationCard } from "./password-migration-card";
import { ChatMigrationCard } from "./chat-migration-card";
import { ChatE2eePilotCard } from "./chat-e2ee-pilot-card";
import { CaptchaCard } from "./captcha-card";

/** Sign-in rules are security settings, so they are never kept in the tab. */
export function SecurityAdminLoader({ revision }: { revision: number }) {
    return (
        <AfterPaint
            cacheKey="admin-security"
            load={loadSecurityAdminAction}
            persist={false}
            revision={revision}
            skeleton={
                <>
                    <CardSkeleton lines={4} />
                    <CardSkeleton lines={4} />
                    <CardSkeleton lines={4} className="max-w-2xl" />
                    <CardSkeleton lines={1} className="max-w-2xl" />
                    <CardSkeleton lines={1} className="max-w-2xl" />
                </>
            }
        >
            {(data) => (
                <>
                    <SecurityAdmin policy={data.policy} mailReady={data.mailReady} phoneReady={data.phoneReady} />
                    <div className="max-w-2xl">
                        <CaptchaCard current={data.captcha} />
                    </div>
                    <div className="max-w-2xl">
                        <PlayerAddressesCard shared={data.addressesShared} />
                    </div>
                    <div className="max-w-2xl">
                        <PasswordMigrationCard moved={data.passwords.moved} total={data.passwords.total} />
                    </div>
                    <div className="max-w-2xl">
                        <ChatE2eePilotCard overview={data.chatE2ee} />
                    </div>
                    {data.chatMigration ? (
                        <div className="max-w-2xl">
                            <ChatMigrationCard progress={data.chatMigration.progress} conversations={data.chatMigration.conversations} />
                        </div>
                    ) : null}
                </>
            )}
        </AfterPaint>
    );
}
