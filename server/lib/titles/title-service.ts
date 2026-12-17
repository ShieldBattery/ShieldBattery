import Koa, { AppSession } from 'koa'
import { singleton } from 'tsyringe'
import { NotificationType } from '../../../common/notifications'
import { DEFAULT_TITLE_ID, isGrantedTitle, TitleId } from '../../../common/titles'
import {
  AdminUserTitleJson,
  GetSelfTitlesResponse,
  UnlockedTitleJson,
} from '../../../common/titles-network'
import { SbUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import { AuthEvent } from '../../../common/users/user-network'
import { withDbClient } from '../db'
import transact from '../db/transaction'
import { CodedError } from '../errors/coded-error'
import logger from '../logging/logger'
import NotificationService from '../notifications/notification-service'
import { isAccountDeleted } from '../users/account-deletion-models'
import {
  clearUserTitle,
  findUserById,
  lockUserForTitleChange,
  setUserTitle,
} from '../users/user-model'
import { CacheBehavior, UserService } from '../users/user-service'
import { TypedPublisher } from '../websockets/typed-publisher'
import { getUserProgress } from './progress-models'
import {
  getUserTitleRecords,
  grantTitle,
  isTitleRevoked,
  revokeTitle,
  UserTitle,
} from './title-models'

export enum TitleServiceErrorCode {
  NotFound = 'notFound',
  NotHeld = 'notHeld',
  NotGrantable = 'notGrantable',
}

export class TitleServiceError extends CodedError<TitleServiceErrorCode> {}

function toAdminJson(title: UserTitle): AdminUserTitleJson {
  return {
    id: title.id,
    unlockedAt: Number(title.unlockedAt),
    source: title.source,
    revokedAt: title.revokedAt ? Number(title.revokedAt) : undefined,
  }
}

/**
 * Manages the titles users hold by hand (granting and revoking them), and which title each user
 * displays. Titles that are earned are unlocked by `TitleProgressService`.
 */
@singleton()
export class TitleService {
  constructor(
    private notificationService: NotificationService,
    private userService: UserService,
    private publisher: TypedPublisher<AuthEvent>,
  ) {}

  /** Returns the titles a user holds, the one they display, and their progress toward the rest. */
  async getSelfTitles(userId: SbUserId): Promise<GetSelfTitlesResponse> {
    const [titles, progress, user] = await withDbClient(async client => [
      await getUserTitleRecords(client, userId),
      await getUserProgress(client, userId),
      await findUserById(userId, client),
    ])

    return {
      unlocked: titles
        .filter(t => !t.revokedAt)
        .map<UnlockedTitleJson>(t => ({ id: t.id, unlockedAt: Number(t.unlockedAt) })),
      equipped: user?.title,
      progress,
    }
  }

  /** Returns every title a user has a record of, including revoked ones. */
  async getUserTitlesForAdmin(userId: SbUserId): Promise<AdminUserTitleJson[]> {
    const titles = await withDbClient(client => getUserTitleRecords(client, userId))
    return titles.map(toAdminJson)
  }

  /**
   * Sets the title a user displays. Equipping the default title clears their equipped title.
   *
   * @returns the user's updated info
   */
  async equipTitle(userId: SbUserId, titleId: TitleId, ctx?: Koa.Context): Promise<SbUser> {
    const equipped = await transact(async client => {
      await lockUserForTitleChange(client, userId)
      return await setUserTitle(client, userId, titleId === DEFAULT_TITLE_ID ? undefined : titleId)
    })
    if (!equipped) {
      throw new TitleServiceError(TitleServiceErrorCode.NotHeld, "that title isn't held")
    }

    return await this.onTitleChanged(userId, ctx)
  }

  /**
   * Gives a user a title an admin hands out by hand, or gives back any title that was revoked from
   * them. The user chooses whether to display it.
   */
  async grantTitle(
    userId: SbUserId,
    titleId: TitleId,
    grantedBy: SbUserId,
  ): Promise<AdminUserTitleJson[]> {
    if (!(await findUserById(userId)) || (await isAccountDeleted(userId))) {
      throw new TitleServiceError(TitleServiceErrorCode.NotFound, 'user not found')
    }

    const granted = await transact(async client => {
      if (!isGrantedTitle(titleId) && !(await isTitleRevoked(client, userId, titleId))) {
        throw new TitleServiceError(
          TitleServiceErrorCode.NotGrantable,
          "that title is earned, and can't be granted",
        )
      }
      return await grantTitle(client, userId, titleId, grantedBy)
    })

    if (granted) {
      this.notificationService
        .addNotification({
          userId,
          data: { type: NotificationType.TitleUnlocked, titleIds: [titleId] },
        })
        .catch(err => {
          logger.error({ err, userId }, 'failed to notify a user about a granted title')
        })
    }

    return await this.getUserTitlesForAdmin(userId)
  }

  /**
   * Takes a title away from a user. If they were displaying it, they display the default title
   * instead. A revoked title that's earned isn't earned again by further progress: it can only be
   * given back with `grantTitle`.
   */
  async revokeTitle(
    userId: SbUserId,
    titleId: TitleId,
    revokedBy: SbUserId,
    ctx?: Koa.Context,
  ): Promise<AdminUserTitleJson[]> {
    const { revoked, wasEquipped } = await transact(async client => {
      // Without the lock, the user could equip the title between these two statements (or have an
      // equip in flight that already judged the title as held), and go on displaying a title they
      // no longer hold.
      await lockUserForTitleChange(client, userId)
      const wasEquipped = await clearUserTitle(client, userId, titleId)
      const revoked = await revokeTitle(client, userId, titleId, revokedBy)
      return { revoked, wasEquipped }
    })
    if (!revoked) {
      throw new TitleServiceError(TitleServiceErrorCode.NotHeld, "that title isn't held")
    }

    if (wasEquipped) {
      await this.onTitleChanged(userId, ctx)
    }
    return await this.getUserTitlesForAdmin(userId)
  }

  /**
   * Refreshes everything that holds a copy of a user's info after their displayed title changes:
   * the shared user cache, the acting session (if it's theirs), and their connected clients.
   */
  private async onTitleChanged(userId: SbUserId, ctx?: Koa.Context): Promise<SbUser> {
    const selfInfo = await this.userService.getSelfUserInfo(userId, CacheBehavior.ForceRefresh)
    if (ctx && ctx.session?.user.id === userId) {
      ;(ctx.session as any as AppSession) = selfInfo
    }

    const { user } = selfInfo
    const sbUser: SbUser = {
      id: user.id,
      name: user.name,
      created: user.created,
      avatarUrl: user.avatarUrl,
      staffBadge: user.staffBadge,
      title: user.title,
    }
    this.publisher.publish(`/userProfiles/${userId}`, {
      action: 'titleChanged',
      userId,
      user: sbUser,
    })
    return sbUser
  }
}
