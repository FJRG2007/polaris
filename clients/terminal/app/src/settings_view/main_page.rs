use std::sync::{Arc, Mutex};

use ::settings::{Setting, ToggleableSetting};
use lazy_static::lazy_static;
use pathfinder_color::ColorU;
use pterm_core::channel::{Channel, ChannelState};
use pterm_core::context_flag::ContextFlag;
use pterm_errors::{report_error, report_if_error};
#[cfg(not(target_family = "wasm"))]
use pterm_server_client::iap::{IapCredentialsState, IapManager, IapManagerEvent};
#[cfg(feature = "local_fs")]
use ptermui::clipboard::ClipboardContent;
use ptermui::elements::{
    Align, ConstrainedBox, Container, CrossAxisAlignment, Element, Empty, Flex, MouseStateHandle,
    ParentElement, Shrinkable, Text,
};
#[cfg(feature = "local_fs")]
use ptermui::elements::{SelectableArea, SelectionHandle};
#[cfg(feature = "local_fs")]
use ptermui::fonts::{Properties, Weight};
use ptermui::keymap::ContextPredicate;
use ptermui::platform::Cursor;
use ptermui::ui_components::button::ButtonVariant;
use ptermui::ui_components::components::{Coords, UiComponent, UiComponentStyles};
use ptermui::ui_components::switch::SwitchStateHandle;
use ptermui::{
    Action, AppContext, Entity, ModelHandle, SingletonEntity, TypedActionView, View, ViewContext,
    ViewHandle, id,
};

use super::search::SearchQuery;
use super::settings_page::{
    AdditionalInfo, LocalOnlyIconState, MatchData, PageTitle, PageType, SettingsPageMeta,
    SettingsPageViewHandle, SettingsWidget, ToggleState, render_body_item,
};
use super::{SettingsAction, SettingsSection, ToggleSettingActionPair, flags};
use crate::appearance::Appearance;
use crate::auth::auth_manager::{AuthManager, LoginGatedFeature};
use crate::auth::auth_view_modal::AuthViewVariant;
use crate::auth::{AuthStateProvider, UserUid};
use crate::autoupdate::{self, AutoupdateStage, AutoupdateState};
#[cfg(feature = "local_fs")]
use crate::editor::{EditorView, SingleLineEditorOptions, TextOptions};
#[cfg(feature = "local_fs")]
use crate::polaris_sign_in::{PolarisSignIn, SignInState};
use crate::server::ids::ServerId;
#[cfg(feature = "local_fs")]
use crate::settings::PolarisControlSettings;
use crate::settings::cloud_preferences::CloudPreferencesSettings;
use crate::workspace::WorkspaceAction;
use crate::workspaces::update_manager::TeamUpdateManager;
use crate::workspaces::user_workspaces::UserWorkspaces;
use crate::{TelemetryEvent, send_telemetry_from_ctx};

const REGULAR_TEXT_FONT_SIZE: f32 = 12.;
/// The sign-in code is read off one screen and typed or checked on another.
#[cfg(feature = "local_fs")]
const SIGN_IN_CODE_FONT_SIZE: f32 = 28.;
const VERTICAL_MARGIN: f32 = 24.;
const LOG_OUT_TEXT: &str = "Log out";
lazy_static! {
    static ref SETTINGS_SYNC_BINDINGS_ADDED: Arc<Mutex<bool>> = Default::default();
}

pub fn init_actions_from_parent_view<T: Action + Clone>(
    app: &mut AppContext,
    context: &ContextPredicate,
    builder: fn(SettingsAction) -> T,
) {
    let mut toggle_binding_pairs = Vec::new();
    maybe_add_settings_sync_toggle_binding(app, context, builder, &mut toggle_binding_pairs);

    // Add other bindings here in the future.

    ToggleSettingActionPair::add_toggle_setting_action_pairs_as_bindings(toggle_binding_pairs, app);
}

fn maybe_add_settings_sync_toggle_binding<T: Action + Clone>(
    app: &mut AppContext,
    context: &ContextPredicate,
    builder: fn(SettingsAction) -> T,
    toggle_binding_pairs: &mut Vec<ToggleSettingActionPair<T>>,
) {
    let mut lock = SETTINGS_SYNC_BINDINGS_ADDED
        .lock()
        .expect("settings sync bindings lock poisoned");
    if !*lock {
        *lock = true;
        toggle_binding_pairs.push(
            ToggleSettingActionPair::new(
                "settings sync",
                builder(SettingsAction::MainPageToggle(
                    MainPageAction::ToggleSettingsSync,
                )),
                context,
                flags::SETTINGS_SYNC_FLAG,
            )
            .is_supported_on_current_platform(
                CloudPreferencesSettings::as_ref(app)
                    .settings_sync_enabled
                    .is_supported_on_current_platform(),
            ),
        );
    }
}

pub fn handle_experiment_change(app: &mut AppContext) {
    let mut toggle_binding_pairs: Vec<ToggleSettingActionPair<WorkspaceAction>> = Vec::new();
    maybe_add_settings_sync_toggle_binding(
        app,
        &id!("Workspace"),
        WorkspaceAction::DispatchToSettingsTab,
        &mut toggle_binding_pairs,
    );
    ToggleSettingActionPair::add_toggle_setting_action_pairs_as_bindings(toggle_binding_pairs, app);
}

