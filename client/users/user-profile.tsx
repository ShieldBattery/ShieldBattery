import { Immutable } from 'immer'
import * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { useQuery } from 'urql'
import { assertUnreachable } from '../../common/assert-unreachable'
import { GameRecordJson } from '../../common/games/games'
import { getDivisionContext, MatchmakingSeasonJson, SeasonId } from '../../common/matchmaking'
import { SbUser } from '../../common/users/sb-user'
import { SbUserId } from '../../common/users/sb-user-id'
import { UserProfileJson } from '../../common/users/user-network'
import { useHasAnyPermission } from '../admin/admin-permissions'
import { useMediaQuery } from '../dom/use-media-query'
import { graphql } from '../gql'
import { useScrollMemory } from '../navigation/router-hooks'
import { replace } from '../navigation/routing'
import { LoadingDotsArea } from '../progress/dots'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { CenteredContentContainer } from '../styles/centered-container'
import { bodyLarge } from '../styles/typography'
import { LIVE_STREAMS_POLL_INTERVAL_MS, useQueryPolling } from '../twitch/live-state'
import {
  correctUsernameForProfile,
  navigateToUserProfile,
  viewUserProfile,
} from './action-creators'
import { ConnectedMatchHistory } from './match-history'
import { ProfileChannels } from './profile-channels'
import { ProfileHero, ProfileHeroLink, ProfileHeroRanksRow } from './profile-hero'
import { ProfileHeroActions } from './profile-hero-actions'
import { getProfileHeroStats } from './profile-hero-stats'
import { ProfileLatestGames } from './profile-latest-games'
import { getProfileInset, PROFILE_MOBILE_QUERY } from './profile-layout'
import { ProfileLiveSection } from './profile-live-section'
import { ProfileMoreStats } from './profile-more-stats'
import { ProfileMostPlayedMaps } from './profile-most-played-maps'
import { ProfilePastSeasons } from './profile-past-seasons'
import { getProfileLadders } from './profile-ranks'
import { ProfileNoRanks, ProfileRanksRow } from './profile-ranks-row'
import { UserProfileSeasons } from './user-profile-seasons'
import { UserProfileSubPage } from './user-profile-sub-page'
import { UserProfileSubPageHeader } from './user-profile-sub-page-header'

const LoadableAdminUserPageLayout = React.lazy(async () => ({
  default: (await import('./admin/admin-layout')).AdminUserPageLayout,
}))

// Split out because it pulls in recharts, which is by some way the largest thing in the
// bundle. Only visitors who open the Stats tab should pay for it.
const LoadableUserProfileStats = React.lazy(async () => ({
  default: (await import('./user-profile-stats')).UserProfileStats,
}))

const LoadingError = styled.div`
  ${bodyLarge};
  width: 100%;
  margin-top: 40px;
  margin-bottom: 48px;
  padding: 0 24px;
`

export interface ConnectedUserProfilePageProps {
  userId: SbUserId
  username: string
  subPage?: UserProfileSubPage
}

export function ConnectedUserProfilePage({
  userId,
  username: usernameFromRoute,
  subPage = UserProfileSubPage.Summary,
}: ConnectedUserProfilePageProps) {
  if (isNaN(userId)) {
    replace('/')
  }

  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const user = useAppSelector(s => s.users.byId.get(userId))
  const profile = useAppSelector(s => s.users.idToProfile.get(userId))
  const matchHistory = useAppSelector(s => s.users.idToMatchHistory.get(userId)) ?? []
  const isAdmin = useHasAnyPermission('editPermissions', 'banUsers', 'manageGameReports')
  const seasons = useAppSelector(s => s.matchmakingSeasons.byId)

  const [loadingError, setLoadingError] = useState<Error>()
  const cancelLoadRef = useRef(new AbortController())

  // TODO(tec27): Move this inside the summary tab instead?
  useEffect(() => {
    cancelLoadRef.current.abort()
    const abortController = new AbortController()
    cancelLoadRef.current = abortController

    dispatch(
      viewUserProfile(userId, {
        signal: abortController.signal,
        onSuccess: () => setLoadingError(undefined),
        onError: err => setLoadingError(err),
      }),
    )

    return () => {
      abortController.abort()
    }
  }, [userId, user, dispatch])

  useEffect(() => {
    if (user && usernameFromRoute !== user.name) {
      correctUsernameForProfile(user.id, user.name)
    }
  }, [usernameFromRoute, user])

  useEffect(() => {
    if (subPage === UserProfileSubPage.Admin && !isAdmin) {
      navigateToUserProfile(userId, usernameFromRoute, UserProfileSubPage.Summary, replace)
    }
  }, [subPage, isAdmin, userId, usernameFromRoute])

  if (loadingError) {
    // TODO(tec27): Handle specific errors, e.g. not found vs server error
    return (
      <LoadingError>
        {t('users.errors.profile.loadUser', 'There was a problem loading this user.')}
      </LoadingError>
    )
  }
  if (!user || !profile) {
    return <LoadingDotsArea />
  }

  return (
    <UserProfilePage
      user={user}
      profile={profile}
      matchHistory={matchHistory}
      subPage={subPage}
      isAdmin={isAdmin}
      seasons={seasons}
    />
  )
}

