import { RouterContext } from '@koa/router'
import Joi from 'joi'
import {
  AdminGetLadderHidesResponse,
  AdminHideFromLadderRequest,
  AdminUnhideFromLadderRequest,
  LADDER_HIDE_REASON_MAX_LENGTH,
  LadderErrorCode,
  toLadderHideJson,
} from '../../../common/ladder/ladder'
import {
  ALL_MATCHMAKING_TYPES,
  MatchmakingSeason,
  SeasonId,
  toMatchmakingSeasonJson,
} from '../../../common/matchmaking'
import { SbUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import { StaffActionKind } from '../../../common/users/staff-actions'
import transact from '../db/transaction'
import { httpApi, httpBeforeAll } from '../http/http-api'
import { httpBefore, httpGet, httpPost } from '../http/route-decorators'
import { MatchmakingSeasonsService } from '../matchmaking/matchmaking-seasons'
import { recordStaffAction } from '../moderation/staff-action-models'
import { checkAllPermissions } from '../permissions/check-permissions'
import ensureLoggedIn from '../session/ensure-logged-in'
import { findUserById, findUsersById } from '../users/user-model'
import { joiUserId } from '../users/user-validators'
import { joiSerialId } from '../validation/joi-serial-id'
import { validateRequest } from '../validation/joi-validator'
import { convertLadderApiErrors, LadderApiError } from './ladder-error'
import { addLadderHides, deleteLadderHide, getLadderHidesForUser } from './ladder-hide-models'

/**
 * Lets staff hide users from the ladder of particular matchmaking types and seasons, and put them
 * back.
 */
@httpApi('/admin/ladder-hides')
@httpBeforeAll(convertLadderApiErrors, ensureLoggedIn)
export class LadderHideApi {
  constructor(private matchmakingSeasonsService: MatchmakingSeasonsService) {}

  @httpGet('/:userId')
  @httpBefore(checkAllPermissions('banUsers'))
  async getHides(ctx: RouterContext): Promise<AdminGetLadderHidesResponse> {
    const { params } = validateRequest(ctx, {
      params: Joi.object<{ userId: SbUserId }>({
        userId: joiUserId().required(),
      }).required(),
    })

    return await this.toHidesResponse(await getExistingUser(params.userId))
  }

  @httpPost('/:userId')
  @httpBefore(checkAllPermissions('banUsers'))
  async hide(ctx: RouterContext): Promise<AdminGetLadderHidesResponse> {
    const { params, body } = validateRequest(ctx, {
      params: Joi.object<{ userId: SbUserId }>({
        userId: joiUserId().required(),
      }).required(),
      body: Joi.object<AdminHideFromLadderRequest>({
        seasonId: joiSerialId().required(),
        matchmakingTypes: Joi.array()
          .items(Joi.valid(...ALL_MATCHMAKING_TYPES))
          .min(1)
          .unique()
          // Form-encoded bodies can't tell a list of one from a single value
          .single()
          .required(),
        reason: Joi.string().trim().max(LADDER_HIDE_REASON_MAX_LENGTH),
      }).required(),
    })

    const actorId = ctx.session!.user.id
    ensureNotSelf(params.userId, actorId)
    const [user, season] = await Promise.all([
      getExistingUser(params.userId),
      this.getExistingSeason(body.seasonId),
    ])

    await transact(async client => {
      const added = await addLadderHides(
        {
          userId: user.id,
          seasonId: season.id,
          matchmakingTypes: body.matchmakingTypes,
          hiddenBy: actorId,
          reason: body.reason,
        },
        client,
      )
      for (const { matchmakingType } of added) {
        await recordStaffAction(
          {
            kind: StaffActionKind.LadderHide,
            actorId,
            targetUserId: user.id,
            reason: body.reason,
            details: { matchmakingType, seasonId: season.id, seasonName: season.name },
          },
          client,
        )
      }
    })

    return await this.toHidesResponse(user)
  }

  @httpPost('/:userId/lift')
  @httpBefore(checkAllPermissions('banUsers'))
  async unhide(ctx: RouterContext): Promise<AdminGetLadderHidesResponse> {
    const { params, body } = validateRequest(ctx, {
      params: Joi.object<{ userId: SbUserId }>({
        userId: joiUserId().required(),
      }).required(),
      body: Joi.object<AdminUnhideFromLadderRequest>({
        seasonId: joiSerialId().required(),
        matchmakingType: Joi.valid(...ALL_MATCHMAKING_TYPES).required(),
      }).required(),
    })

    const actorId = ctx.session!.user.id
    ensureNotSelf(params.userId, actorId)
    const [user, season] = await Promise.all([
      getExistingUser(params.userId),
      this.getExistingSeason(body.seasonId),
    ])

    const { matchmakingType } = body
    await transact(async client => {
      const deleted = await deleteLadderHide(
        { userId: user.id, seasonId: season.id, matchmakingType },
        client,
      )
      if (deleted) {
        await recordStaffAction(
          {
            kind: StaffActionKind.LadderUnhide,
            actorId,
            targetUserId: user.id,
            details: { matchmakingType, seasonId: season.id, seasonName: season.name },
          },
          client,
        )
      }
    })

    return await this.toHidesResponse(user)
  }

  private async getExistingSeason(seasonId: SeasonId): Promise<MatchmakingSeason> {
    const seasons = await this.matchmakingSeasonsService.getAllSeasons()
    const season = seasons.find(s => s.id === seasonId)
    if (!season) {
      throw new LadderApiError(LadderErrorCode.NotFound, 'season not found')
    }
    return season
  }

  private async toHidesResponse(user: SbUser): Promise<AdminGetLadderHidesResponse> {
    const [hides, seasons, currentSeason] = await Promise.all([
      getLadderHidesForUser(user.id),
      this.matchmakingSeasonsService.getAllSeasons(),
      this.matchmakingSeasonsService.getCurrentSeason(),
    ])

    const staffIds = Array.from(
      new Set(hides.map(h => h.hiddenBy).filter((i): i is SbUserId => i !== undefined)),
    )
    const staff = staffIds.length ? await findUsersById(staffIds) : []

    return {
      hides: hides.map(h => toLadderHideJson(h)),
      // A season that hasn't started has no ladder to hide anyone from
      seasons: seasons
        .filter(s => s.startDate <= currentSeason.startDate)
        .map(s => toMatchmakingSeasonJson(s)),
      currentSeasonId: currentSeason.id,
      users: staff.concat(user),
    }
  }
}

async function getExistingUser(userId: SbUserId): Promise<SbUser> {
  const user = await findUserById(userId)
  if (!user) {
    throw new LadderApiError(LadderErrorCode.NotFound, 'user not found')
  }
  return user
}

function ensureNotSelf(userId: SbUserId, actorId: SbUserId) {
  if (userId === actorId) {
    throw new LadderApiError(
      LadderErrorCode.NotAllowedOnSelf,
      "can't change your own ladder visibility",
    )
  }
}