#[derive(Debug, Clone)]
pub enum MainPageAction {
    Relaunch,
    DownloadUpdate,
    CheckForUpdate,
    ToggleSettingsSync,
    Upgrade {
        team_uid: Option<ServerId>,
        user_id: UserUid,
    },
    GenerateStripeBillingPortalLink {
        team_uid: ServerId,
    },
    SignupAnonymousUser,
    OpenUrl(String),
    #[cfg(not(target_family = "wasm"))]
    RefreshIapCredentials,
    #[cfg(feature = "local_fs")]
    PolarisSignIn,
    #[cfg(feature = "local_fs")]
    PolarisCancelSignIn,
    /// Puts the sign-in code, or the part of it selected, on the clipboard.
    #[cfg(feature = "local_fs")]
    PolarisCopyCode(String),
    #[cfg(feature = "local_fs")]
    PolarisSignOut,
    /// Makes another signed-in Polaris the active one, by host id.
    #[cfg(feature = "local_fs")]
    PolarisSwitchHost(String),
    /// Signs out of one Polaris, by host id.
    #[cfg(feature = "local_fs")]
    PolarisRemoveHost(String),
    /// Names a host with what the name field holds, by host id.
    #[cfg(feature = "local_fs")]
    PolarisRenameHost(String),
    #[cfg(feature = "local_fs")]
    TogglePolarisControl,
    /// Runs the signed-in instance's install line for the Polaris CLI in a new tab.
    #[cfg(feature = "local_fs")]
    InstallPolarisCli,
}

impl MainPageAction {
    fn blocked_for_anonymous_user(&self) -> bool {
        use MainPageAction::*;
        matches!(
            self,
            Upgrade { .. } | GenerateStripeBillingPortalLink { .. } | ToggleSettingsSync,
        )
    }
}

impl From<&MainPageAction> for LoginGatedFeature {
    fn from(val: &MainPageAction) -> LoginGatedFeature {
        use MainPageAction::*;
        match val {
            Upgrade { .. } => "Upgrade Plan",
            GenerateStripeBillingPortalLink { .. } => "Generate Stripe Billing Portal Link",
            ToggleSettingsSync => "Toggle Settings Sync",
            _ => "Unknown reason",
        }
    }
}

#[derive(Clone, Copy)]
pub enum MainSettingsPageEvent {
    CheckForUpdate,
    #[allow(dead_code)]
    OpenPtermDrive,
    SignupAnonymousUser,
}

pub struct MainSettingsPageView {
    page: PageType<Self>,
    /// The Polaris address the person signs in with.
    #[cfg(feature = "local_fs")]
    polaris_address: ViewHandle<EditorView>,
    /// The sign-in code last copied, so its button can say so.
    polaris_copied: Option<String>,
    /// The new name for the active Polaris.
    #[cfg(feature = "local_fs")]
    polaris_host_label: ViewHandle<EditorView>,
}

impl Entity for MainSettingsPageView {
    type Event = MainSettingsPageEvent;
}

impl TypedActionView for MainSettingsPageView {
    type Action = MainPageAction;

    fn handle_action(&mut self, action: &Self::Action, ctx: &mut ViewContext<Self>) {
        // Block anonymous users from upgrading
        if AuthStateProvider::as_ref(ctx)
            .get()
            .is_anonymous_or_logged_out()
            && action.blocked_for_anonymous_user()
        {
            AuthManager::handle(ctx).update(ctx, |auth_manager, ctx| {
                auth_manager.attempt_login_gated_feature(
                    action.into(),
                    AuthViewVariant::RequireLoginCloseable,
                    ctx,
                )
            });
            return;
        }

        match action {
            MainPageAction::Relaunch => {
                autoupdate::initiate_relaunch_for_update(ctx);
            }
            MainPageAction::DownloadUpdate => {
                autoupdate::manually_download_new_version(ctx);
            }
            MainPageAction::CheckForUpdate => {
                ctx.emit(MainSettingsPageEvent::CheckForUpdate);
                ctx.notify();
            }
            MainPageAction::ToggleSettingsSync => {
                let new_value =
                    CloudPreferencesSettings::handle(ctx).update(ctx, |prefs_settings, ctx| {
                        report_if_error!(
                            prefs_settings
                                .settings_sync_enabled
                                .toggle_and_save_value(ctx)
                        );
                        *prefs_settings.settings_sync_enabled
                    });
                send_telemetry_from_ctx!(
                    TelemetryEvent::ToggleSettingsSync {
                        is_settings_sync_enabled: new_value,
                    },
                    ctx
                );
                ctx.notify();
            }
            MainPageAction::Upgrade { team_uid, user_id } => match team_uid {
                Some(team_uid) => {
                    ctx.open_url(&UserWorkspaces::upgrade_link_for_team(*team_uid));
                }
                None => {
                    ctx.open_url(&UserWorkspaces::upgrade_link(*user_id));
                }
            },
            MainPageAction::GenerateStripeBillingPortalLink { team_uid } => {
                UserWorkspaces::handle(ctx).update(ctx, |user_workspaces, ctx| {
                    user_workspaces.generate_stripe_billing_portal_link(*team_uid, ctx);
                });
            }
            MainPageAction::SignupAnonymousUser => {
                ctx.emit(MainSettingsPageEvent::SignupAnonymousUser);
            }
            MainPageAction::OpenUrl(url) => {
                ctx.open_url(url);
            }
            #[cfg(not(target_family = "wasm"))]
            MainPageAction::RefreshIapCredentials => {
                IapManager::handle(ctx).update(ctx, |manager, ctx| manager.start_refresh(ctx));
                ctx.notify();
            }
            #[cfg(feature = "local_fs")]
            MainPageAction::PolarisSignIn => self.sign_in_to_polaris(ctx),
            #[cfg(feature = "local_fs")]
            MainPageAction::PolarisCopyCode(text) => {
                ctx.clipboard()
                    .write(ClipboardContent::plain_text(text.clone()));
                self.polaris_copied = Some(text.clone());
                ctx.notify();
            }
            #[cfg(feature = "local_fs")]
            MainPageAction::PolarisCancelSignIn => {
                PolarisSignIn::handle(ctx).update(ctx, |sign_in, ctx| sign_in.cancel(ctx));
            }
            #[cfg(feature = "local_fs")]
            MainPageAction::PolarisSignOut => {
                PolarisSignIn::handle(ctx).update(ctx, |sign_in, ctx| sign_in.sign_out(ctx));
            }
            #[cfg(feature = "local_fs")]
            MainPageAction::PolarisSwitchHost(id) => {
                PolarisSignIn::handle(ctx).update(ctx, |sign_in, ctx| sign_in.switch_host(id, ctx));
            }
            #[cfg(feature = "local_fs")]
            MainPageAction::PolarisRemoveHost(id) => {
                PolarisSignIn::handle(ctx).update(ctx, |sign_in, ctx| sign_in.remove_host(id, ctx));
            }
            #[cfg(feature = "local_fs")]
            MainPageAction::PolarisRenameHost(id) => {
                let label = self.polaris_host_label.as_ref(ctx).buffer_text(ctx);
                PolarisSignIn::handle(ctx)
                    .update(ctx, |sign_in, ctx| sign_in.rename_host(id, &label, ctx));
                self.polaris_host_label
                    .update(ctx, |editor, ctx| editor.set_buffer_text("", ctx));
            }
            #[cfg(feature = "local_fs")]
            MainPageAction::TogglePolarisControl => {
                PolarisControlSettings::handle(ctx).update(ctx, |settings, ctx| {
                    let allowed = settings.allows_changes();
                    pterm_errors::report_if_error!(
                        settings.allow_polaris_control.set_value(!allowed, ctx)
                    );
                });
                ctx.notify();
            }
            #[cfg(feature = "local_fs")]
            MainPageAction::InstallPolarisCli => {
                let platform = crate::polaris_cli::Platform::current();
                let origin = PolarisSignIn::account(ctx).map(|account| account.origin);
                let row = crate::polaris_cli::install_row(
                    crate::polaris_cli::is_installed(),
                    origin.as_deref(),
                    platform,
                );
                let Some(command) = row.command else {
                    return;
                };
                ctx.dispatch_typed_action(&WorkspaceAction::AddTerminalTabRunning {
                    command,
                    shell: platform.install_shell().map(str::to_owned),
                });
            }
        }
    }
}

