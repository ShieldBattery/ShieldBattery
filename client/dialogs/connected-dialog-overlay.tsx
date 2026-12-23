import { Immutable } from 'immer'
import { useAtomValue } from 'jotai'
import { AnimatePresence, Transition, Variants } from 'motion/react'
import * as m from 'motion/react-m'
import React, { Activity, useEffect, useEffectEvent, useState } from 'react'
import ReactDOM from 'react-dom'
import styled from 'styled-components'
import { isActivatingClick } from '../dom/activating-click'
import { useIsDocumentVisible } from '../dom/document-visibility'
import { FocusTrap } from '../dom/focus-trap'
import { useExternalElement } from '../dom/use-external-element-ref'
import { KeyListenerBoundary } from '../keyboard/key-listener'
import { isInDraftAtom } from '../matchmaking/draft-atoms'
import { DialogContext } from '../material/dialog'
import { isHandledDismissalEvent } from '../material/dismissal-events'
import { zIndexDialogScrim } from '../material/zindex'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { dialogScrimOpacity } from '../styles/colors'
import { closeDialogById } from './action-creators'
import { DialogState } from './dialog-reducer'
import { DialogType } from './dialog-type'
import { MarkdownDialog } from './markdown-dialog'
import { SimpleDialog } from './simple-dialog'

