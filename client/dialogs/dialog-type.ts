import { ChannelPermissions, SbChannelId } from '../../common/chat'
import { GraphicsDeviceLostInfo } from '../../common/games/game-status'
import { GameRecordJson } from '../../common/games/games'
import type { ScrHotkeyAction } from '../../common/hotkeys/scr-hotkey-data'
import { TranslationLanguage } from '../../common/i18n'
import { ClientLeagueUserChangeJson, LeagueId, LeagueJson } from '../../common/leagues/leagues'
import { SbLobbyId } from '../../common/lobbies/sb-lobby-id'
import { SbMapId } from '../../common/maps'
import {
  CancelLoadingEvent,
  LobbyViolationPenaltyEvent,
  MatchCanceledReason,
  MatchmakingSeasonJson,
  MatchmakingType,
  PublicMatchmakingRatingChangeJson,
} from '../../common/matchmaking'
import { CampaignInfoJson, CampaignReportId, SbCampaignId } from '../../common/sandbox/campaign-api'
import { SbScenarioId, ScenarioInfoJson, ScenarioReportId } from '../../common/sandbox/scenario-api'
import { GameDefaultsPreset } from '../../common/settings/local-settings'
import { TitleId } from '../../common/titles'
import { SbUserId } from '../../common/users/sb-user-id'
import { PunishFromReportOutcome, ReportRole } from '../games/report-punishments'
import { GameReportReason, MapKind } from '../gql/graphql'

export enum DialogType {
  AcceptableUse = 'acceptableUse',
  AcceptMatch = 'acceptMatch',
  AdminCloseChannel = 'adminCloseChannel',
  AdminDeleteChannel = 'adminDeleteChannel',
  AdminRenameChannel = 'adminRenameChannel',
  BugReport = 'bugReport',
  ChangeDisplayName = 'changeDisplayName',
  ChangeEmail = 'changeEmail',
  ChangeLoginName = 'changeLoginName',
  ChangePassword = 'changePassword',
  ChatCommandHelp = 'chatCommandHelp',
  ChannelBanUser = 'channelBanUser',
  ChannelCreateConfirmation = 'channelCreateConfirmation',
  ChannelDeleteMessage = 'channelDeleteMessage',
  ChannelInviteLink = 'channelInviteLink',
  ChannelKickUserConfirmation = 'channelKickUserConfirmation',
  ChannelLeaveConfirmation = 'channelLeaveConfirmation',
  ChannelTransferOwnership = 'channelTransferOwnership',
  ChannelUnbanUser = 'channelUnbanUser',
  ChannelUserPermissions = 'channelUserPermissions',
  CreatePlaylist = 'createPlaylist',
  DeleteAccount = 'deleteAccount',
  DeletePlaylist = 'deletePlaylist',
  DiscordActivityPrompt = 'discordActivityPrompt',
  Download = 'download',
  EmailVerification = 'emailVerification',
  ExternalLink = 'externalLink',
  GameVerificationFailed = 'gameVerificationFailed',
  GraphicsDeviceLost = 'graphicsDeviceLost',
  FailedToAcceptMatch = 'failedToAcceptMatch',
  FindMatchSettings = 'findMatchSettings',
  BattleNetSettingsCopy = 'battleNetSettingsCopy',
  GameDefaultsApply = 'gameDefaultsApply',
  GameDefaultsFirstRun = 'gameDefaultsFirstRun',
  HotkeyRebind = 'hotkeyRebind',
  HotkeyRestoreDefaults = 'hotkeyRestoreDefaults',
  ImageViewer = 'imageViewer',
  JoinCode = 'joinCode',
  LaunchingGame = 'launchingGame',
  LeagueExplainer = 'leagueExplainer',
  LeaveLeague = 'leaveLeague',
  LobbyLeaveAndCreate = 'lobbyLeaveAndCreate',
  LobbyLeaveAndJoin = 'lobbyLeaveAndJoin',
  MapCollectionCreate = 'mapCollectionCreate',
  MapCollectionDelete = 'mapCollectionDelete',
  MapCollectionEdit = 'mapCollectionEdit',
  MapCollectionHide = 'mapCollectionHide',
  MapCollectionReport = 'mapCollectionReport',
  MapDelist = 'mapDelist',
  MapDownload = 'mapDownload',
  MapFamilyAction = 'mapFamilyAction',
  MapFamilyReport = 'mapFamilyReport',
  MapFeature = 'mapFeature',
  MapFeatureRemove = 'mapFeatureRemove',
  MapFileLink = 'mapFileLink',
  MapFileUnlink = 'mapFileUnlink',
  MapOwnerAddFile = 'mapOwnerAddFile',
  MapOwnerClaim = 'mapOwnerClaim',
  MapOwnerEdit = 'mapOwnerEdit',
  MapOwnerRelinquish = 'mapOwnerRelinquish',
  MapPreview = 'mapPreview',
  MapPublish = 'mapPublish',
  MapTagDelete = 'mapTagDelete',
  MapTagEdit = 'mapTagEdit',
  MapTags = 'mapTags',
  MapUploadConfirm = 'mapUploadConfirm',
  Markdown = 'markdown',
  MatchCanceled = 'matchCanceled',
  MatchmakingBanned = 'matchmakingBanned',
  NewsPostDeleteConfirmation = 'newsPostDeleteConfirmation',
  NewsPostSettings = 'newsPostSettings',
  PostMatch = 'postMatch',
  PrivacyPolicy = 'privacyPolicy',
  PunishFromReport = 'punishFromReport',
  RefundGamePoints = 'refundGamePoints',
  RemoveUserAvatar = 'removeUserAvatar',
  RenamePlaylist = 'renamePlaylist',
  ReplayInfo = 'replayInfo',
  ReplayLoad = 'replayLoad',
  ReportGame = 'reportGame',
  ResolveGameResults = 'resolveGameResults',
  Rules = 'rules',
  CampaignAddScenarios = 'campaignAddScenarios',
  CampaignCreate = 'campaignCreate',
  CampaignDelete = 'campaignDelete',
  CampaignDelist = 'campaignDelist',
  CampaignEdit = 'campaignEdit',
  CampaignPublish = 'campaignPublish',
  CampaignReport = 'campaignReport',
  SandboxReplaceConfirmation = 'sandboxReplaceConfirmation',
  ScenarioDelete = 'scenarioDelete',
  ScenarioDelist = 'scenarioDelist',
  ScenarioDescription = 'scenarioDescription',
  ScenarioPublish = 'scenarioPublish',
  ScenarioRename = 'scenarioRename',
  ScenarioReport = 'scenarioReport',
  Simple = 'simple',
  ShieldBatteryHealth = 'shieldBatteryHealth',
  StaffNoteDeleteConfirmation = 'staffNoteDeleteConfirmation',
  StarcraftHealth = 'starcraftHealth',
  TermsOfService = 'termsOfService',
  TitlePicker = 'titlePicker',
  TwitchRemoveLiveStreamConfirmation = 'twitchRemoveLiveStreamConfirmation',
}