impl View for MainSettingsPageView {
    fn ui_name() -> &'static str {
        "MainSettingsPage"
    }

    fn render(&self, app: &AppContext) -> Box<dyn Element> {
        self.page.render(self, app)
    }
}

impl MainSettingsPageView {
    pub fn new(ctx: &mut ViewContext<MainSettingsPageView>) -> Self {
        let autoupdate_state_handle = AutoupdateState::handle(ctx);
        ctx.observe(
            &autoupdate_state_handle,
            Self::handle_autoupdate_state_change,
        );

        ctx.subscribe_to_model(&CloudPreferencesSettings::handle(ctx), |_, _, _, ctx| {
            ctx.notify();
        });

        let auth_manager_handle = AuthManager::handle(ctx);
        ctx.subscribe_to_model(&auth_manager_handle, |_, _, _, ctx| {
            ctx.notify();
        });

        #[cfg(feature = "local_fs")]
        let polaris_address = Self::polaris_address_input(ctx);
        #[cfg(feature = "local_fs")]
        let polaris_host_label = Self::single_line_input("Home, Work...", ctx);

        // The account is the Polaris one below. The vendor's account card (sign
        // up, plans, billing) never had a server to talk to in this build.
        let mut widgets: Vec<Box<dyn SettingsWidget<View = Self>>> = Vec::new();
        // Absent only where the app was started without it (tests, headless modes).
        #[cfg(feature = "local_fs")]
        if ctx.has_singleton_model::<PolarisSignIn>() {
            widgets.push(Box::new(PolarisAccountWidget::default()));
            if ctx.has_singleton_model::<PolarisControlSettings>() {
                widgets.push(Box::new(PolarisControlWidget::default()));
            }
            widgets.push(Box::new(PolarisCliInstallWidget::default()));
        }

        widgets.push(Box::new(SettingsSyncWidget::default()));

        #[cfg(not(target_family = "wasm"))]
        if IapManager::as_ref(ctx).is_enabled() {
            widgets.push(Box::new(IapCredentialsWidget::default()));
            let iap_manager_handle = IapManager::handle(ctx);
            ctx.subscribe_to_model(&iap_manager_handle, |_, _, e, ctx| {
                if matches!(e, IapManagerEvent::StateChanged) {
                    ctx.notify();
                }
            })
        }

        if ChannelState::app_version().is_some() {
            widgets.push(Box::new(VersionInfoWidget::default()));
        }

        widgets.push(Box::new(LogoutWidget::default()));

        let page = PageType::new_uncategorized(widgets, Some(PageTitle::new("Account")));

        MainSettingsPageView {
            page,
            #[cfg(feature = "local_fs")]
            polaris_address,
            polaris_copied: None,
            #[cfg(feature = "local_fs")]
            polaris_host_label,
        }
    }

    #[cfg(feature = "local_fs")]
    fn single_line_input(placeholder: &str, ctx: &mut ViewContext<Self>) -> ViewHandle<EditorView> {
        let placeholder = placeholder.to_owned();
        ctx.add_typed_action_view(move |ctx| {
            let appearance = Appearance::as_ref(ctx);
            let mut editor = EditorView::single_line(
                SingleLineEditorOptions {
                    text: TextOptions {
                        font_size_override: Some(REGULAR_TEXT_FONT_SIZE),
                        font_family_override: Some(appearance.ui_font_family()),
                        ..Default::default()
                    },
                    soft_wrap: false,
                    ..Default::default()
                },
                ctx,
            );
            editor.set_placeholder_text(&placeholder, ctx);
            editor
        })
    }

