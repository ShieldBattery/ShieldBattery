import React from 'react'
import { NotificationType, SbNotification } from '../../common/notifications'
import { BattleNetLaunchFailedNotificationUi } from '../active-game/battle-net-launch-failed-notification-ui'
import { UserRestrictedNotificationUi } from '../auth/user-restricted-notification-ui'
import {
  ChannelBanNotificationUi,
  ChannelClosedNotificationUi,
  ChannelDeletedNotificationUi,
  ChannelKickNotificationUi,
  ChannelUnbanNotificationUi,
} from '../chat/channel-moderation-notification-ui'
import { CommendReceivedNotificationUi } from '../games/commend-received-notification-ui'
import { GamePointsRefundedNotificationUi } from '../games/game-points-refunded-notification-ui'
import { GameReportActionedNotificationUi } from '../games/game-report-actioned-notification-ui'
import {
  LeagueBanNotificationUi,
  LeagueUnbanNotificationUi,
} from '../leagues/league-ban-notification-ui'
import { LeagueStartNotificationUi } from '../leagues/league-start-notification-ui'
import { LobbyInviteNotificationUi } from '../lobbies/lobby-invite-notification-ui'
import { logger } from '../logging/logger'
import { MapFeaturedNotificationUi } from '../maps/map-featured-notification-ui'
import { MapOwnerNotificationUi } from '../maps/map-owner-notification-ui'
import {
  MapFileDelistedNotificationUi,
  MapPublishApprovedNotificationUi,
} from '../maps/map-publish-notification-ui'
import { MatchmakingBanNotificationUi } from '../matchmaking/matchmaking-ban-notification-ui'
import { PolicyUpdateNotificationUi } from '../policies/policy-update-notification-ui'
import { RulesUpdateNotificationUi } from '../rules/rules-update-notification-ui'
import {
  FriendRequestNotificationUi,
  FriendStartNotificationUi,
} from '../social/relationship-notifications'
import {
  TitlesIntroducedNotificationUi,
  TitleUnlockedNotificationUi,
} from '../titles/title-notification-ui'

/**
 * Returns whether we have a renderable UI for a particular notification. If we don't,
 * NotificationUi should not be rendered. This is mainly useful for notification types that exist
 * but are no longer used.
 */
export function notificationHasUi(notification: SbNotification) {
  switch (notification.type) {
    case NotificationType.PolicyUpdated:
    case NotificationType.RulesUpdated:
    case NotificationType.FriendRequest:
    case NotificationType.FriendStart:
    case NotificationType.UserRestricted:
    case NotificationType.LeagueBan:
    case NotificationType.LeagueUnban:
    case NotificationType.LeagueStart:
    case NotificationType.ChannelKick:
    case NotificationType.ChannelBan:
    case NotificationType.ChannelUnban:
    case NotificationType.ChannelClosed:
    case NotificationType.ChannelDeleted:
    case NotificationType.GameReportActioned:
    case NotificationType.GamePointsRefunded:
    case NotificationType.CommendReceived:
    case NotificationType.MatchmakingBan:
    case NotificationType.LobbyInvite:
    case NotificationType.BattleNetLaunchFailed:
    case NotificationType.TitleUnlocked:
    case NotificationType.TitlesIntroduced:
    case NotificationType.MapFileDelisted:
    case NotificationType.MapPublishApproved:
    case NotificationType.MapOwner:
    case NotificationType.MapFeatured:
      return true
    case NotificationType.PartyInvite:
      return false
    default:
      notification satisfies never
      logger.warning(`Unhandled notification type checked for UI: ${(notification as any).type}`)
      return false
  }
}

export interface NotificationUiProps {
  notification: SbNotification
  showDivider: boolean
  ref?: React.Ref<HTMLDivElement>
}

/**
 * Converts a notification entry into the relevant UI elements for displaying in a list or as a
 * popup.
 */
export function NotificationUi({ notification, showDivider, ref }: NotificationUiProps) {
  switch (notification.type) {
    case NotificationType.PartyInvite:
      return null
    case NotificationType.PolicyUpdated:
      return (
        <PolicyUpdateNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          policyType={notification.policyType}
        />
      )
    case NotificationType.RulesUpdated:
      return (
        <RulesUpdateNotificationUi ref={ref} showDivider={showDivider} read={notification.read} />
      )
    case NotificationType.FriendRequest:
      return (
        <FriendRequestNotificationUi
          ref={ref}
          notificationId={notification.id}
          showDivider={showDivider}
          read={notification.read}
          from={notification.from}
        />
      )
    case NotificationType.FriendStart:
      return (
        <FriendStartNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          otherUser={notification.with}
        />
      )
    case NotificationType.UserRestricted:
      return (
        <UserRestrictedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          kind={notification.kind}
          endTime={notification.endTime}
          reason={notification.reason}
          gameId={notification.gameId}
        />
      )
    case NotificationType.LeagueBan:
      return (
        <LeagueBanNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.LeagueUnban:
      return (
        <LeagueUnbanNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.LeagueStart:
      return (
        <LeagueStartNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.ChannelKick:
      return (
        <ChannelKickNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.ChannelBan:
      return (
        <ChannelBanNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.ChannelUnban:
      return (
        <ChannelUnbanNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.ChannelClosed:
      return (
        <ChannelClosedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.ChannelDeleted:
      return (
        <ChannelDeletedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.MapFileDelisted:
      return (
        <MapFileDelistedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.MapPublishApproved:
      return (
        <MapPublishApprovedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.MapOwner:
      return (
        <MapOwnerNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.MapFeatured:
      return (
        <MapFeaturedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.GameReportActioned:
      return (
        <GameReportActionedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
        />
      )
    case NotificationType.GamePointsRefunded:
      return (
        <GamePointsRefundedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          notification={notification}
        />
      )
    case NotificationType.CommendReceived:
      return (
        <CommendReceivedNotificationUi
          ref={ref}
          commenderId={notification.commenderId}
          showDivider={showDivider}
          read={notification.read}
        />
      )
    case NotificationType.MatchmakingBan:
      return (
        <MatchmakingBanNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          bannedUntil={notification.bannedUntil}
          reason={notification.reason}
        />
      )
    case NotificationType.LobbyInvite:
      return (
        <LobbyInviteNotificationUi
          ref={ref}
          notificationId={notification.id}
          showDivider={showDivider}
          read={notification.read}
          from={notification.from}
          lobbyId={notification.lobbyId}
        />
      )
    case NotificationType.BattleNetLaunchFailed:
      return (
        <BattleNetLaunchFailedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          reason={notification.reason}
        />
      )
    case NotificationType.TitleUnlocked:
      return (
        <TitleUnlockedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          titleIds={notification.titleIds}
        />
      )
    case NotificationType.TitlesIntroduced:
      return (
        <TitlesIntroducedNotificationUi
          ref={ref}
          showDivider={showDivider}
          read={notification.read}
          count={notification.count}
        />
      )
    default:
      notification satisfies never
      logger.warning(
        `Unhandled notification type when converting to UI: ${(notification as any).type}`,
      )
      return null
  }
}