type BaseDialogPayload<D, DataType = undefined> = DataType extends undefined
  ? { type: D; initData?: undefined; keepOnTop?: boolean; keepOnDisconnect?: boolean }
  : { type: D; initData: DataType; keepOnTop?: boolean; keepOnDisconnect?: boolean }

type AcceptableUseDialogPayload = BaseDialogPayload<typeof DialogType.AcceptableUse>
type AcceptMatchDialogPayload = BaseDialogPayload<typeof DialogType.AcceptMatch>
type AdminCloseChannelDialogPayload = BaseDialogPayload<
  typeof DialogType.AdminCloseChannel,
  {
    channelId: SbChannelId
    channelName: string
    /** Called once the channel has been closed successfully. */
    onSuccess?: () => void
  }
>
type AdminDeleteChannelDialogPayload = BaseDialogPayload<
  typeof DialogType.AdminDeleteChannel,
  {
    channelId: SbChannelId
    channelName: string
    /** Called once the channel has been deleted successfully. */
    onSuccess?: () => void
  }
>
type AdminRenameChannelDialogPayload = BaseDialogPayload<
  typeof DialogType.AdminRenameChannel,
  {
    channelId: SbChannelId
    channelName: string
    /** Called once the channel has been renamed successfully. */
    onSuccess?: () => void
  }
>
type BugReportDialogPayload = BaseDialogPayload<typeof DialogType.BugReport>
type ChangeDisplayNameDialogPayload = BaseDialogPayload<
  typeof DialogType.ChangeDisplayName,
  {
    currentName: string
    lastChange?: Date
    canChangeDisplayName: boolean
    nextDisplayNameChangeAllowedAt?: Date
  }
>
type ChangeEmailDialogPayload = BaseDialogPayload<
  typeof DialogType.ChangeEmail,
  { currentEmail: string }
>
type ChangeLoginNameDialogPayload = BaseDialogPayload<
  typeof DialogType.ChangeLoginName,
  { currentLoginName: string; lastChange?: Date }
>
type ChangePasswordDialogPayload = BaseDialogPayload<typeof DialogType.ChangePassword>
type ChannelBanUserDialogPayload = BaseDialogPayload<
  typeof DialogType.ChannelBanUser,
  {
    channelId: SbChannelId
    userId: SbUserId
    /** A reason to prefill the dialog's reason field with; the user can still edit it. */
    banReason?: string
    /** Called once the user has been banned successfully. */
    onSuccess?: () => void
  }
>
type ChannelCreateConfirmationDialogPayload = BaseDialogPayload<
  typeof DialogType.ChannelCreateConfirmation,
  {
    /** The name of the channel that would be created (without a leading `#`). */
    channelName: string
    /** Performs the join that creates the channel once the user confirms. */
    onConfirm: () => void
  }