    #[cfg(feature = "local_fs")]
    fn polaris_address_input(ctx: &mut ViewContext<Self>) -> ViewHandle<EditorView> {
        let input = ctx.add_typed_action_view(|ctx| {
            let appearance = Appearance::as_ref(ctx);
            let mut editor = EditorView::single_line(
                SingleLineEditorOptions {
                    text: TextOptions {
                        font_size_override: Some(REGULAR_TEXT_FONT_SIZE),
                        font_family_override: Some(appearance.ui_font_family()),
                        ..Default::default()
                    },
                    soft_wrap: false,
                    ..Default::default()
                },
                ctx,
            );
            editor.set_placeholder_text("polaris.example.com", ctx);
            editor
        });
        if !ctx.has_singleton_model::<PolarisSignIn>() {
            return input;
        }
        ctx.subscribe_to_view(&input, |me, _, event, ctx| {
            if matches!(event, crate::editor::Event::Enter) {
                me.sign_in_to_polaris(ctx);
            }
        });
        ctx.subscribe_to_model(&PolarisSignIn::handle(ctx), |_, _, _, ctx| {
            ctx.notify();
        });
        if ctx.has_singleton_model::<crate::local_control::PolarisRelay>() {
            ctx.subscribe_to_model(
                &crate::local_control::PolarisRelay::handle(ctx),
                |_, _, _, ctx| ctx.notify(),
            );
        }
        input
    }

    #[cfg(feature = "local_fs")]
    fn sign_in_to_polaris(&mut self, ctx: &mut ViewContext<Self>) {
        let address = self.polaris_address.as_ref(ctx).buffer_text(ctx);
        PolarisSignIn::handle(ctx).update(ctx, |sign_in, ctx| sign_in.sign_in(&address, ctx));
    }

    fn handle_autoupdate_state_change(
        &mut self,
        _: ModelHandle<AutoupdateState>,
        ctx: &mut ViewContext<Self>,
    ) {
        ctx.notify();
    }
}

#[derive(Default)]
struct SettingsSyncWidget {
    tooltip_state: MouseStateHandle,
    switch_state: SwitchStateHandle,
}

impl SettingsWidget for SettingsSyncWidget {
    type View = MainSettingsPageView;

    fn search_terms(&self) -> &str {
        "settings sync"
    }

    fn should_render(&self, app: &AppContext) -> bool {
        !AuthStateProvider::as_ref(app)
            .get()
            .is_anonymous_or_logged_out()
    }

    fn render(
        &self,
        _view: &Self::View,
        appearance: &Appearance,
        app: &AppContext,
    ) -> Box<dyn Element> {
        let preferences_settings = CloudPreferencesSettings::as_ref(app);

        let label_info = AdditionalInfo {
            mouse_state: self.tooltip_state.clone(),
            on_click_action: Some(MainPageAction::OpenUrl(
                "https://github.com/FJRG2007/polaris/tree/main/clients/terminal#readme".into(),
            )),
            secondary_text: None,
            tooltip_override_text: None,
        };

        Container::new(render_body_item::<MainPageAction>(
            "Settings sync".to_string(),
            Some(label_info),
            // Cloud prefs are always synced, so no need to show the local-only icon.
            LocalOnlyIconState::Hidden,
            ToggleState::Enabled,
            appearance,
            appearance
                .ui_builder()
                .switch(self.switch_state.clone())
                .check(*preferences_settings.settings_sync_enabled.value())
                .build()
                .on_click(move |ctx, _, _| {
                    ctx.dispatch_typed_action(MainPageAction::ToggleSettingsSync)
                })
                .finish(),
            None,
        ))
        .with_margin_top(VERTICAL_MARGIN)
        .finish()
    }
}

#[derive(Default)]
struct VersionInfoWidget {
    copy_version_button_mouse_state: MouseStateHandle,
    version_info_cta_link_mouse_state: MouseStateHandle,
}