const LaunchingGameDialog = React.lazy(async () => ({
  default: (await import('../active-game/launching-game-dialog')).LaunchingGameDialog,
}))
const EmailVerificationDialog = React.lazy(async () => ({
  default: (await import('../auth/email-verification-dialog')).EmailVerificationDialog,
}))
const AdminCloseChannelDialog = React.lazy(async () => ({
  default: (await import('../chat/admin/admin-channel-dialogs')).AdminCloseChannelDialog,
}))
const AdminDeleteChannelDialog = React.lazy(async () => ({
  default: (await import('../chat/admin/admin-channel-dialogs')).AdminDeleteChannelDialog,
}))
const AdminRenameChannelDialog = React.lazy(async () => ({
  default: (await import('../chat/admin/admin-channel-dialogs')).AdminRenameChannelDialog,
}))
const BugReportDialog = React.lazy(async () => ({
  default: (await import('../bugs/bug-report-dialog')).BugReportDialog,
}))
const ChannelDeleteMessageDialog = React.lazy(async () => ({
  default: (await import('../chat/delete-message-dialog')).ChannelDeleteMessageDialog,
}))
const ChannelBanUserDialog = React.lazy(async () => ({
  default: (await import('../chat/channel-ban-user-dialog')).ChannelBanUserDialog,
}))
const ChannelCreateConfirmation = React.lazy(async () => ({
  default: (await import('../chat/channel-create-confirmation-dialog')).ChannelCreateConfirmation,
}))
const ChannelKickUserConfirmation = React.lazy(async () => ({
  default: (await import('../chat/channel-kick-user-dialog')).ChannelKickUserConfirmation,
}))
const ChannelLeaveConfirmation = React.lazy(async () => ({
  default: (await import('../chat/channel-leave-dialog')).ChannelLeaveConfirmation,
}))
const ChannelInviteLinkDialog = React.lazy(async () => ({
  default: (await import('../chat/channel-invite-link-dialog')).ChannelInviteLinkDialog,
}))
const ChannelUserPermissionsDialog = React.lazy(async () => ({
  default: (await import('../chat/channel-settings/user-permissions-settings'))
    .ChannelUserPermissionsDialog,
}))
const ChannelTransferOwnershipDialog = React.lazy(async () => ({
  default: (await import('../chat/channel-transfer-ownership-dialog'))
    .ChannelTransferOwnershipDialog,
}))
const ChannelUnbanUserConfirmation = React.lazy(async () => ({
  default: (await import('../chat/channel-unban-user-dialog')).ChannelUnbanUserConfirmation,
}))
const ChatCommandHelpDialog = React.lazy(async () => ({
  default: (await import('../messaging/commands/chat-command-help-dialog')).ChatCommandHelpDialog,
}))
const DownloadDialog = React.lazy(() => import('../download/download-dialog'))
const ReportGameDialog = React.lazy(async () => ({
  default: (await import('../games/report-game-dialog')).ReportGameDialog,
}))
const RulesDialog = React.lazy(async () => ({
  default: (await import('../rules/rules')).RulesDialog,
}))
const PunishFromReportDialog = React.lazy(async () => ({
  default: (await import('../games/punish-from-report-dialog')).PunishFromReportDialog,
}))
const RefundGamePointsDialog = React.lazy(async () => ({
  default: (await import('../games/refund-game-points-dialog')).RefundGamePointsDialog,
}))
const ResolveGameResultsDialog = React.lazy(async () => ({
  default: (await import('../games/resolve-game-dialog')).ResolveGameResultsDialog,
}))
const LeagueExplainerDialog = React.lazy(async () => ({
  default: (await import('../leagues/league-explainer')).LeagueExplainerDialog,
}))
const LeaveLeagueDialog = React.lazy(async () => ({
  default: (await import('../leagues/leave-league-dialog')).LeaveLeagueDialog,
}))
const JoinCodeDialog = React.lazy(async () => ({
  default: (await import('../lobbies/join-code-dialog')).JoinCodeDialog,
}))
const LobbyLeaveAndCreateDialog = React.lazy(async () => ({
  default: (await import('../lobbies/lobby-leave-and-create-dialog')).LobbyLeaveAndCreateDialog,
}))
const LobbyLeaveAndJoinDialog = React.lazy(async () => ({
  default: (await import('../lobbies/lobby-leave-and-join-dialog')).LobbyLeaveAndJoinDialog,
}))
const ImageViewerDialog = React.lazy(async () => ({
  default: (await import('../markdown/image-viewer-dialog')).ImageViewerDialog,
}))
const GameVerificationFailedDialog = React.lazy(async () => ({
  default: (await import('../starcraft/game-verification-failed-dialog'))
    .GameVerificationFailedDialog,
}))
const GraphicsDeviceLostDialog = React.lazy(async () => ({
  default: (await import('../starcraft/graphics-device-lost-dialog')).GraphicsDeviceLostDialog,
}))
const MapCollectionCreateDialog = React.lazy(async () => ({
  default: (await import('../maps/map-collection-dialogs')).MapCollectionCreateDialog,
}))
const MapCollectionDeleteDialog = React.lazy(async () => ({
  default: (await import('../maps/map-collection-dialogs')).MapCollectionDeleteDialog,
}))
const MapCollectionEditDialog = React.lazy(async () => ({
  default: (await import('../maps/map-collection-dialogs')).MapCollectionEditDialog,
}))
const MapCollectionHideDialog = React.lazy(async () => ({
  default: (await import('../maps/map-collection-dialogs')).MapCollectionHideDialog,
}))
const MapCollectionReportDialog = React.lazy(async () => ({
  default: (await import('../maps/map-collection-dialogs')).MapCollectionReportDialog,
}))
const MapDelistDialog = React.lazy(async () => ({
  default: (await import('../maps/map-delist-dialog')).MapDelistDialog,
}))
const MapDownloadDialog = React.lazy(async () => ({
  default: (await import('../maps/map-download-dialog')).MapDownloadDialog,
}))
const MapFamilyActionDialog = React.lazy(async () => ({
  default: (await import('../maps/map-family-action-dialog')).MapFamilyActionDialog,
}))
const MapFamilyReportDialog = React.lazy(async () => ({
  default: (await import('../maps/map-family-report-dialog')).MapFamilyReportDialog,
}))
const MapFileLinkDialog = React.lazy(async () => ({
  default: (await import('../maps/map-publish-dialog')).MapFileLinkDialog,
}))
const MapFileUnlinkDialog = React.lazy(async () => ({
  default: (await import('../maps/map-publish-dialog')).MapFileUnlinkDialog,
}))
const MapOwnerAddFileDialog = React.lazy(async () => ({
  default: (await import('../maps/map-owner-dialogs')).MapOwnerAddFileDialog,
}))
const MapOwnerClaimDialog = React.lazy(async () => ({
  default: (await import('../maps/map-owner-dialogs')).MapOwnerClaimDialog,
}))
const MapOwnerEditDialog = React.lazy(async () => ({
  default: (await import('../maps/map-owner-dialogs')).MapOwnerEditDialog,
}))
const MapOwnerRelinquishDialog = React.lazy(async () => ({
  default: (await import('../maps/map-owner-dialogs')).MapOwnerRelinquishDialog,
}))
const MapFeatureDialog = React.lazy(async () => ({
  default: (await import('../maps/map-feature-dialog')).MapFeatureDialog,
}))
const MapFeatureRemoveDialog = React.lazy(async () => ({
  default: (await import('../maps/map-feature-dialog')).MapFeatureRemoveDialog,
}))
const MapPublishDialog = React.lazy(async () => ({
  default: (await import('../maps/map-publish-dialog')).MapPublishDialog,
}))
const MapTagsDialog = React.lazy(async () => ({
  default: (await import('../maps/map-tags-dialog')).MapTagsDialog,
}))
const MapUploadConfirmDialog = React.lazy(async () => ({
  default: (await import('../maps/map-upload-confirm-dialog')).MapUploadConfirmDialog,
}))
const MapTagEditDialog = React.lazy(async () => ({
  default: (await import('../maps/admin-map-tag-dialogs')).MapTagEditDialog,
}))
const MapTagDeleteDialog = React.lazy(async () => ({
  default: (await import('../maps/admin-map-tag-dialogs')).MapTagDeleteDialog,
}))
const MapPreviewDialog = React.lazy(async () => ({
  default: (await import('../maps/map-preview')).MapPreviewDialog,
}))
const AcceptMatchDialog = React.lazy(async () => ({
  default: (await import('../matchmaking/accept-match-dialog')).AcceptMatchDialog,
}))
const FailedToAcceptMatchDialog = React.lazy(async () => ({
  default: (await import('../matchmaking/accept-match-dialog')).FailedToAcceptMatchDialog,
}))
const FindMatchSettingsDialog = React.lazy(async () => ({
  default: (await import('../matchmaking/find-match-settings-dialog')).FindMatchSettingsDialog,
}))
const MatchCanceledDialog = React.lazy(async () => ({
  default: (await import('../matchmaking/match-canceled-dialog')).MatchCanceledDialog,
}))
const MatchmakingBannedDialog = React.lazy(async () => ({
  default: (await import('../matchmaking/matchmaking-banned-dialog')).MatchmakingBannedDialog,
}))
const NewsPostDeleteConfirmation = React.lazy(async () => ({
  default: (await import('../news/news-post-delete-dialog')).NewsPostDeleteConfirmation,
}))
const NewsPostSettingsDialog = React.lazy(async () => ({
  default: (await import('../admin/news-post-settings-dialog')).NewsPostSettingsDialog,
}))
const PostMatchDialog = React.lazy(async () => ({
  default: (await import('../matchmaking/post-match-dialog')).PostMatchDialog,
}))
const ExternalLinkDialog = React.lazy(async () => ({
  default: (await import('../navigation/external-link-dialog')).ExternalLinkDialog,
}))
const AcceptableUseDialog = React.lazy(async () => ({
  default: (await import('../policies/policy-displays')).AcceptableUseDialog,
}))
const PrivacyPolicyDialog = React.lazy(async () => ({
  default: (await import('../policies/policy-displays')).PrivacyPolicyDialog,
}))
const TermsOfServiceDialog = React.lazy(async () => ({
  default: (await import('../policies/policy-displays')).TermsOfServiceDialog,
}))
const TitlePickerDialog = React.lazy(async () => ({
  default: (await import('../titles/title-picker-dialog')).TitlePickerDialog,
}))
const CreatePlaylistDialog = React.lazy(async () => ({
  default: (await import('../replays/playlist-dialogs')).CreatePlaylistDialog,
}))
const DeletePlaylistDialog = React.lazy(async () => ({
  default: (await import('../replays/playlist-dialogs')).DeletePlaylistDialog,
}))
const DiscordActivityPromptDialog = React.lazy(async () => ({
  default: (await import('../discord/discord-activity-prompt')).DiscordActivityPromptDialog,
}))
const RenamePlaylistDialog = React.lazy(async () => ({
  default: (await import('../replays/playlist-dialogs')).RenamePlaylistDialog,
}))
const CampaignAddScenariosDialog = React.lazy(async () => ({
  default: (await import('../scenarios/campaign-dialogs')).CampaignAddScenariosDialog,
}))
const CampaignCreateDialog = React.lazy(async () => ({
  default: (await import('../scenarios/campaign-dialogs')).CampaignCreateDialog,
}))
const CampaignDeleteDialog = React.lazy(async () => ({
  default: (await import('../scenarios/campaign-dialogs')).CampaignDeleteDialog,
}))
const CampaignDelistDialog = React.lazy(async () => ({
  default: (await import('../scenarios/campaign-dialogs')).CampaignDelistDialog,
}))
const CampaignEditDialog = React.lazy(async () => ({
  default: (await import('../scenarios/campaign-dialogs')).CampaignEditDialog,
}))
const CampaignPublishDialog = React.lazy(async () => ({
  default: (await import('../scenarios/campaign-dialogs')).CampaignPublishDialog,
}))
const CampaignReportDialog = React.lazy(async () => ({
  default: (await import('../scenarios/campaign-dialogs')).CampaignReportDialog,
}))
const SandboxReplaceConfirmation = React.lazy(async () => ({
  default: (await import('../sandbox/sandbox-replace-confirmation-dialog'))
    .SandboxReplaceConfirmation,
}))
const ScenarioDeleteDialog = React.lazy(async () => ({
  default: (await import('../scenarios/scenario-dialogs')).ScenarioDeleteDialog,
}))
const ScenarioDelistDialog = React.lazy(async () => ({
  default: (await import('../scenarios/scenario-dialogs')).ScenarioDelistDialog,
}))
const ScenarioDescriptionDialog = React.lazy(async () => ({
  default: (await import('../scenarios/scenario-dialogs')).ScenarioDescriptionDialog,
}))
const ScenarioPublishDialog = React.lazy(async () => ({
  default: (await import('../scenarios/scenario-dialogs')).ScenarioPublishDialog,
}))
const ScenarioRenameDialog = React.lazy(async () => ({
  default: (await import('../scenarios/scenario-dialogs')).ScenarioRenameDialog,
}))
const ScenarioReportDialog = React.lazy(async () => ({
  default: (await import('../scenarios/scenario-dialogs')).ScenarioReportDialog,
}))
const ReplayInfoDialog = React.lazy(async () => ({
  default: (await import('../replays/replay-info-display')).ReplayInfoDialog,
}))
const ReplayLoadDialog = React.lazy(async () => ({
  default: (await import('../replays/replay-load-dialog')).ReplayLoadDialog,
}))
const BattleNetSettingsCopyDialog = React.lazy(async () => ({
  default: (await import('../settings/game/battle-net-copy-dialog')).BattleNetSettingsCopyDialog,
}))
const HotkeyRebindDialog = React.lazy(async () => ({
  default: (await import('../settings/game/hotkeys/rebind-dialog')).HotkeyRebindDialog,
}))
const HotkeyRestoreDefaultsDialog = React.lazy(async () => ({
  default: (await import('../settings/game/hotkeys/restore-defaults-dialog'))
    .HotkeyRestoreDefaultsDialog,
}))
const GameDefaultsApplyDialog = React.lazy(async () => ({
  default: (await import('../settings/game/game-defaults-apply-dialog')).GameDefaultsApplyDialog,
}))
const GameDefaultsFirstRunDialog = React.lazy(async () => ({
  default: (await import('../settings/game/game-defaults-first-run-dialog'))
    .GameDefaultsFirstRunDialog,
}))
const ChangeDisplayNameDialog = React.lazy(async () => ({
  default: (await import('../settings/user/account-settings')).ChangeDisplayNameDialog,
}))
const ChangeEmailDialog = React.lazy(async () => ({
  default: (await import('../settings/user/account-settings')).ChangeEmailDialog,
}))
const ChangeLoginNameDialog = React.lazy(async () => ({
  default: (await import('../settings/user/account-settings')).ChangeLoginNameDialog,
}))
const ChangePasswordDialog = React.lazy(async () => ({
  default: (await import('../settings/user/account-settings')).ChangePasswordDialog,
}))
const DeleteAccountDialog = React.lazy(async () => ({
  default: (await import('../settings/user/delete-account-dialog')).DeleteAccountDialog,
}))
const ShieldBatteryHealthDialog = React.lazy(async () => ({
  default: (await import('../starcraft/shieldbattery-health')).ShieldBatteryHealthDialog,
}))
const StarcraftHealthCheckupDialog = React.lazy(async () => ({
  default: (await import('../starcraft/starcraft-health')).StarcraftHealthCheckupDialog,
}))
const RemoveUserAvatarDialog = React.lazy(async () => ({
  default: (await import('../users/remove-user-avatar-dialog')).RemoveUserAvatarDialog,
}))
const StaffNoteDeleteConfirmation = React.lazy(async () => ({
  default: (await import('../users/admin/staff-note-delete-dialog')).StaffNoteDeleteConfirmation,
}))
const TwitchRemoveLiveStreamConfirmation = React.lazy(async () => ({
  default: (await import('../twitch/remove-live-stream-dialog')).TwitchRemoveLiveStreamConfirmation,
}))
const Scrim = styled(m.div)`
  position: fixed;
  left: 0;
  top: var(--sb-system-bar-height, 0);
  right: 0;
  bottom: 0;

  background: var(--theme-dialog-scrim);
  z-index: ${zIndexDialogScrim};

  -webkit-app-region: no-drag;
`

