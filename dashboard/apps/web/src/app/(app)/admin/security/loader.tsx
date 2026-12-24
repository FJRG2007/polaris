"use client";

import { SecurityAdmin } from "./security-admin";
import { loadSecurityAdminAction } from "./data";
import { CardSkeleton } from "../region-skeletons";
import { AfterPaint } from "@/components/after-paint";
import { PasswordMigrationCard } from "./password-migration-card";
import { ChatMigrationCard } from "./chat-migration-card";
import { CaptchaCard } from "./captcha-card";
import { SecurityProfileCard } from "./security-profile-card";
import { SessionLimitsCard } from "@/components/session-limits-card";
import { saveInstanceSessionLimitsAction } from "./limit-actions";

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
                    <CardSkeleton lines={6} />
                    <CardSkeleton lines={4} />
                    <CardSkeleton lines={6} className="max-w-2xl" />
                    <CardSkeleton lines={4} />
                    <CardSkeleton lines={4} className="max-w-2xl" />
                    <CardSkeleton lines={1} className="max-w-2xl" />
                </>
            }
        >
            {(data) => (
                <>
                    <div className="max-w-2xl">
                        <SecurityProfileCard
                            current={data.profile}
                            ownKey={data.ownKey}
                            alwaysAsk={data.alwaysAsk}
                        />
                    </div>
                    <SecurityAdmin
                        policy={data.policy}
                        mailReady={data.mailReady}
                        phoneReady={data.phoneReady}
                        profileActive={data.profile !== "off"}
                    />
                    <div className="max-w-2xl">
                        <SessionLimitsCard
                            level="instance"
                            value={data.sessionLimits}
                            inherited={null}
                            onSave={saveInstanceSessionLimitsAction}
                            stepUpPurpose="lower-security"
                        />
                    </div>
                    <div className="max-w-2xl">
                        <CaptchaCard current={data.captcha} />
                    </div>
                    <div className="max-w-2xl">
                        <PasswordMigrationCard
                            moved={data.passwords.moved}
                            total={data.passwords.total}
                        />
                    </div>
                    {data.chatMigration ? (
                        <div className="max-w-2xl">
                            <ChatMigrationCard
                                progress={data.chatMigration.progress}
                                conversations={data.chatMigration.conversations}
                            />
                        </div>
                    ) : null}
                </>
            )}
        </AfterPaint>
    );
}