impl VersionInfoWidget {
    fn render_version_info(
        &self,
        version: &'static str,
        appearance: &Appearance,
        app: &AppContext,
    ) -> Box<dyn Element> {
        let faded_text_color = appearance
            .theme()
            .active_ui_text_color()
            .with_opacity(60)
            .into();
        struct StatusContent {
            text: &'static str,
            color: ColorU,
        }
        struct CallToActionContent {
            text: &'static str,
            action: MainPageAction,
        }

        // Why "Up to date" would not be the truth: a newer release this system
        // cannot install yet, or a check that failed. Said in full under the
        // version rather than squeezed into the status.
        let mut check_note = None;
        let (status_content, call_to_action_content) = if ContextFlag::PromptForVersionUpdates
            .is_enabled()
        {
            let ansi_red: ColorU = appearance.theme().terminal_colors().bright.red.into();
            match autoupdate::get_update_state(app) {
                AutoupdateStage::NoUpdateAvailable => (
                    match autoupdate::get_check_note(app) {
                        Some(note) => {
                            check_note = Some(note);
                            None
                        }
                        None => Some(StatusContent {
                            text: "Up to date",
                            color: faded_text_color,
                        }),
                    },
                    Some(CallToActionContent {
                        text: "Check for updates",
                        action: MainPageAction::CheckForUpdate,
                    }),
                ),
                AutoupdateStage::CheckingForUpdate => (
                    Some(StatusContent {
                        text: "checking for update...",
                        color: faded_text_color,
                    }),
                    None,
                ),
                AutoupdateStage::DownloadingUpdate => (
                    Some(StatusContent {
                        text: "downloading update...",
                        color: faded_text_color,
                    }),
                    None,
                ),
                AutoupdateStage::UpdateReady { .. } => (
                    Some(StatusContent {
                        text: "Update available",
                        color: ansi_red,
                    }),
                    Some(CallToActionContent {
                        text: "Relaunch Polaris Terminal",
                        action: MainPageAction::Relaunch,
                    }),
                ),
                AutoupdateStage::Updating { .. } => (
                    Some(StatusContent {
                        text: "Updating...",
                        color: faded_text_color,
                    }),
                    None,
                ),
                AutoupdateStage::UpdatedPendingRestart { .. } => (
                    Some(StatusContent {
                        text: "Installed update",
                        color: faded_text_color,
                    }),
                    Some(CallToActionContent {
                        text: "Relaunch Polaris Terminal",
                        action: MainPageAction::Relaunch,
                    }),
                ),
                AutoupdateStage::UnableToUpdateToNewVersion { .. } => {
                    // On the open-source channel this is the normal outcome,
                    // not a failure: releases live on GitHub and are
                    // installed by hand, so it reads as information rather
                    // than an error in red.
                    let is_oss = matches!(ChannelState::channel(), Channel::Oss);
                    (
                        Some(StatusContent {
                            text: if is_oss {
                                "A new version of Polaris Terminal is available"
                            } else {
                                "A new version of Polaris Terminal is available but can't be installed"
                            },
                            color: if is_oss { faded_text_color } else { ansi_red },
                        }),
                        Some(CallToActionContent {
                            text: if is_oss {
                                "Get it from GitHub"
                            } else {
                                "Update Polaris Terminal manually"
                            },
                            action: MainPageAction::DownloadUpdate,
                        }),
                    )
                }
                AutoupdateStage::UnableToLaunchNewVersion { .. } => (
                    Some(StatusContent {
                        text: "A new version of Polaris Terminal is installed but can't be launched.",
                        color: ansi_red,
                    }),
                    Some(CallToActionContent {
                        text: "Update Polaris Terminal manually",
                        // note: the handler for this action is a no-op
                        action: MainPageAction::DownloadUpdate,
                    }),
                ),
            }
        } else {
            (None, None)
        };

        let mut first_row = Flex::row()
            .with_cross_axis_alignment(CrossAxisAlignment::Start)
            .with_child(
                Shrinkable::new(
                    1.0,
                    Align::new(
                        Text::new_inline(
                            "Version".to_string(),
                            appearance.ui_font_family(),
                            REGULAR_TEXT_FONT_SIZE,
                        )
                        .with_color(faded_text_color)
                        .finish(),
                    )
                    .left()
                    .finish(),
                )
                .finish(),
            );
        if let Some(call_to_action_content) = call_to_action_content {
            first_row.add_child(
                appearance
                    .ui_builder()
                    .link(
                        call_to_action_content.text.into(),
                        None,
                        Some(Box::new(move |ctx| {
                            ctx.dispatch_typed_action(call_to_action_content.action.clone());
                        })),
                        self.version_info_cta_link_mouse_state.clone(),
                    )
                    .soft_wrap(false)
                    .build()
                    .finish(),
            );
        }

        let mut second_row = Flex::row()
            .with_cross_axis_alignment(CrossAxisAlignment::Start)
            .with_child(
                Shrinkable::new(
                    1.0,
                    Align::new(
                        Flex::row()
                            .with_cross_axis_alignment(CrossAxisAlignment::Start)
                            .with_child(
                                appearance
                                    .ui_builder()
                                    .copy_button(16., self.copy_version_button_mouse_state.clone())
                                    .build()
                                    .with_cursor(Cursor::PointingHand)
                                    .on_click(move |ctx, _, _| {
                                        ctx.dispatch_typed_action(WorkspaceAction::CopyVersion(
                                            version,
                                        ));
                                    })
                                    .finish(),
                            )
                            .with_child(
                                Container::new(
                                    Text::new_inline(
                                        version.to_string(),
                                        appearance.ui_font_family(),
                                        REGULAR_TEXT_FONT_SIZE,
                                    )
                                    .with_color(appearance.theme().active_ui_text_color().into())
                                    .finish(),
                                )
                                .with_margin_left(8.)
                                .finish(),
                            )
                            .finish(),
                    )
                    .left()
                    .finish(),
                )
                .finish(),
            );
        if let Some(status_content) = status_content {
            second_row.add_child(
                Text::new_inline(
                    status_content.text.to_string(),
                    appearance.ui_font_family(),
                    REGULAR_TEXT_FONT_SIZE,
                )
                .with_color(status_content.color)
                .finish(),
            );
        }

        let mut version_info = Flex::column();
        version_info.add_child(first_row.finish());
        version_info.add_child(
            Container::new(second_row.finish())
                .with_margin_top(5.)
                .finish(),
        );
        if let Some(note) = check_note {
            version_info.add_child(
                Container::new(
                    Text::new(note, appearance.ui_font_family(), REGULAR_TEXT_FONT_SIZE)
                        .with_color(faded_text_color)
                        .soft_wrap(true)
                        .finish(),
                )
                .with_margin_top(5.)
                .finish(),
            );
        }
        version_info.finish()
    }
}

impl SettingsWidget for VersionInfoWidget {
    type View = MainSettingsPageView;

    fn search_terms(&self) -> &str {
        "version update"
    }

    fn render(
        &self,
        _view: &Self::View,
        appearance: &Appearance,
        app: &AppContext,
    ) -> Box<dyn Element> {
        if let Some(version) = ChannelState::app_version() {
            Container::new(self.render_version_info(version, appearance, app))
                .with_margin_top(VERTICAL_MARGIN)
                .finish()
        } else {
            report_error!("Shouldn't render VersionInfoWidget without GIT_RELEASE_TAG");
            Empty::new().finish()
        }
    }
}

#[derive(Default)]
struct LogoutWidget {
    mouse_state: MouseStateHandle,
}

impl LogoutWidget {
    fn render_logout_button(&self, appearance: &Appearance) -> Box<dyn Element> {
        appearance
            .ui_builder()
            .button(ButtonVariant::Secondary, self.mouse_state.clone())
            .with_text_label(LOG_OUT_TEXT.into())
            .with_style(UiComponentStyles {
                font_size: Some(14.),
                padding: Some(Coords::uniform(8.).left(32.).right(32.)),
                ..Default::default()
            })
            .build()
            .on_click(|ctx, _, _| {
                ctx.dispatch_typed_action(WorkspaceAction::LogOut);
            })
            .finish()
    }
}

/// Widget displaying IAP credential state and a refresh button. Only
/// visible on staging channels where IAP is active.
#[cfg(not(target_family = "wasm"))]
#[derive(Default)]
struct IapCredentialsWidget {
    refresh_button_mouse_state: MouseStateHandle,
}

#[cfg(not(target_family = "wasm"))]
impl SettingsWidget for IapCredentialsWidget {
    type View = MainSettingsPageView;

    fn search_terms(&self) -> &str {
        "iap staging gcloud proxy credentials"
    }