const noop = () => {}

function getDialog(dialogType: DialogType): {
  component: React.ComponentType<any>
  modal?: boolean
} {
  switch (dialogType) {
    case DialogType.AcceptMatch:
      return { component: AcceptMatchDialog }
    case DialogType.AcceptableUse:
      return { component: AcceptableUseDialog }
    case DialogType.AdminCloseChannel:
      return { component: AdminCloseChannelDialog }
    case DialogType.AdminDeleteChannel:
      return { component: AdminDeleteChannelDialog }
    case DialogType.AdminRenameChannel:
      return { component: AdminRenameChannelDialog }
    case DialogType.BugReport:
      return { component: BugReportDialog }
    case DialogType.ChangeDisplayName:
      return { component: ChangeDisplayNameDialog }
    case DialogType.ChangeEmail:
      return { component: ChangeEmailDialog }
    case DialogType.ChangeLoginName:
      return { component: ChangeLoginNameDialog }
    case DialogType.ChangePassword:
      return { component: ChangePasswordDialog }
    case DialogType.ChannelBanUser:
      return { component: ChannelBanUserDialog }
    case DialogType.ChannelCreateConfirmation:
      return { component: ChannelCreateConfirmation }
    case DialogType.ChannelDeleteMessage:
      return { component: ChannelDeleteMessageDialog }
    case DialogType.ChannelKickUserConfirmation:
      return { component: ChannelKickUserConfirmation }
    case DialogType.ChannelLeaveConfirmation:
      return { component: ChannelLeaveConfirmation }
    case DialogType.ChannelTransferOwnership:
      return { component: ChannelTransferOwnershipDialog }
    case DialogType.ChannelInviteLink:
      return { component: ChannelInviteLinkDialog }
    case DialogType.ChannelUnbanUser:
      return { component: ChannelUnbanUserConfirmation }
    case DialogType.ChannelUserPermissions:
      return { component: ChannelUserPermissionsDialog }
    case DialogType.ChatCommandHelp:
      return { component: ChatCommandHelpDialog }
    case DialogType.CreatePlaylist:
      return { component: CreatePlaylistDialog }
    case DialogType.DeleteAccount:
      return { component: DeleteAccountDialog }
    case DialogType.DeletePlaylist:
      return { component: DeletePlaylistDialog }
    case DialogType.DiscordActivityPrompt:
      // Modal, so a click outside it can't close it without going through its own cancel, which
      // records the closing as declining.
      return { component: DiscordActivityPromptDialog, modal: true }
    case DialogType.Download:
      return { component: DownloadDialog }
    case DialogType.EmailVerification:
      return { component: EmailVerificationDialog }
    case DialogType.ExternalLink:
      return { component: ExternalLinkDialog }
    case DialogType.FailedToAcceptMatch:
      return { component: FailedToAcceptMatchDialog }
    case DialogType.FindMatchSettings:
      return { component: FindMatchSettingsDialog }
    case DialogType.BattleNetSettingsCopy:
      return { component: BattleNetSettingsCopyDialog }
    case DialogType.GameDefaultsApply:
      return { component: GameDefaultsApplyDialog }
    case DialogType.GameDefaultsFirstRun:
      return { component: GameDefaultsFirstRunDialog, modal: true }
    case DialogType.JoinCode:
      return { component: JoinCodeDialog }
    case DialogType.LaunchingGame:
      return { component: LaunchingGameDialog, modal: true }
    case DialogType.LeagueExplainer:
      return { component: LeagueExplainerDialog }
    case DialogType.LeaveLeague:
      return { component: LeaveLeagueDialog }
    case DialogType.LobbyLeaveAndCreate:
      return { component: LobbyLeaveAndCreateDialog }
    case DialogType.LobbyLeaveAndJoin:
      return { component: LobbyLeaveAndJoinDialog }
    case DialogType.HotkeyRebind:
      return { component: HotkeyRebindDialog }
    case DialogType.HotkeyRestoreDefaults:
      return { component: HotkeyRestoreDefaultsDialog }
    case DialogType.ImageViewer:
      return { component: ImageViewerDialog }
    case DialogType.MapCollectionCreate:
      return { component: MapCollectionCreateDialog }
    case DialogType.MapCollectionDelete:
      return { component: MapCollectionDeleteDialog }
    case DialogType.MapCollectionEdit:
      return { component: MapCollectionEditDialog }
    case DialogType.MapCollectionHide:
      return { component: MapCollectionHideDialog }
    case DialogType.MapCollectionReport:
      return { component: MapCollectionReportDialog }
    case DialogType.MapDelist:
      return { component: MapDelistDialog }
    case DialogType.MapDownload:
      return { component: MapDownloadDialog, modal: true }
    case DialogType.MapFamilyAction:
      return { component: MapFamilyActionDialog }
    case DialogType.MapFamilyReport:
      return { component: MapFamilyReportDialog }
    case DialogType.MapFeature:
      return { component: MapFeatureDialog }
    case DialogType.MapFeatureRemove:
      return { component: MapFeatureRemoveDialog }
    case DialogType.MapFileLink:
      return { component: MapFileLinkDialog }
    case DialogType.MapFileUnlink:
      return { component: MapFileUnlinkDialog }
    case DialogType.MapOwnerAddFile:
      return { component: MapOwnerAddFileDialog }
    case DialogType.MapOwnerClaim:
      return { component: MapOwnerClaimDialog }
    case DialogType.MapOwnerEdit:
      return { component: MapOwnerEditDialog }
    case DialogType.MapOwnerRelinquish:
      return { component: MapOwnerRelinquishDialog }
    case DialogType.MapPreview:
      return { component: MapPreviewDialog }
    case DialogType.MapPublish:
      return { component: MapPublishDialog }
    case DialogType.MapTagDelete:
      return { component: MapTagDeleteDialog }
    case DialogType.MapTagEdit:
      return { component: MapTagEditDialog }
    case DialogType.MapTags:
      return { component: MapTagsDialog }
    case DialogType.MapUploadConfirm:
      return { component: MapUploadConfirmDialog }
    case DialogType.Markdown:
      return { component: MarkdownDialog }
    case DialogType.GameVerificationFailed:
      return { component: GameVerificationFailedDialog }
    case DialogType.GraphicsDeviceLost:
      return { component: GraphicsDeviceLostDialog }
    case DialogType.MatchCanceled:
      return { component: MatchCanceledDialog }
    case DialogType.MatchmakingBanned:
      return { component: MatchmakingBannedDialog }
    case DialogType.NewsPostDeleteConfirmation:
      return { component: NewsPostDeleteConfirmation }
    case DialogType.NewsPostSettings:
      return { component: NewsPostSettingsDialog }
    case DialogType.PostMatch:
      return { component: PostMatchDialog }
    case DialogType.PrivacyPolicy:
      return { component: PrivacyPolicyDialog }
    case DialogType.PunishFromReport:
      return { component: PunishFromReportDialog }
    case DialogType.RemoveUserAvatar:
      return { component: RemoveUserAvatarDialog }
    case DialogType.RenamePlaylist:
      return { component: RenamePlaylistDialog }
    case DialogType.RefundGamePoints:
      return { component: RefundGamePointsDialog }
    case DialogType.ReplayInfo:
      return { component: ReplayInfoDialog }
    case DialogType.ReplayLoad:
      return { component: ReplayLoadDialog, modal: true }
    case DialogType.ReportGame:
      return { component: ReportGameDialog }
    case DialogType.ResolveGameResults:
      return { component: ResolveGameResultsDialog }
    case DialogType.CampaignAddScenarios:
      return { component: CampaignAddScenariosDialog }
    case DialogType.CampaignCreate:
      return { component: CampaignCreateDialog }
    case DialogType.CampaignDelete:
      return { component: CampaignDeleteDialog }
    case DialogType.CampaignDelist:
      return { component: CampaignDelistDialog }
    case DialogType.CampaignEdit:
      return { component: CampaignEditDialog }
    case DialogType.CampaignPublish:
      return { component: CampaignPublishDialog }
    case DialogType.CampaignReport:
      return { component: CampaignReportDialog }
    case DialogType.SandboxReplaceConfirmation:
      return { component: SandboxReplaceConfirmation }
    case DialogType.ScenarioDelete:
      return { component: ScenarioDeleteDialog }
    case DialogType.ScenarioDelist:
      return { component: ScenarioDelistDialog }
    case DialogType.ScenarioDescription:
      return { component: ScenarioDescriptionDialog }
    case DialogType.ScenarioPublish:
      return { component: ScenarioPublishDialog }
    case DialogType.ScenarioRename:
      return { component: ScenarioRenameDialog }
    case DialogType.ScenarioReport:
      return { component: ScenarioReportDialog }
    case DialogType.Rules:
      return { component: RulesDialog }
    case DialogType.Simple:
      return { component: SimpleDialog }
    case DialogType.ShieldBatteryHealth:
      return { component: ShieldBatteryHealthDialog }
    case DialogType.StaffNoteDeleteConfirmation:
      return { component: StaffNoteDeleteConfirmation }
    case DialogType.StarcraftHealth:
      return { component: StarcraftHealthCheckupDialog }
    case DialogType.TermsOfService:
      return { component: TermsOfServiceDialog }
    case DialogType.TitlePicker:
      return { component: TitlePickerDialog }
    case DialogType.TwitchRemoveLiveStreamConfirmation:
      return { component: TwitchRemoveLiveStreamConfirmation }
    default:
      return dialogType satisfies never
  }
}