>
type ChannelDeleteMessageDialogPayload = BaseDialogPayload<
  typeof DialogType.ChannelDeleteMessage,
  {
    channelId: SbChannelId
    messageId: string
    /** Called once the message has been deleted successfully. */
    onSuccess?: () => void
  }
>
type ChannelInviteLinkDialogPayload = BaseDialogPayload<
  typeof DialogType.ChannelInviteLink,
  {
    channelId: SbChannelId
  }
>
type ChatCommandHelpDialogPayload = BaseDialogPayload<
  typeof DialogType.ChatCommandHelp,
  {
    /** Every command that can be run where the dialog was opened from, in display order. */
    commands: Array<{
      /** The canonical name, without its leading slash. */
      name: string
      /** Other names that reach the command, without their leading slashes. Empty when there are none. */
      aliases: string[]
      /** The arguments in order, as usage strings spell them. */
      args: Array<{ label: string; optional: boolean }>
      /** Already localized. */
      description: string
      /**
       * The heading the dialog lists the command under. Spelled out rather than imported: this
       * file can't depend on the command modules without a dependency cycle through the reducers,
       * and the dialog's props type checks it against the real union.
       */
      group: 'chat' | 'people' | 'matchmaking' | 'moderation' | 'fun'
    }>
  }
>
type ChannelKickUserConfirmationDialogPayload = BaseDialogPayload<
  typeof DialogType.ChannelKickUserConfirmation,
  {
    channelId: SbChannelId
    userId: SbUserId
    /** Called once the user has been kicked successfully. */
    onSuccess?: () => void
  }
>
type ChannelLeaveConfirmationDialogPayload = BaseDialogPayload<
  typeof DialogType.ChannelLeaveConfirmation,
  {
    channelId: SbChannelId
  }
>
type ChannelTransferOwnershipDialogPayload = BaseDialogPayload<
  typeof DialogType.ChannelTransferOwnership,
  {
    channelId: SbChannelId
    userId: SbUserId
    /**
     * The name of the channel, used to make it clear which channel is being handed over when the
     * viewer is the owner losing it. Viewers that aren't the owner (and callers that don't know
     * the name) get a generic prompt instead.
     */
    channelName?: string
    /** Called once the ownership has been transferred successfully. */
    onSuccess?: () => void
  }
>
type ChannelUnbanUserDialogPayload = BaseDialogPayload<
  typeof DialogType.ChannelUnbanUser,
  {
    channelId: SbChannelId
    userId: SbUserId
    /** The name of the channel, used to make it clear which channel the user is being unbanned from. */
    channelName: string
    /** Called once the user has been unbanned successfully. */
    onSuccess: () => void
  }
>
type ChannelUserPermissionsDialogPayload = BaseDialogPayload<
  typeof DialogType.ChannelUserPermissions,
  {
    channelId: SbChannelId
    userId: SbUserId
    permissions: ChannelPermissions
    onSuccess: (userId: SbUserId, newPermissions: ChannelPermissions) => void
  }
>
type CreatePlaylistDialogPayload = BaseDialogPayload<
  typeof DialogType.CreatePlaylist,
  {
    /** Called with the new playlist's id/name once it's been created (before the dialog closes). */
    onCreated: (id: number, name: string) => void
  }
>
type DeleteAccountDialogPayload = BaseDialogPayload<typeof DialogType.DeleteAccount>
type DeletePlaylistDialogPayload = BaseDialogPayload<
  typeof DialogType.DeletePlaylist,
  {
    playlistId: number
    name: string
  }
>
type DiscordActivityPromptDialogPayload = BaseDialogPayload<typeof DialogType.DiscordActivityPrompt>
type DownloadDialogPayload = BaseDialogPayload<typeof DialogType.Download>
type EmailVerificationDialogPayload = BaseDialogPayload<
  typeof DialogType.EmailVerification,
  | {
      showExplanation?: boolean
      requiredForMatchmaking?: boolean
    }
  | undefined
>
type ExternalLinkDialogPayload = BaseDialogPayload<
  typeof DialogType.ExternalLink,
  {
    href: string
    domain: string
  }
>
type FailedToAcceptMatchDialogPayload = BaseDialogPayload<typeof DialogType.FailedToAcceptMatch>
type HotkeyRebindDialogPayload = BaseDialogPayload<
  typeof DialogType.HotkeyRebind,
  {
    /** The command to choose a new key for. */
    action: ScrHotkeyAction
    /**
     * Called once the player has given the command another key, with the commands that had that key
     * and swapped to the command's previous one.
     */
    onRebound: (swapped: ReadonlyArray<ScrHotkeyAction>, swappedKey: string) => void
  }