    fn render(
        &self,
        _view: &Self::View,
        appearance: &Appearance,
        app: &AppContext,
    ) -> Box<dyn Element> {
        // `is_enabled()` gates widget registration in `MainSettingsPageView::new`,
        // so `state()` should be `Some` here; bail out defensively though.
        let Some(state) = IapManager::as_ref(app).state() else {
            return Empty::new().finish();
        };
        let ansi_red: ColorU = appearance.theme().terminal_colors().bright.red.into();
        let disabled: ColorU = appearance.theme().disabled_ui_text_color().into();
        let active: ColorU = appearance.theme().active_ui_text_color().into();
        let (status_text, status_color): (String, ColorU) = match &state {
            IapCredentialsState::Missing => ("Not yet loaded".to_string(), disabled),
            IapCredentialsState::Refreshing { .. } => ("Refreshing…".to_string(), active),
            IapCredentialsState::Loaded(cached) => {
                let remaining = cached
                    .expires_at
                    .saturating_duration_since(instant::Instant::now());
                let mins = remaining.as_secs() / 60;
                (format!("Loaded (refreshes in ~{mins}m)"), active)
            }
            IapCredentialsState::Failed { message, .. } => (format!("Failed: {message}"), ansi_red),
        };

        let is_refreshing = matches!(state, IapCredentialsState::Refreshing { .. });

        let label = Align::new(
            Text::new_inline(
                "Staging IAP credentials".to_string(),
                appearance.ui_font_family(),
                REGULAR_TEXT_FONT_SIZE,
            )
            .with_color(appearance.theme().active_ui_text_color().into())
            .finish(),
        )
        .left()
        .finish();

        let status = Container::new(
            appearance
                .ui_builder()
                .paragraph(status_text)
                .with_style(UiComponentStyles {
                    font_color: Some(status_color),
                    font_size: Some(REGULAR_TEXT_FONT_SIZE),
                    ..Default::default()
                })
                .build()
                .finish(),
        )
        .with_margin_top(4.)
        .finish();

        let refresh_button = appearance
            .ui_builder()
            .button(
                ButtonVariant::Secondary,
                self.refresh_button_mouse_state.clone(),
            )
            .with_text_label(if is_refreshing {
                "Refreshing…".into()
            } else {
                "Refresh".into()
            })
            .with_style(UiComponentStyles {
                font_size: Some(12.),
                padding: Some(Coords::uniform(6.).left(16.).right(16.)),
                ..Default::default()
            })
            .build()
            .on_click(|ctx, _, _| {
                ctx.dispatch_typed_action(MainPageAction::RefreshIapCredentials);
            })
            .finish();

        let button_row = Container::new(Align::new(refresh_button).left().finish())
            .with_margin_top(8.)
            .finish();

        Container::new(
            Flex::column()
                .with_cross_axis_alignment(CrossAxisAlignment::Start)
                .with_child(label)
                .with_child(status)
                .with_child(button_row)
                .finish(),
        )
        .with_margin_top(VERTICAL_MARGIN)
        .finish()
    }
}

impl SettingsWidget for LogoutWidget {
    type View = MainSettingsPageView;

    fn search_terms(&self) -> &str {
        "sign out log out logout"
    }

    fn should_render(&self, app: &AppContext) -> bool {
        !AuthStateProvider::as_ref(app)
            .get()
            .is_anonymous_or_logged_out()
    }

    fn render(
        &self,
        _view: &Self::View,
        appearance: &Appearance,
        _app: &AppContext,
    ) -> Box<dyn Element> {
        Container::new(
            Align::new(self.render_logout_button(appearance))
                .left()
                .finish(),
        )
        .with_margin_top(VERTICAL_MARGIN)
        .finish()
    }
}

impl SettingsPageMeta for MainSettingsPageView {
    fn section() -> SettingsSection {
        SettingsSection::Account
    }

    fn should_render(&self, _ctx: &AppContext) -> bool {
        true
    }

    fn on_page_selected(&mut self, _: bool, ctx: &mut ViewContext<Self>) {
        // We want to immediately see if the user is part of a workspace rather than wait for the next poll.
        std::mem::drop(
            TeamUpdateManager::handle(ctx)
                .update(ctx, |manager, ctx| manager.refresh_workspace_metadata(ctx)),
        );
    }

    fn update_filter(&mut self, query: &SearchQuery, ctx: &mut ViewContext<Self>) -> MatchData {
        self.page.update_filter(query, ctx)
    }

    fn scroll_to_widget(&mut self, widget_id: &'static str) {
        self.page.scroll_to_widget(widget_id)
    }

    fn clear_highlighted_widget(&mut self) {
        self.page.clear_highlighted_widget();
    }
}

impl From<ViewHandle<MainSettingsPageView>> for SettingsPageViewHandle {
    fn from(view_handle: ViewHandle<MainSettingsPageView>) -> Self {
        SettingsPageViewHandle::Main(view_handle)
    }
}

/// "Let Polaris control this terminal": off, the signed-in Polaris can only see
/// this terminal; on, it can also type and act in it. Shown once signed in.
#[cfg(feature = "local_fs")]
#[derive(Default)]
struct PolarisControlWidget {
    switch_state: SwitchStateHandle,
}

#[cfg(feature = "local_fs")]
impl SettingsWidget for PolarisControlWidget {
    type View = MainSettingsPageView;

    fn search_terms(&self) -> &str {
        "polaris control remote relay type typing allow permission"
    }

    fn should_render(&self, app: &AppContext) -> bool {
        PolarisSignIn::account(app).is_some()
    }