export const ConnectedDialogOverlay = () => {
  const dispatch = useAppDispatch()
  const dialogHistory = useAppSelector(s => s.dialog.history)
  const inDraft = useAtomValue(isInDraftAtom)
  const portalElem = useExternalElement()

  // Nothing is shown over the draft screen. It fills the window while the player's pick timer runs,
  // and a dialog on top would take the pointer (its scrim), keys (its key boundary) and focus away
  // from it. Dialogs opened before or during the draft are held, state intact, until it ends, so
  // anything a player must see during a draft has to be part of the draft screen itself.
  return ReactDOM.createPortal(
    <DialogOverlayContent
      dialogHistory={dialogHistory}
      hidden={inDraft}
      onCancel={id => dispatch(closeDialogById(id))}
      onScrimClick={(id, event) => {
        // A click outside of a popover dismisses that popover, so a scrim click that did so is not
        // also a request to close the dialog. Neither is the click that brings an unfocused window
        // forward, which also reaches the page: the player may only be coming back to the dialog.
        if (!isHandledDismissalEvent(event.nativeEvent) && !isActivatingClick()) {
          dispatch(closeDialogById(id))
        }
      }}
    />,
    portalElem,
  )
}

/**
 * How long a closed dialog may stay on screen for its exit animation before it is removed outright.
 * Exit animations finish well within this; one still running at this point has stalled (e.g.
 * because animation frames aren't being delivered) and would otherwise leave the dialog on screen,
 * unclosable, for good.
 */
