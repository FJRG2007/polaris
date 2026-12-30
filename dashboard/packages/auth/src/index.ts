/**
 * @polaris/auth - authentication and authorization. createAuth() builds the
 * better-auth instance for the app; the roles module resolves what an
 * authenticated user is allowed to do. Request-scoped guards live in the web app
 * because they need its concrete auth instance and request headers.
 */

export {
    createAuth,
    createRequestAuth,
    MIN_PASSWORD_LENGTH,
    SESSION_MAX_AGE,
    SESSION_UPDATE_AGE,
    TRUST_DEVICE_COOKIE_NAMES,
    type Auth,
    type PasskeyHere,
    type RelatedOrigins,
    type RequestAuth
} from "./auth.js";
export { seedDefaultRoles, getUserPermissions, userHasPermission, assignRole } from "./roles.js";
export {
    provisionUser,
    hasAnyUser,
    setUserAdmin,
    repairCredentialAccounts,
    type ProvisionInput
} from "./provision.js";
export {
    updateUserProfile,
    changeUserPassword,
    listUserEmails,
    addUserEmail,
    removeUserEmail,
    setUserEmailRecovery,
    promoteUserEmail,
    adoptProviderEmail,
    emailOwner,
    MAX_ALTERNATE_EMAILS,
    type UserEmailView
} from "./account.js";
export {
    can,
    canAny,
    canOn,
    resolveGlobalStatements,
    resolveGlobalStatementsBySource,
    resolveResourceStatements,
    usersWithPermission,
    type SourcedStatements,
    type StatementSource
} from "./authz.js";
export {
    clearResourceGrants,
    grantedResourceIds,
    grantsForPrincipal,
    grantsForUser,
    grantsOnResource,
    holdsAnyGrantCarrying,
    removeResourceGrant,
    setResourceGrant,
    type ResourceGrantRow,
    type SetResourceGrantInput
} from "./resource-grants.js";
export { scopeFor, scopesOn, setScope } from "./resource-scopes.js";
export { quotasFor, quotasOn, setQuota } from "./quotas.js";
export { activeSuspensions, suspensionOf, type ActiveSuspension } from "./suspensions.js";
export {
    createGroup,
    deleteGroup,
    listGroups,
    getGroupWithMembers,
    addGroupMember,
    removeGroupMember,
    getUserGroupIds,
    markPrincipalsMoved,
    type GroupSummary,
    type GroupMemberInfo
} from "./groups.js";
export {
    getUserSecurity,
    updateSessionLimits,
    setLoginApprovalRequired,
    setConnectionSignInChallenge,
    setEmailLinkSignIn,
    emailLinkSignInAllowed,
    advancedProtectionEnrolled,
    advancedProtectionOwesKey,
    securityProfileOwesKey,
    securityProfileRequiresKey,
    sessionOpenedWithPasskey,
    sessionMeetsKeyRequirement,
    keyRecoveryOpen,
    KEY_RECOVERY_WINDOW_MS,
    setAdvancedProtection,
    ADVANCED_PROTECTION_MIN_PASSKEYS,
    removePasskeyAboveFloor,
    setPasskeyDisabled,
    type PasskeyToggle,
    type FlooredPasskeyRemoval,
    polarLockdownOn,
    setPolarLockdown,
    setUsernameSignIn,
    setAutoPasskey,
    emailForPhone,
    emailForUsername,
    setTwoFactorPreferences,
    setTotpUnclaimed,
    hashSecret,
    verifySecret,
    beginSessionRotation,
    consumeSessionRotation,
    setQuickPin,
    clearQuickPin,
    verifyQuickPin,
    verifyAccountPassword,
    confirmAccountPassword,
    passwordConfirmed,
    clearPasswordConfirmation,
    listSecurityQuestions,
    setSecurityQuestions,
    clearSecurityQuestions,
    verifySecurityAnswers,
    verifySecurityAnswersAnyOrder,
    resetUserPassword,
    updateSessionBinding,
    updateSignInRules,
    updateEnforcedRules,
    getEnforcedRules,
    type UserSecuritySettings
} from "./security.js";
export {
    carrySignInRecord,
    noteSecondFactor,
    noteSignIn,
    noteSignInAuthorizer,
    noteMovedSignIn,
    takeSignInRecord,
    type CollectedSignIn
} from "./sign-in-record.js";
export {
    openDeviceCode,
    claimDeviceCode,
    decideDeviceCode,
    exchangeDeviceCode,
    type DeviceCodeIssued,
    type DeviceExchange,
    type IssuedCookie
} from "./device-login.js";
export {
    MAX_DEVICE_ACCOUNTS,
    deviceAccountRoom,
    enrollDeviceAccount,
    listDeviceAccounts,
    presentedSessionTokens,
    signOutAllDeviceAccounts,
    signOutDeviceAccount,
    staleDeviceCookies,
    switchDeviceAccount,
    type DeviceAccount
} from "./device-accounts.js";
export { signInWithConnection, type ConnectionSignInResult } from "./connection-sign-in.js";
export {
    signInWithOpaque,
    OPAQUE_SIGN_IN_PATH,
    type OpaqueSignInResult
} from "./opaque-sign-in.js";
export {
    SSO_ERROR_PATH,
    SSO_REQUIRED_CODE,
    SSO_SIGN_IN_PATH,
    samlDomainPolicies
} from "./saml-sso.js";
export {
    IdpConfigError,
    manualIdpDetails,
    readCertificate,
    readIdpMetadata,
    samlPluginConfig,
    storedIdpDetails,
    type IdpDetails,
    type IdpProblem
} from "./saml-config.js";
export {
    verifyTotpForSession,
    twoFactorEnabled,
    backupCodesRemaining,
    spendBackupCodeForSession,
    regenerateBackupCodes,
    adoptTrustedDevice,
    countTrustedDevices,
    currentTrustedDevice,
    listTrustedDevices,
    trustedDevicesPage,
    revokeTrustedDevice,
    revokeTrustedDevices,
    revokeEveryTrustedDevice,
    type DeviceOrigin,
    type TrustedDevicePageQuery,
    type TrustedDeviceView
} from "./two-factor.js";
export {
    accountDeviceStanding,
    sessionDeviceStanding,
    rememberAccountDevice,
    newDeviceWaitMessage,
    setNewDeviceGrace,
    type DeviceStanding
} from "./devices.js";
export {
    getUserPhone,
    listUserPhones,
    addUserPhone,
    removeUserPhone,
    promoteUserPhone,
    MAX_USER_PHONES,
    issuePhoneCode,
    verifyPhoneCode,
    PHONE_KEPT_ELSEWHERE,
    type PhoneClaimOptions,
    type UserPhoneView
} from "./phone.js";
export { issueStepUpCode, verifyStepUpCode, discardStepUpCode } from "./step-up.js";
export { spendRecoveryCodeForUser, verifyTotpForUser } from "./totp.js";
export {
    listAccessGroups,
    createAccessGroup,
    updateAccessGroup,
    deleteAccessGroup,
    resolveSignInRules,
    resolveEnforcedRules,
    type AccessGroupView
} from "./access-groups.js";
export {
    createApiKey,
    listApiKeys,
    revokeApiKey,
    setApiKeyEnabled,
    updateApiKey,
    deleteApiKey,
    verifyApiKey,
    touchApiKey,
    scopesAvailableTo,
    LAST_USED_EVERY_MS,
    type ApiKeyClient,
    type ApiKeyKind,
    type ApiKeyView,
    type VerifiedApiKey
} from "./api-keys.js";
export {
    createPolicy,
    updatePolicy,
    deletePolicy,
    listPolicies,
    getPolicy,
    attachPolicy,
    detachPolicy,
    principalsOfUser,
    resolvePrincipalPolicyStatements,
    syncPolicyTemplates,
    type PrincipalType,
    type PolicySummary
} from "./policies.js";
export { PROVEN_PASSWORD_LIFETIME_MS, withProvenPassword } from "./proven-password.js";
export {
    alwaysAskSecondStepFor,
    readAccountAlwaysAsk,
    readAccountSecurityProfile,
    readInstanceAlwaysAsk,
    readInstanceSecurityProfile,
    refusesRememberedDevice,
    securityProfileFor,
    setAccountAlwaysAsk,
    setAccountSecurityProfile,
    spendOutlivedTrustedPass
} from "./security-profile.js";
export {
    issuePasskeyStepUp,
    passkeysUsableHere,
    verifyPasskeyStepUp,
    PASSKEY_STEP_UP_TTL_MS,
    type PasskeyCeremony,
    type PasskeyRequestOptions,
    type PasskeyStepUpOutcome,
    type PasskeyStepUpScope
} from "./passkey-step-up.js";