    fn render(
        &self,
        _view: &Self::View,
        appearance: &Appearance,
        app: &AppContext,
    ) -> Box<dyn Element> {
        let allowed = PolarisControlSettings::as_ref(app).allows_changes();
        let description = if allowed {
            "Your Polaris can see this terminal, type in it and open or close tabs and panes."
        } else {
            "Your Polaris can see this terminal but not type in it or change it."
        };
        Container::new(render_body_item::<MainPageAction>(
            "Let Polaris control this terminal".into(),
            None,
            LocalOnlyIconState::Hidden,
            ToggleState::Enabled,
            appearance,
            appearance
                .ui_builder()
                .switch(self.switch_state.clone())
                .check(allowed)
                .build()
                .on_click(move |ctx, _, _| {
                    ctx.dispatch_typed_action(MainPageAction::TogglePolarisControl)
                })
                .finish(),
            Some(description.to_owned()),
        ))
        .with_margin_top(VERTICAL_MARGIN)
        .finish()
    }
}

/// The Polaris CLI (`plr`): installed from the signed-in instance when this
/// computer does not have it yet.
#[cfg(feature = "local_fs")]
#[derive(Default)]
struct PolarisCliInstallWidget {
    install_button: MouseStateHandle,
}

#[cfg(feature = "local_fs")]
impl SettingsWidget for PolarisCliInstallWidget {
    type View = MainSettingsPageView;

    fn search_terms(&self) -> &str {
        "polaris cli plr command line install"
    }

    fn render(
        &self,
        _view: &Self::View,
        appearance: &Appearance,
        app: &AppContext,
    ) -> Box<dyn Element> {
        let origin = PolarisSignIn::account(app).map(|account| account.origin);
        let row = crate::polaris_cli::install_row(
            crate::polaris_cli::is_installed(),
            origin.as_deref(),
            crate::polaris_cli::Platform::current(),
        );
        let button = appearance
            .ui_builder()
            .button(ButtonVariant::Secondary, self.install_button.clone())
            .with_text_label(row.label.to_owned());
        let button = if row.command.is_some() {
            button
                .build()
                .on_click(|ctx, _, _| ctx.dispatch_typed_action(MainPageAction::InstallPolarisCli))
                .finish()
        } else {
            button.disabled().build().finish()
        };
        Container::new(render_body_item::<MainPageAction>(
            "Polaris CLI".into(),
            None,
            LocalOnlyIconState::Hidden,
            ToggleState::Enabled,
            appearance,
            button,
            Some(row.description.to_owned()),
        ))
        .with_margin_top(VERTICAL_MARGIN)
        .finish()
    }
}

/// Where a signed-in terminal stands, with the address the relay is on when it
/// is not the usual one and the addresses it would not use.
#[cfg(feature = "local_fs")]
fn signed_in_words(origin: &str, app: &AppContext) -> String {
    let mut words = format!("Signed in to {origin}.");
    if !app.has_singleton_model::<crate::local_control::PolarisRelay>() {
        return words;
    }
    let address = crate::local_control::PolarisRelay::as_ref(app).address();
    if let Some(local) = &address.local {
        words.push_str(&format!(
            " {} ({local}).",
            polaris_instance::USING_LOCAL_WORDS
        ));
    }
    for refused in &address.refused {
        words.push(' ');
        words.push_str(&polaris_instance::refused_words(refused));
    }
    for untrusted in &address.untrusted {
        words.push_str(&format!(
            " {untrusted} has a certificate this computer does not trust, so it was not used."
        ));
    }
    words
}

/// The Polaris account this terminal signs in to: the address, the code to
/// approve while a sign-in is open, and Sign out once it is signed in.
#[cfg(feature = "local_fs")]
#[derive(Default)]
struct PolarisAccountWidget {
    primary_button: MouseStateHandle,
    secondary_button: MouseStateHandle,
    copy_button: MouseStateHandle,
    code_selection: SelectionHandle,
}

#[cfg(feature = "local_fs")]
impl PolarisAccountWidget {
    /// The code to approve, large and selectable, with copying it, opening the
    /// page again and giving up.
    fn waiting_code(
        &self,
        view: &MainSettingsPageView,
        appearance: &Appearance,
        user_code: &str,
        approve_url: &str,
    ) -> Box<dyn Element> {
        let shown = crate::polaris_sign_in::grouped_code(user_code);
        let code = Text::new_inline(
            shown.clone(),
            appearance.monospace_font_family(),
            SIGN_IN_CODE_FONT_SIZE,
        )
        .with_style(Properties::default().weight(Weight::Bold))
        .with_color(appearance.theme().active_ui_text_color().into())
        .with_selectable(true)
        .finish();
        // Selecting copies, as it does in the terminal itself.
        let code = SelectableArea::new(
            self.code_selection.clone(),
            |selected, ctx, _| {
                if let Some(text) = selected.selection.filter(|text| !text.is_empty()) {
                    ctx.dispatch_typed_action(MainPageAction::PolarisCopyCode(text));
                }
            },
            code,
        )
        .finish();

        let copied = view.polaris_copied.as_deref() == Some(shown.as_str());
        let copy = appearance
            .ui_builder()
            .button(ButtonVariant::Secondary, self.copy_button.clone())
            .with_text_label(if copied { "Copied" } else { "Copy code" }.to_owned())
            .build()
            .on_click(move |ctx, _, _| {
                ctx.dispatch_typed_action(MainPageAction::PolarisCopyCode(shown.clone()))
            })
            .finish();

        let buttons = Flex::row()
            .with_cross_axis_alignment(CrossAxisAlignment::Center)
            .with_child(copy)
            .with_child(
                Container::new(self.button(
                    appearance,
                    true,
                    "Open the page again",
                    Some(MainPageAction::OpenUrl(approve_url.to_owned())),
                ))
                .with_margin_left(8.)
                .finish(),
            )
            .with_child(
                Container::new(self.button(
                    appearance,
                    false,
                    "Cancel",
                    Some(MainPageAction::PolarisCancelSignIn),
                ))
                .with_margin_left(8.)
                .finish(),
            )
            .finish();

        Flex::column()
            .with_cross_axis_alignment(CrossAxisAlignment::Start)
            .with_child(Container::new(code).with_margin_bottom(8.).finish())
            .with_child(buttons)
            .finish()
    }

