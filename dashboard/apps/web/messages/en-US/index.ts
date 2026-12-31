/**
 * US English: the source catalog. Its keys are the ones every other locale must
 * carry, and the types every `t("...")` is checked against.
 *
 * One JSON file per namespace, one line here per file - the catalog test fails
 * when the two disagree.
 */

import api from "./api.json";
import dns from "./dns.json";
import mcp from "./mcp.json";
import polar from "./polar.json";
import modelMarket from "./modelMarket.json";
import ownership from "./ownership.json";
import nav from "./nav.json";
import auth from "./auth.json";
import chat from "./chat.json";
import code from "./code.json";
import home from "./home.json";
import mail from "./mail.json";
import admin from "./admin.json";
import drive from "./drive.json";
import notes from "./notes.json";
import tasks from "./tasks.json";
import tools from "./tools.json";
import tours from "./tours.json";
import setup from "./setup.json";
import vault from "./vault.json";
import automations from "./automations.json";
import watch from "./watch.json";
import year from "./year.json";
import agents from "./agents.json";
import common from "./common.json";
import deploy from "./deploy.json";
import office from "./office.json";
import system from "./system.json";
import diagram from "./diagram.json";
import account from "./account.json";
import backups from "./backups.json";
import catalog from "./catalog.json";
import notices from "./notices.json";
import announcements from "./announcements.json";
import runners from "./runners.json";
import runnerBackends from "./runnerBackends.json";
import runnerForges from "./runnerForges.json";
import tunnels from "./tunnels.json";
import servers from "./servers.json";
import agentRollouts from "./agentRollouts.json";
import firewall from "./firewall.json";
import analytics from "./analytics.json";
import databases from "./databases.json";
import installed from "./installed.json";
import reference from "./reference.json";
import shortcuts from "./shortcuts.json";
import telemetry from "./telemetry.json";
import compliance from "./compliance.json";
import components from "./components.json";
import containers from "./containers.json";
import deployData from "./deployData.json";
import mailServer from "./mailServer.json";
import dnsBlocker from "./dnsBlocker.json";
import tvCompat from "./tvCompat.json";
import cast from "./cast.json";
import vpn from "./vpn.json";
import router from "./router.json";
import tasksViews from "./tasksViews.json";
import validation from "./validation.json";
import mcpConnect from "./mcpConnect.json";
import accountOrgs from "./accountOrgs.json";
import drivePoints from "./drivePoints.json";
import driveViewer from "./driveViewer.json";
import mailCompose from "./mailCompose.json";
import marketplace from "./marketplace.json";
import publicPages from "./publicPages.json";
import tasksDetail from "./tasksDetail.json";
import diagnostics from "./diagnostics.json";
import imageScans from "./imageScans.json";
import deployConfig from "./deployConfig.json";
import deployRegistries from "./deployRegistries.json";
import deploySafety from "./deploySafety.json";
import deployPrivateNet from "./deployPrivateNet.json";
import deployServer from "./deployServer.json";
import mailSettings from "./mailSettings.json";
import deployProject from "./deployProject.json";
import deployService from "./deployService.json";
import accountPrivacy from "./accountPrivacy.json";
import appSettings from "./appSettings.json";
import deploySettings from "./deploySettings.json";
import domainSecurity from "./domainSecurity.json";
import accountSecurity from "./accountSecurity.json";
import accountNotifications from "./accountNotifications.json";
import badges from "./badges.json";
import auditActions from "./auditActions.json";

export default {
    account,
    accountNotifications,
    accountOrgs,
    accountPrivacy,
    appSettings,
    accountSecurity,
    admin,
    agents,
    analytics,
    api,
    auth,
    backups,
    catalog,
    chat,
    code,
    common,
    compliance,
    components,
    containers,
    databases,
    diagram,
    diagnostics,
    imageScans,
    deploy,
    deployConfig,
    deployRegistries,
    deploySafety,
    deployData,
    deployProject,
    deployPrivateNet,
    deployServer,
    deployService,
    deploySettings,
    dns,
    domainSecurity,
    drive,
    drivePoints,
    driveViewer,
    firewall,
    home,
    installed,
    mail,
    mailCompose,
    mailServer,
    dnsBlocker,
    tvCompat,
    cast,
    vpn,
    router,
    mailSettings,
    marketplace,
    mcp,
    mcpConnect,
    nav,
    notes,
    notices,
    announcements,
    office,
    polar,
    modelMarket,
    ownership,
    publicPages,
    reference,
    runners,
    runnerBackends,
    runnerForges,
    servers,
    agentRollouts,
    shortcuts,
    system,
    tasks,
    tasksDetail,
    tasksViews,
    telemetry,
    tools,
    tours,
    tunnels,
    setup,
    validation,
    vault,
    automations,
    watch,
    year,
    badges,
    auditActions
};