>
type HotkeyRestoreDefaultsDialogPayload = BaseDialogPayload<typeof DialogType.HotkeyRestoreDefaults>
type BattleNetSettingsCopyDialogPayload = BaseDialogPayload<
  typeof DialogType.BattleNetSettingsCopy,
  {
    /** How many StarCraft settings differ from Battle.net's, and so would be replaced. */
    settingCount: number
    /** How many ShieldBattery features make the game feel different from Battle.net. */
    featureCount: number
  }
>
type GameDefaultsApplyDialogPayload = BaseDialogPayload<
  typeof DialogType.GameDefaultsApply,
  {
    preset: GameDefaultsPreset
    /**
     * Whether the user just switched to `preset` (versus asking to re-apply the one already
     * selected), which changes how the dialog is titled.
     */
    justSwitched: boolean
  }
>
type GameDefaultsFirstRunDialogPayload = BaseDialogPayload<typeof DialogType.GameDefaultsFirstRun>
type ImageViewerDialogPayload = BaseDialogPayload<
  typeof DialogType.ImageViewer,
  {
    src: string
    alt?: string
    caption?: string
    /** The id of the element to put back in focus when the viewer closes. */
    returnFocusId?: string
  }
>
type JoinCodeDialogPayload = BaseDialogPayload<typeof DialogType.JoinCode>
type LaunchingGameDialogPayload = BaseDialogPayload<typeof DialogType.LaunchingGame>
type LeagueExplainerDialogPayload = BaseDialogPayload<typeof DialogType.LeagueExplainer>

type LeaveLeagueDialogPayload = BaseDialogPayload<
  typeof DialogType.LeaveLeague,
  {
    leagueId: LeagueId
    userId?: SbUserId
    onRemoved: () => void
  }
>
type LobbyLeaveAndCreateDialogPayload = BaseDialogPayload<
  typeof DialogType.LobbyLeaveAndCreate,
  {
    /** Performs the create the form's submit was holding for confirmation. */
    onConfirm: () => void
  }
>
type LobbyLeaveAndJoinDialogPayload = BaseDialogPayload<
  typeof DialogType.LobbyLeaveAndJoin,
  {
    lobbyId: SbLobbyId
    /** The target lobby's name, used to build the URL a successful join navigates to. */
    name?: string
    /** Ask for an observer seat specifically, failing rather than taking a player seat or the bench. */
    asObserver?: boolean
    /** Called with a user-facing message and the underlying error when the join fails. */
    onJoinFailed?: (message: string, error: unknown) => void
  }
>

type MapCollectionCreateDialogPayload = BaseDialogPayload<typeof DialogType.MapCollectionCreate>

type MapCollectionDeleteDialogPayload = BaseDialogPayload<
  typeof DialogType.MapCollectionDelete,
  {
    collectionId: string
    /** The collection's title, as the viewer sees it. */
    title: string
    /** How many maps the viewer sees in it. */
    mapCount: number
  }
>

type MapCollectionEditDialogPayload = BaseDialogPayload<
  typeof DialogType.MapCollectionEdit,
  {
    collectionId: string
    title: string
    description: string
  }
>

type MapCollectionHideDialogPayload = BaseDialogPayload<
  typeof DialogType.MapCollectionHide,
  {
    collectionId: string
    /** The collection's title. */
    title: string
  }
>

type MapCollectionReportDialogPayload = BaseDialogPayload<
  typeof DialogType.MapCollectionReport,
  {
    collectionId: string
  }
>

type MapDelistDialogPayload = BaseDialogPayload<
  typeof DialogType.MapDelist,
  {
    fileId: SbMapId
    /** The file's name. */
    name: string
    /** Whether the file is listed right now. */
    listed: boolean
    /** A map report to resolve once the file is delisted. */
    reportId?: string
  }
>

type MapDownloadDialogPayload = BaseDialogPayload<
  typeof DialogType.MapDownload,
  {
    mapId: SbMapId
  }
>
/** A staff change to which files a map holds. */
export type MapFamilyActionKind = 'split' | 'move' | 'merge'

type MapFamilyActionDialogPayload = BaseDialogPayload<
  typeof DialogType.MapFamilyAction,
  {
    action: MapFamilyActionKind
    /** The map acted on. */
    familyId: string
    /** The file acted on. Unused for `merge`, which acts on every file of the map. */
    fileId?: SbMapId
    /** The file the map's page currently shows, if the dialog was opened from a map's page. */
    selectedId?: SbMapId
    /** A map report to resolve once the change is made. */
    reportId?: string
    /** For `merge`, the map to merge into, which can still be changed in the dialog. */
    targetFamilyId?: string
  }
>

type MapFamilyReportDialogPayload = BaseDialogPayload<
  typeof DialogType.MapFamilyReport,
  {
    familyId: string
    /** The file the reporter is looking at. */
    fileId: SbMapId
    /** How many of the map's files the reporter can see. */
    fileCount: number
  }
>

type MapFileLinkDialogPayload = BaseDialogPayload<
  typeof DialogType.MapFileLink,
  {
    /** The file to add to another map. */
    fileId: SbMapId
    /** The file the map's page currently shows, if the dialog was opened from a map's page. */
    selectedId?: SbMapId
  }