    fn button(
        &self,
        appearance: &Appearance,
        primary: bool,
        label: &str,
        action: Option<MainPageAction>,
    ) -> Box<dyn Element> {
        let (variant, mouse_state) = if primary {
            (ButtonVariant::Accent, self.primary_button.clone())
        } else {
            (ButtonVariant::Secondary, self.secondary_button.clone())
        };
        let button = appearance
            .ui_builder()
            .button(variant, mouse_state)
            .with_text_label(label.to_owned());
        match action {
            Some(action) => button
                .build()
                .on_click(move |ctx, _, _| ctx.dispatch_typed_action(action.clone()))
                .finish(),
            None => button.disabled().build().finish(),
        }
    }
}

#[cfg(feature = "local_fs")]
impl SettingsWidget for PolarisAccountWidget {
    type View = MainSettingsPageView;

    fn search_terms(&self) -> &str {
        "polaris account sign in sign out log in address instance server"
    }

    fn render(
        &self,
        view: &Self::View,
        appearance: &Appearance,
        app: &AppContext,
    ) -> Box<dyn Element> {
        let row = |first: Box<dyn Element>, second: Box<dyn Element>| {
            Flex::row()
                .with_cross_axis_alignment(CrossAxisAlignment::Center)
                .with_child(first)
                .with_child(Container::new(second).with_margin_left(8.).finish())
                .finish()
        };
        let address_input = || {
            ConstrainedBox::new(
                appearance
                    .ui_builder()
                    .text_input(view.polaris_address.clone())
                    .with_style(UiComponentStyles {
                        padding: Some(Coords::uniform(6.)),
                        ..Default::default()
                    })
                    .build()
                    .finish(),
            )
            .with_width(240.)
            .finish()
        };

        let label_input = || {
            ConstrainedBox::new(
                appearance
                    .ui_builder()
                    .text_input(view.polaris_host_label.clone())
                    .with_style(UiComponentStyles {
                        padding: Some(Coords::uniform(6.)),
                        ..Default::default()
                    })
                    .build()
                    .finish(),
            )
            .with_width(240.)
            .finish()
        };

        let sign_in = PolarisSignIn::as_ref(app);
        let state = sign_in.state();
        let hosts = PolarisSignIn::hosts(app);
        let signing_in = matches!(state, SignInState::Checking | SignInState::Waiting { .. });
        let (description, child) = if let (Some(account), false) =
            (PolarisSignIn::account(app), signing_in)
        {
            let text_color = appearance.theme().active_ui_text_color().into_solid();
            let mut list = Flex::column();
            for host in &hosts.hosts {
                let active = hosts.active.as_deref() == Some(host.id.as_str());
                let words = format!(
                    "{}{} - {}",
                    host.display_name(),
                    if active { " (in use)" } else { "" },
                    crate::polaris_sign_in::host_summary(&sign_in.status(&host.id)),
                );
                let mut buttons = Flex::row().with_cross_axis_alignment(CrossAxisAlignment::Center);
                if !active {
                    buttons.add_child(
                        Container::new(self.button(
                            appearance,
                            false,
                            "Switch",
                            Some(MainPageAction::PolarisSwitchHost(host.id.clone())),
                        ))
                        .with_margin_left(8.)
                        .finish(),
                    );
                }
                buttons.add_child(
                    Container::new(self.button(
                        appearance,
                        false,
                        "Sign out",
                        Some(MainPageAction::PolarisRemoveHost(host.id.clone())),
                    ))
                    .with_margin_left(8.)
                    .finish(),
                );
                list.add_child(
                    Container::new(
                        Flex::row()
                            .with_cross_axis_alignment(CrossAxisAlignment::Center)
                            .with_child(
                                Shrinkable::new(
                                    1.,
                                    Text::new(
                                        words,
                                        appearance.ui_font_family(),
                                        REGULAR_TEXT_FONT_SIZE,
                                    )
                                    .with_color(text_color)
                                    .soft_wrap(true)
                                    .finish(),
                                )
                                .finish(),
                            )
                            .with_child(buttons.finish())
                            .finish(),
                    )
                    .with_margin_bottom(8.)
                    .finish(),
                );
            }
            if let Some(active) = hosts.active.clone() {
                list.add_child(
                    Container::new(row(
                        label_input(),
                        self.button(
                            appearance,
                            false,
                            "Rename",
                            Some(MainPageAction::PolarisRenameHost(active)),
                        ),
                    ))
                    .with_margin_bottom(8.)
                    .finish(),
                );
            }
            list.add_child(row(
                address_input(),
                self.button(
                    appearance,
                    true,
                    "Add host",
                    Some(MainPageAction::PolarisSignIn),
                ),
            ));
            let mut words = signed_in_words(&account.origin, app);
            if let SignInState::Failed(reason) = state {
                words = format!("{reason} {words}");
            }
            (words, list.finish())
        } else {
            match state {
                SignInState::Checking => (
                    "Opening a sign-in on your Polaris...".to_owned(),
                    row(
                        address_input(),
                        self.button(appearance, true, "Signing in...", None),
                    ),
                ),
                SignInState::Waiting {
                    user_code,
                    approve_url,
                } => (
                    "Approve this code in Polaris Desktop or on the page that opened in your browser."
                        .to_owned(),
                    self.waiting_code(view, appearance, user_code, approve_url),
                ),
                SignInState::Idle | SignInState::Failed(_) => (
                    match state {
                        SignInState::Failed(reason) => reason.clone(),
                        _ => "The address you open Polaris at in the browser.".to_owned(),
                    },
                    row(
                        address_input(),
                        self.button(
                            appearance,
                            true,
                            "Sign in",
                            Some(MainPageAction::PolarisSignIn),
                        ),
                    ),
                ),
            }
        };

        Container::new(render_body_item::<MainPageAction>(
            "Polaris".into(),
            None,
            LocalOnlyIconState::Hidden,
            ToggleState::Enabled,
            appearance,
            child,
            Some(description),
        ))
        .with_margin_top(VERTICAL_MARGIN)
        .finish()
    }
}