/**
 * The profile spans the whole content area, so the hero's background reaches both edges. Only the
 * right edge keeps room for a scrollbar.
 */
const PageContainer = styled(CenteredContentContainer)`
  scrollbar-gutter: stable;
`

/** The space at the bottom of every profile page. */
const BOTTOM_SPACER_HEIGHT = 24

/** The centered column that holds everything below the hero. */
const Column = styled.div<{ $mobile: boolean }>`
  width: 100%;
  padding-inline: ${props => getProfileInset(props.$mobile)};
`

/** A sub-page's content, below its header band. */
const SubPageContent = styled(Column)`
  padding-top: ${props => (props.$mobile ? 20 : 24)}px;
`

/**
 * The Summary page's sections under the hero and ranks row. The page's own bottom spacer adds to
 * the space under the last section.
 */
const SummarySections = styled(Column)`
  padding-top: ${props => (props.$mobile ? 40 : 64)}px;
  padding-bottom: ${props => (props.$mobile ? 56 : 96) - BOTTOM_SPACER_HEIGHT}px;

  display: flex;
  flex-direction: column;
  gap: ${props => (props.$mobile ? 44 : 72)}px;
`

const UserProfileHeaderQuery = graphql(/* GraphQL */ `
  query UserProfileHeader($userId: SbUserId!) {
    user(id: $userId) {
      id
      commendCount
      twitchChannel {
        id
        twitchLogin
        twitchDisplayName
      }
      liveStream {
        id
        twitchLogin
        title
        viewerCount
        startedAt
        thumbnailUrl
      }
    }
  }
`)

const BottomSpacer = styled.div`
  height: ${BOTTOM_SPACER_HEIGHT}px;
`

export interface UserProfilePageProps {
  user: SbUser
  profile: UserProfileJson
  matchHistory: Immutable<GameRecordJson[]>
  subPage?: UserProfileSubPage
  isAdmin: boolean
  seasons: ReadonlyDeep<Map<SeasonId, MatchmakingSeasonJson>>
}

export function UserProfilePage({
  user,
  profile,
  matchHistory,
  subPage = UserProfileSubPage.Summary,
  isAdmin,
  seasons,
}: UserProfilePageProps) {
  const mobile = useMediaQuery(PROFILE_MOBILE_QUERY)

  const [scrollerElem, setScrollerElem] = useState<HTMLDivElement | null>(null)
  // The match history list remembers and restores this container's scroll position itself.
  useScrollMemory(subPage === UserProfileSubPage.MatchHistory ? null : scrollerElem)

  let content: React.ReactNode
  switch (subPage) {
    case UserProfileSubPage.Summary:
      // Keyed by user id so switching to another user's profile remounts the sections: their
      // queries keep showing the previous user's data until the new user's response arrives.
      content = (
        <SummaryPage
          key={user.id}
          user={user}
          profile={profile}
          matchHistory={matchHistory}
          seasons={seasons}
          mobile={mobile}
        />
      )
      break

    case UserProfileSubPage.MatchHistory:
      // Keyed by user id so switching to a different user's profile remounts the list instead of
      // carrying over the previous user's accumulated games and scroll-restore window.
      content = <ConnectedMatchHistory key={user.id} userId={user.id} scrollParent={scrollerElem} />
      break

    case UserProfileSubPage.Stats:
      content = (
        <React.Suspense fallback={<LoadingDotsArea />}>
          <LoadableUserProfileStats userId={user.id} profile={profile} seasons={seasons} />
        </React.Suspense>
      )
      break

    case UserProfileSubPage.Seasons:
      content = <UserProfileSeasons user={user} />
      break

    case UserProfileSubPage.Admin:
      // Parent component should navigate away from this page in a useEffect if not admin, so null
      // is fine in that case
      content = isAdmin ? (
        <React.Suspense fallback={<LoadingDotsArea />}>
          <LoadableAdminUserPageLayout user={user} />
        </React.Suspense>
      ) : null
      break

    default:
      content = assertUnreachable(subPage)
  }

  return (
    <PageContainer
      ref={setScrollerElem}
      $fullWidth={true}
      $targetHorizontalPadding={0}
      data-content-fullbleed=''>
      {subPage === UserProfileSubPage.Summary ? (
        content
      ) : (
        <>
          <UserProfileSubPageHeader
            user={user}
            race={getProfileHeroStats(profile.userStats)?.mainRace}
            subPage={subPage}
            showAdmin={isAdmin}
            mobile={mobile}
          />
          <SubPageContent $mobile={mobile}>{content}</SubPageContent>
        </>
      )}
      <BottomSpacer />
    </PageContainer>
  )
}