>

/** What the dialog that sets the staff pick of one of a week's slots is opened with. */
export interface MapFeatureDialogData {
  /**
   * What to make the staff pick of a week: the map `familyId` (given by one of its files), or a
   * collection, with the name the dialog shows for it. `kind` is the slot, one per kind of map,
   * that the pick goes in: for a map, the kind of its current file. For a collection it fixes the
   * slot; unset lets staff choose one.
   */
  target:
    | { mapId: SbMapId; familyId: string; kind: MapKind; name: string }
    | { collectionId: string; kind?: MapKind; name: string }
  /** The week (as the instant it starts) whose pick is edited. Unset lets staff choose one. */
  week?: string
  /** The blurb the dialog starts out with. */
  blurb?: string
}

type MapFeatureDialogPayload = BaseDialogPayload<typeof DialogType.MapFeature, MapFeatureDialogData>

/** What the dialog confirming the removal of a staff pick of a week's slot is opened with. */
export interface MapFeatureRemoveDialogData {
  /** The days of the week whose pick is removed, as staff read them. */
  weekText: string
  /** The slot whose pick is removed. */
  kind: MapKind
  /** The name of the week's pick. */
  name: string
  /** Removes the pick once the user confirms. */
  onConfirm: () => void
}

type MapFeatureRemoveDialogPayload = BaseDialogPayload<
  typeof DialogType.MapFeatureRemove,
  MapFeatureRemoveDialogData
>

type MapFileUnlinkDialogPayload = BaseDialogPayload<
  typeof DialogType.MapFileUnlink,
  {
    /** The name of the file to take out of its map. */
    fileName: string
    /** The name of the map it's in. */
    mapName: string
    /** Takes the file out of its map once the user confirms. */
    onConfirm: () => void
  }
>

type MapUploadConfirmDialogPayload = BaseDialogPayload<
  typeof DialogType.MapUploadConfirm,
  {
    /** How many map files are about to be uploaded. */
    count: number
    /** Starts uploading the files once the user confirms. */
    onConfirm: () => void
  }
>

type MapOwnerAddFileDialogPayload = BaseDialogPayload<
  typeof DialogType.MapOwnerAddFile,
  {
    /** The map the viewer owns, to add files to. */
    familyId: string
    /** The map's name. */
    mapName: string
  }
>

type MapOwnerClaimDialogPayload = BaseDialogPayload<
  typeof DialogType.MapOwnerClaim,
  {
    /** The map being claimed. */
    familyId: string
    /** The name of the map's current owner, if it has one. */
    ownerName?: string
  }
>

type MapOwnerEditDialogPayload = BaseDialogPayload<
  typeof DialogType.MapOwnerEdit,
  {
    /** The map whose owner and credit staff change. */
    familyId: string
  }
>

type MapOwnerRelinquishDialogPayload = BaseDialogPayload<
  typeof DialogType.MapOwnerRelinquish,
  {
    /** Gives up the ownership once the user confirms. */
    onConfirm: () => void
  }
>

/** What the dialog that adds a map tag, or changes one, is opened with. */
export interface MapTagEditDialogData {
  /** The kind of map the tag is for. */
  kind: MapKind
  /** The tag to change, as it is. Unset adds a tag of `kind` at the end of the list. */
  tag?: {
    id: string
    /** The tag's English name. */
    name: string
    /** The tag's names in other languages. */
    names: Array<{ locale: string; name: string }>
  }
}

type MapTagEditDialogPayload = BaseDialogPayload<typeof DialogType.MapTagEdit, MapTagEditDialogData>

/** What the dialog confirming the deletion of a map tag that maps have is opened with. */
export interface MapTagDeleteDialogData {
  /** The tag's English name. */
  name: string
  /** How many maps have the tag. */
  usageCount: number
  /** Deletes the tag once the user confirms. */
  onConfirm: () => void
}

type MapTagDeleteDialogPayload = BaseDialogPayload<
  typeof DialogType.MapTagDelete,
  MapTagDeleteDialogData
>

type MapTagsDialogPayload = BaseDialogPayload<
  typeof DialogType.MapTags,
  {
    /** The map whose tags are edited. */
    familyId: string
  }
>

type MapPreviewDialogPayload = BaseDialogPayload<
  typeof DialogType.MapPreview,
  {
    mapId: SbMapId
  }
>

type MapPublishDialogPayload = BaseDialogPayload<
  typeof DialogType.MapPublish,
  {
    /** The file to publish. */
    fileId: SbMapId
    /** The file the map's page currently shows, if the dialog was opened from a map's page. */
    selectedId?: SbMapId
  }
>
type GameVerificationFailedDialogPayload = BaseDialogPayload<
  typeof DialogType.GameVerificationFailed,
  {
    matchmaking: boolean
  }