export const EXIT_DEADLINE_MS = 1500

/**
 * Returns the dialogs to render: everything in `history`, plus the dialogs from `prevRendered` that
 * have left it and are still exiting. Each exiting dialog stays just after the dialog it was
 * rendered after, so it animates out at the same place in the stack it was shown at.
 */
export function mergeExitingDialogs<T extends { readonly id: string }>(
  prevRendered: ReadonlyArray<T>,
  history: ReadonlyArray<T>,
): T[] {
  const presentIds = history.map(d => d.id)
  const result = [...history]
  let insertionIndex = 0
  let exitingCount = 0
  for (const dialog of prevRendered) {
    const presentIndex = presentIds.indexOf(dialog.id)
    if (presentIndex === -1) {
      result.splice(insertionIndex, 0, dialog)
      insertionIndex += 1
      exitingCount += 1
    } else {
      insertionIndex = presentIndex + exitingCount + 1
    }
  }
  return result
}

function DialogOverlayContent({
  dialogHistory,
  hidden,
  onCancel,
  onScrimClick,
}: {
  dialogHistory: Immutable<DialogState[]>
  /**
   * Whether to hold every dialog off screen. Held dialogs stay mounted with their state, but take
   * no pointer, keyboard or focus input, since their effects are torn down until they're shown.
   */
  hidden: boolean
  onCancel: (id: string) => void
  onScrimClick: (id: string, event: React.MouseEvent) => void
}) {
  const isDocVisible = useIsDocumentVisible()
  // Dialogs that have left the history keep rendering here until their exit animation completes.
  // An exit can't finish while the document is hidden (window minimized/fully occluded), since
  // animation frames stop entirely, nor while the dialogs are held, since their effects don't run.
  // Dialogs closed then, or still exiting when that starts, are dropped immediately instead.
  const canAnimate = isDocVisible && !hidden
  const [rendered, setRendered] = useState<ReadonlyArray<Immutable<DialogState>>>(dialogHistory)
  const [prevHistory, setPrevHistory] = useState(dialogHistory)
  if (dialogHistory !== prevHistory) {
    setPrevHistory(dialogHistory)
    setRendered(canAnimate ? mergeExitingDialogs(rendered, dialogHistory) : dialogHistory)
  } else if (!canAnimate && rendered.length > dialogHistory.length) {
    setRendered(dialogHistory)
  }

  const presentIds = new Set(dialogHistory.map(d => d.id))
  const topId = dialogHistory.at(-1)?.id
  const onExited = (id: string) => setRendered(dialogs => dialogs.filter(d => d.id !== id))

  return (
    <Activity mode={hidden ? 'hidden' : 'visible'}>
      {rendered.map(dialogState => (
        <DialogPresence
          key={dialogState.id}
          isPresent={presentIds.has(dialogState.id)}
          onExited={() => onExited(dialogState.id)}>
          <DialogDisplay
            key={dialogState.id}
            dialogState={dialogState}
            isTopDialog={dialogState.id === topId}
            onCancel={onCancel}
            onScrimClick={onScrimClick}
          />
        </DialogPresence>
      ))}
    </Activity>
  )
}