function getRanksRow(ladderCount: number): ProfileHeroRanksRow {
  if (ladderCount === 0) {
    return 'none'
  } else if (ladderCount === 1) {
    return 'single'
  } else {
    return 'multiple'
  }
}

function SummaryPage({
  user,
  profile,
  matchHistory,
  seasons,
  mobile,
}: {
  user: SbUser
  profile: UserProfileJson
  matchHistory: Immutable<GameRecordJson[]>
  seasons: ReadonlyDeep<Map<SeasonId, MatchmakingSeasonJson>>
  mobile: boolean
}) {
  // `suspense: false` so a first (uncached) fetch doesn't suspend the profile page (blanking it
  // behind a loading fallback) just to resolve the commend count and the optional Twitch
  // channel/live state -- these render in once they arrive. The poll below keeps the live ring and
  // Live section consistent with the app-wide avatar badges, which refresh on their own interval.
  const [{ data: headerData }, reexecuteHeaderQuery] = useQuery({
    query: UserProfileHeaderQuery,
    variables: { userId: user.id },
    context: { suspense: false },
  })
  useQueryPolling(reexecuteHeaderQuery, LIVE_STREAMS_POLL_INTERVAL_MS)
  const commendCount = headerData?.user?.commendCount
  const twitchChannel = headerData?.user?.twitchChannel
  const liveStream = headerData?.user?.liveStream ?? undefined
  const links: ProfileHeroLink[] = []
  if (twitchChannel) {
    links.push({
      key: 'twitch',
      href: `https://twitch.tv/${twitchChannel.twitchLogin}`,
      label: `twitch.tv/${twitchChannel.twitchLogin}`,
    })
  }

  const stats = profile.userStats
  const heroStats = getProfileHeroStats(stats)
  const season = seasons.get(profile.seasonId)
  const currentMinuteMs = useCurrentMinuteMs()
  const divisionContext = season ? getDivisionContext(new Date(currentMinuteMs), season) : undefined
  const ladders = divisionContext ? getProfileLadders(profile.ladder, divisionContext) : []

  return (
    <>
      <ProfileHero
        user={user}
        stats={heroStats}
        commendCount={commendCount}
        links={links}
        isLive={!!liveStream}
        ranksRow={getRanksRow(ladders.length)}
        actions={<ProfileHeroActions userId={user.id} />}
        mobile={mobile}
      />

      {ladders.length && divisionContext ? (
        <ProfileRanksRow
          user={user}
          ladders={ladders}
          race={heroStats?.mainRace}
          divisionContext={divisionContext}
          mobile={mobile}
        />
      ) : null}
      {!ladders.length && heroStats && season ? (
        <ProfileNoRanks user={user} seasonName={season.name} mobile={mobile} />
      ) : null}

      <SummarySections $mobile={mobile}>
        {liveStream ? <ProfileLiveSection stream={liveStream} mobile={mobile} /> : null}
        <ProfileLatestGames user={user} games={matchHistory} mobile={mobile} />
        <ProfileChannels user={user} mobile={mobile} />
        <ProfileMostPlayedMaps user={user} mobile={mobile} />
        <ProfilePastSeasons user={user} mobile={mobile} />
        {heroStats ? <ProfileMoreStats user={user} stats={stats} mobile={mobile} /> : null}
      </SummarySections>
    </>
  )
}