>
type GraphicsDeviceLostDialogPayload = BaseDialogPayload<
  typeof DialogType.GraphicsDeviceLost,
  GraphicsDeviceLostInfo
>
type MarkdownDialogPayload = BaseDialogPayload<
  typeof DialogType.Markdown,
  {
    title: string
    markdownContent: string
    hasButton?: boolean
  }
>
type MatchCanceledDialogPayload = BaseDialogPayload<
  typeof DialogType.MatchCanceled,
  {
    phase: 'draft' | 'load'
    reason: MatchCanceledReason
    penalty?: CancelLoadingEvent['penalty'] | LobbyViolationPenaltyEvent['penalty']
    requeued?: boolean
    queueRemoved?: boolean
  }
>
export type FindMatchSettingsDialogPayload = BaseDialogPayload<
  typeof DialogType.FindMatchSettings,
  {
    /** The types whose settings the player steps through, in order, before the search starts. */
    reviewTypes: MatchmakingType[]
    /** Every type the search is for once the player confirms, including those not reviewed. */
    queueTypes: MatchmakingType[]
  }
>
type MatchmakingBannedDialogPayload = BaseDialogPayload<typeof DialogType.MatchmakingBanned>
// Kept as an inline shape (rather than importing from the dialog's own file) so this file stays
// free of dependencies on dialog implementations, which would otherwise cycle back here through
// the dialog's use of form/state hooks that ultimately import the dialog reducer.
type NewsPostStatus =
  | { kind: 'draft' }
  | { kind: 'scheduled'; date: Date }
  | { kind: 'published'; date: Date }
type NewsPostDeleteConfirmationDialogPayload = BaseDialogPayload<
  typeof DialogType.NewsPostDeleteConfirmation,
  {
    /** The post's title, shown in the dialog so the editor can see what they are deleting. */
    title: string
    /** Performs the deletion once the user confirms. */
    onConfirm: () => void
  }
>
type NewsPostSettingsValues = {
  summary: string
  publishMode: 'draft' | 'now' | 'schedule' | 'published'
  scheduledAt: string
  coverImagePath: string | null
  coverImageUrl: string | null
}
type NewsPostSettingsDialogPayload = BaseDialogPayload<
  typeof DialogType.NewsPostSettings,
  {
    savedStatus: NewsPostStatus
    /** The language `settings.summary` is written in. */
    summaryLanguage: TranslationLanguage
    settings: NewsPostSettingsValues
    /**
     * Shows validation errors for the dialog's fields as soon as it opens, rather than waiting for
     * the fields to be edited or the dialog submitted. Used when the dialog is opened because a
     * save attempt failed validation on a field that only lives in this dialog, so the failure
     * would otherwise be invisible until the user edited something or clicked Done.
     */
    showErrorsOnOpen?: boolean
    /** Called with the edited settings once the dialog is submitted. */
    onApply: (settings: NewsPostSettingsValues) => void
  }
>
export type PostMatchDialogPayload = BaseDialogPayload<
  typeof DialogType.PostMatch,
  {
    game: GameRecordJson
    mmrChange: PublicMatchmakingRatingChangeJson
    leagueChanges: ClientLeagueUserChangeJson[]
    leagues: LeagueJson[]
    season: MatchmakingSeasonJson
  }
>
type PrivacyPolicyDialogPayload = BaseDialogPayload<typeof DialogType.PrivacyPolicy>
type PunishFromReportDialogPayload = BaseDialogPayload<
  typeof DialogType.PunishFromReport,
  {
    user: { id: SbUserId; name: string }
    role: ReportRole
    gameReportId: string
    reportReason: GameReportReason
    /** Whether the report is still pending, in which case the punishment can also resolve it. */
    reportPending: boolean
    /** Called once the punishment has been applied, after the dialog closes. */
    onPunished: (outcome: PunishFromReportOutcome) => void
  }
>
type RemoveUserAvatarDialogPayload = BaseDialogPayload<
  typeof DialogType.RemoveUserAvatar,
  {
    userId: SbUserId
  }
>
type RenamePlaylistDialogPayload = BaseDialogPayload<
  typeof DialogType.RenamePlaylist,
  {
    playlistId: number
    currentName: string
  }
>
type CampaignAddScenariosDialogPayload = BaseDialogPayload<
  typeof DialogType.CampaignAddScenarios,
  {
    campaignId: SbCampaignId
    scenarioIds: ReadonlyArray<SbScenarioId>
    onAdded: (campaign: CampaignInfoJson) => void
  }
>
type CampaignCreateDialogPayload = BaseDialogPayload<
  typeof DialogType.CampaignCreate,
  { onCreated: (campaign: CampaignInfoJson) => void }
>
type CampaignDeleteDialogPayload = BaseDialogPayload<
  typeof DialogType.CampaignDelete,
  { campaignId: SbCampaignId; name: string; onDeleted: () => void }