/**
 * Runs a single dialog's exit animation once it is no longer present, calling `onExited` when that
 * finishes or, if it never does, once `EXIT_DEADLINE_MS` has passed. Each dialog gets its own
 * presence so a stalled exit can be cut short without remounting the dialogs that are still open.
 */
function DialogPresence({
  isPresent,
  onExited,
  children,
}: {
  isPresent: boolean
  onExited: () => void
  children: React.ReactNode
}) {
  const onDeadline = useEffectEvent(onExited)
  useEffect(() => {
    if (isPresent) {
      return undefined
    }

    const timeout = setTimeout(onDeadline, EXIT_DEADLINE_MS)
    return () => clearTimeout(timeout)
  }, [isPresent])

  return <AnimatePresence onExitComplete={onExited}>{isPresent ? children : null}</AnimatePresence>
}

const scrimVariants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: dialogScrimOpacity },
  exit: { opacity: 0 },
}

const scrimTransition: Transition = {
  opacity: { type: 'spring', duration: 0.3, bounce: 0 },
}

function DialogDisplay({
  dialogState,
  isTopDialog,
  onCancel,
  onScrimClick,
}: {
  dialogState: Immutable<DialogState>
  isTopDialog: boolean
  onCancel: (id: string) => void
  onScrimClick: (id: string, event: React.MouseEvent) => void
}) {
  const { type: dialogType, id } = dialogState
  const { component: DialogComponent, modal } = getDialog(dialogType)

  const [focusableElem, setFocusableElem] = useState<HTMLSpanElement | null>(null)
  const isDocVisible = useIsDocumentVisible()

  return (
    <>
      {/*
        While the document is hidden, animation frames never fire, so an entrance animation can't
        progress. Mount without it while hidden. (The dialog surface in material/dialog.tsx does
        the same.)
      */}
      <AnimatePresence propagate={true}>
        {isTopDialog && (
          <Scrim
            key='scrim'
            data-testid='dialog-scrim'
            variants={scrimVariants}
            initial={isDocVisible ? 'initial' : false}
            animate='animate'
            exit='exit'
            transition={scrimTransition}
            onClick={modal ? noop : event => onScrimClick(id, event)}
          />
        )}
      </AnimatePresence>

      <KeyListenerBoundary active={isTopDialog} key='dialog-content'>
        <FocusTrap focusableElem={focusableElem} focusOnMount={isTopDialog}>
          <span ref={setFocusableElem} tabIndex={-1}>
            <DialogContext.Provider value={{ isTopDialog }}>
              <React.Suspense fallback={null}>
                <DialogComponent
                  key={dialogState.id}
                  onCancel={modal ? noop : () => onCancel(id)}
                  close={() => onCancel(id)}
                  {...dialogState.initData}
                />
              </React.Suspense>
            </DialogContext.Provider>
          </span>
        </FocusTrap>
      </KeyListenerBoundary>
    </>
  )
}