>
type CampaignDelistDialogPayload = BaseDialogPayload<
  typeof DialogType.CampaignDelist,
  {
    campaignId: SbCampaignId
    name: string
    /** A campaign report to resolve once the campaign is delisted. */
    reportId?: CampaignReportId
    onDelisted: (campaign: CampaignInfoJson) => void
  }
>
type CampaignEditDialogPayload = BaseDialogPayload<
  typeof DialogType.CampaignEdit,
  {
    campaignId: SbCampaignId
    field: 'name' | 'description'
    value: string
    onSaved: (campaign: CampaignInfoJson) => void
  }
>
type CampaignPublishDialogPayload = BaseDialogPayload<
  typeof DialogType.CampaignPublish,
  { campaignId: SbCampaignId; name: string; onPublished: (campaign: CampaignInfoJson) => void }
>
type CampaignReportDialogPayload = BaseDialogPayload<
  typeof DialogType.CampaignReport,
  { campaignId: SbCampaignId }
>
type SandboxReplaceConfirmationDialogPayload = BaseDialogPayload<
  typeof DialogType.SandboxReplaceConfirmation,
  {
    /** Starts the sandbox game that replaces the open one. */
    onConfirm: () => void
  }
>
type ScenarioDeleteDialogPayload = BaseDialogPayload<
  typeof DialogType.ScenarioDelete,
  { scenarioId: SbScenarioId; name: string; onDeleted: () => void }
>
type ScenarioDelistDialogPayload = BaseDialogPayload<
  typeof DialogType.ScenarioDelist,
  {
    scenarioId: SbScenarioId
    name: string
    /** A scenario report to resolve once the scenario is delisted. */
    reportId?: ScenarioReportId
    onDelisted: (scenario: ScenarioInfoJson) => void
  }
>
type ScenarioDescriptionDialogPayload = BaseDialogPayload<
  typeof DialogType.ScenarioDescription,
  {
    scenarioId: SbScenarioId
    description: string
    onSaved: (scenario: ScenarioInfoJson) => void
  }
>
type ScenarioPublishDialogPayload = BaseDialogPayload<
  typeof DialogType.ScenarioPublish,
  {
    scenarioId: SbScenarioId
    name: string
    onPublished: (scenario: ScenarioInfoJson) => void
  }
>
type ScenarioRenameDialogPayload = BaseDialogPayload<
  typeof DialogType.ScenarioRename,
  {
    scenarioId: SbScenarioId
    currentName: string
    onRenamed: (scenario: ScenarioInfoJson) => void
  }
>
type ScenarioReportDialogPayload = BaseDialogPayload<
  typeof DialogType.ScenarioReport,
  { scenarioId: SbScenarioId }
>
type ReplayInfoDialogPayload = BaseDialogPayload<
  typeof DialogType.ReplayInfo,
  {
    filePath: string
  }
>
type ReplayLoadDialogPayload = BaseDialogPayload<
  typeof DialogType.ReplayLoad,
  {
    gameId: string
  }
>
type ReportGameDialogPayload = BaseDialogPayload<
  typeof DialogType.ReportGame,
  {
    gameId: string
    reportedUserCandidates: SbUserId[]
    /** The player to start with selected, e.g. when reporting from that player's row or menu. */
    initialReportedUserId?: SbUserId
  }
>
type RulesDialogPayload = BaseDialogPayload<typeof DialogType.Rules>
type RefundGamePointsDialogPayload = BaseDialogPayload<
  typeof DialogType.RefundGamePoints,
  {
    gameId: string
    /** The game's human players, by team. */
    teams: Array<Array<{ id: SbUserId; name: string }>>
    /** Players to start unchecked, e.g. the reported player when refunding from a report. */
    initialPunishedIds?: SbUserId[]
  }
>
type ResolveGameResultsDialogPayload = BaseDialogPayload<
  typeof DialogType.ResolveGameResults,
  {
    gameId: string
  }
>
type SimpleDialogPayload = BaseDialogPayload<
  typeof DialogType.Simple,
  {
    simpleTitle: string
    simpleContent: React.ReactNode
    hasButton: boolean
  }
>
type ShieldBatteryHealthDialogPayload = BaseDialogPayload<typeof DialogType.ShieldBatteryHealth>
type StaffNoteDeleteConfirmationDialogPayload = BaseDialogPayload<
  typeof DialogType.StaffNoteDeleteConfirmation,
  {
    /** Performs the deletion once the user confirms. */
    onConfirm: () => void
  }
>
type StarcraftHealthDialogPayload = BaseDialogPayload<typeof DialogType.StarcraftHealth>
type TermsOfServiceDialogPayload = BaseDialogPayload<typeof DialogType.TermsOfService>
type TitlePickerDialogPayload = BaseDialogPayload<
  typeof DialogType.TitlePicker,
  {
    /** A title to select when the picker opens, instead of the one currently displayed. */
    initialSelection?: TitleId
  }
>
type TwitchRemoveLiveStreamConfirmationDialogPayload = BaseDialogPayload<
  typeof DialogType.TwitchRemoveLiveStreamConfirmation,
  {
    /** The streamer's display name, used in the dialog's title and body copy. */
    name: string
    /** Performs the removal (and its own undo snackbar) once the user confirms. */
    onConfirm: () => void
  }
>

export type DialogPayload =
  | AcceptableUseDialogPayload
  | AcceptMatchDialogPayload
  | AdminCloseChannelDialogPayload
  | AdminDeleteChannelDialogPayload
  | AdminRenameChannelDialogPayload
  | BugReportDialogPayload
  | ChannelUserPermissionsDialogPayload
  | ChangeDisplayNameDialogPayload
  | ChangeEmailDialogPayload
  | ChangeLoginNameDialogPayload
  | ChangePasswordDialogPayload
  | ChannelBanUserDialogPayload
  | ChannelCreateConfirmationDialogPayload
  | ChannelDeleteMessageDialogPayload
  | ChannelInviteLinkDialogPayload
  | ChatCommandHelpDialogPayload
  | ChannelKickUserConfirmationDialogPayload
  | ChannelLeaveConfirmationDialogPayload
  | ChannelTransferOwnershipDialogPayload
  | ChannelUnbanUserDialogPayload
  | CreatePlaylistDialogPayload
  | DeleteAccountDialogPayload
  | DeletePlaylistDialogPayload
  | DiscordActivityPromptDialogPayload
  | DownloadDialogPayload
  | EmailVerificationDialogPayload
  | ExternalLinkDialogPayload
  | FailedToAcceptMatchDialogPayload
  | FindMatchSettingsDialogPayload
  | BattleNetSettingsCopyDialogPayload
  | HotkeyRebindDialogPayload
  | HotkeyRestoreDefaultsDialogPayload
  | GameDefaultsApplyDialogPayload
  | GameDefaultsFirstRunDialogPayload
  | ImageViewerDialogPayload
  | JoinCodeDialogPayload
  | LaunchingGameDialogPayload
  | LeagueExplainerDialogPayload
  | LeaveLeagueDialogPayload
  | LobbyLeaveAndCreateDialogPayload
  | LobbyLeaveAndJoinDialogPayload
  | MapCollectionCreateDialogPayload
  | MapCollectionDeleteDialogPayload
  | MapCollectionEditDialogPayload
  | MapCollectionHideDialogPayload
  | MapCollectionReportDialogPayload
  | MapDelistDialogPayload
  | MapDownloadDialogPayload
  | MapFamilyActionDialogPayload
  | MapFamilyReportDialogPayload
  | MapFileLinkDialogPayload
  | MapFeatureDialogPayload
  | MapFeatureRemoveDialogPayload
  | MapFileUnlinkDialogPayload
  | MapOwnerAddFileDialogPayload
  | MapOwnerClaimDialogPayload
  | MapOwnerEditDialogPayload
  | MapOwnerRelinquishDialogPayload
  | MapPreviewDialogPayload
  | MapPublishDialogPayload
  | MapTagDeleteDialogPayload
  | MapTagEditDialogPayload
  | MapTagsDialogPayload
  | MapUploadConfirmDialogPayload
  | MarkdownDialogPayload
  | GameVerificationFailedDialogPayload
  | GraphicsDeviceLostDialogPayload
  | MatchCanceledDialogPayload
  | MatchmakingBannedDialogPayload
  | NewsPostDeleteConfirmationDialogPayload
  | NewsPostSettingsDialogPayload
  | PostMatchDialogPayload
  | PrivacyPolicyDialogPayload
  | PunishFromReportDialogPayload
  | RefundGamePointsDialogPayload
  | RemoveUserAvatarDialogPayload
  | RenamePlaylistDialogPayload
  | CampaignAddScenariosDialogPayload
  | CampaignCreateDialogPayload
  | CampaignDeleteDialogPayload
  | CampaignDelistDialogPayload
  | CampaignEditDialogPayload
  | CampaignPublishDialogPayload
  | CampaignReportDialogPayload
  | SandboxReplaceConfirmationDialogPayload
  | ScenarioDeleteDialogPayload
  | ScenarioDelistDialogPayload
  | ScenarioDescriptionDialogPayload
  | ScenarioPublishDialogPayload
  | ScenarioRenameDialogPayload
  | ScenarioReportDialogPayload
  | ReplayInfoDialogPayload
  | ReplayLoadDialogPayload
  | ReportGameDialogPayload
  | ResolveGameResultsDialogPayload
  | RulesDialogPayload
  | SimpleDialogPayload
  | ShieldBatteryHealthDialogPayload
  | StaffNoteDeleteConfirmationDialogPayload
  | StarcraftHealthDialogPayload
  | TermsOfServiceDialogPayload
  | TitlePickerDialogPayload
  | TwitchRemoveLiveStreamConfirmationDialogPayload
