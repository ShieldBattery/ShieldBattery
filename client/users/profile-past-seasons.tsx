import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import {
  getDivisionContext,
  matchmakingDivisionToLabel,
  MatchmakingType,
  matchmakingTypeToLabel,
} from '../../common/matchmaking'
import { urlPath } from '../../common/urls'
import { SbUser } from '../../common/users/sb-user'
import { GetUserRankingHistoryResponse } from '../../common/users/user-network'
import { LoadErrorRow } from '../lists/load-error-row'
import { LadderPlayerIcon } from '../matchmaking/rank-icon'
import { FilterChip } from '../material/filter-chip'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { useAppDispatch } from '../redux-hooks'
import { bodyMedium, bodySmall, titleMedium } from '../styles/typography'
import { getUserRankingHistory } from './action-creators'
import { ProfileSectionHeader, ProfileSectionLink } from './profile-section-header'
import { getPastSeasonsByType, PastSeasonEntry } from './profile-sections'
import { UserProfileSubPage } from './user-profile-sub-page'

const HeaderControls = styled.div`
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 16px;
`

const Chips = styled.div<{ $mobile: boolean }>`
  min-width: 0;
  margin-top: ${props => (props.$mobile ? 12 : 0)}px;

  display: flex;
  flex-wrap: wrap;
  justify-content: ${props => (props.$mobile ? 'flex-start' : 'flex-end')};
  gap: 8px;
`

const Grid = styled.div<{ $mobile: boolean }>`
  margin-top: ${props => (props.$mobile ? 20 : 24)}px;

  display: grid;
  grid-template-columns: repeat(${props => (props.$mobile ? 3 : 6)}, minmax(0, 1fr));
  gap: ${props => (props.$mobile ? '24px 12px' : '0 24px')};
`

const ErrorRow = styled(LoadErrorRow)`
  margin-top: 16px;
`

const Item = styled.div<{ $mobile: boolean }>`
  min-width: 0;
  padding-top: ${props => (props.$mobile ? 16 : 28)}px;
  border-top: 1px solid rgb(from var(--theme-outline-variant) r g b / 0.5);
`

const Badge = styled(LadderPlayerIcon)<{ $size: number }>`
  display: block;
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
`

const DivisionName = styled.div<{ $mobile: boolean }>`
  ${titleMedium};
  margin-top: ${props => (props.$mobile ? 10 : 14)}px;
  ${props => (props.$mobile ? 'font-size: 16px; line-height: 20px;' : '')};
  color: var(--theme-on-surface);
  overflow-wrap: anywhere;
`

const SeasonName = styled.div<{ $mobile: boolean }>`
  ${props => (props.$mobile ? bodySmall : bodyMedium)};
  margin-top: 2px;
  color: var(--color-grey-blue80);
`

/**
 * The profile section showing the player's final rank in their most recent finished seasons, one
 * matchmaking type at a time. Renders nothing while loading and for a player with no finished
 * seasons.
 */
export function ProfilePastSeasons({ user, mobile }: { user: SbUser; mobile: boolean }) {
  const dispatch = useAppDispatch()
  const [history, setHistory] = useState<GetUserRankingHistoryResponse>()
  const [error, setError] = useState<Error>()
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    const abortController = new AbortController()
    dispatch(
      getUserRankingHistory(user.id, {
        signal: abortController.signal,
        onSuccess: data => {
          setError(undefined)
          setHistory(data)
        },
        onError: err => setError(err),
      }),
    )
    return () => {
      abortController.abort()
    }
  }, [dispatch, user.id, loadAttempt])

  return (
    <ProfilePastSeasonsView
      user={user}
      history={history}
      error={error}
      onRetry={() => {
        setError(undefined)
        setLoadAttempt(attempt => attempt + 1)
      }}
      mobile={mobile}
    />
  )
}

/**
 * The Past seasons section for a ranking history that has been requested: nothing while it is
 * loading (`history` and `error` both unset), a retry row if it failed.
 */
export function ProfilePastSeasonsView({
  user,
  history,
  error,
  onRetry,
  mobile,
}: {
  user: SbUser
  history: GetUserRankingHistoryResponse | undefined
  error: Error | undefined
  onRetry: () => void
  mobile: boolean
}) {
  const { t } = useTranslation()
  const currentMinuteMs = useCurrentMinuteMs()
  const [selectedType, setSelectedType] = useState<MatchmakingType>()

  const allSeasonsLink = (
    <ProfileSectionLink
      label={t('users.profile.allSeasons', 'All seasons')}
      href={urlPath`/users/${user.id}/${user.name}/${UserProfileSubPage.Seasons}`}
    />
  )
  const title = t('users.profile.pastSeasons', 'Past seasons')

  if (error) {
    return (
      <section>
        <ProfileSectionHeader title={title} mobile={mobile}>
          {allSeasonsLink}
        </ProfileSectionHeader>
        <ErrorRow
          message={t(
            'users.profile.pastSeasonsLoadError',
            'There was a problem loading past seasons.',
          )}
          onRetry={onRetry}
        />
      </section>
    )
  }
  if (!history) {
    return null
  }

  const byType = getPastSeasonsByType(history.history, history.seasons, new Date(currentMinuteMs))
  if (!byType.length) {
    return null
  }
  const shown = byType.find(s => s.matchmakingType === selectedType) ?? byType[0]

  const chips =
    byType.length > 1 ? (
      <Chips $mobile={mobile}>
        {byType.map(({ matchmakingType }) => (
          <FilterChip
            key={matchmakingType}
            label={matchmakingTypeToLabel(matchmakingType, t)}
            selected={matchmakingType === shown.matchmakingType}
            onClick={() => setSelectedType(matchmakingType)}
          />
        ))}
      </Chips>
    ) : null

  return (
    <section>
      <ProfileSectionHeader title={title} mobile={mobile}>
        {mobile ? (
          allSeasonsLink
        ) : (
          <HeaderControls>
            {chips}
            {allSeasonsLink}
          </HeaderControls>
        )}
      </ProfileSectionHeader>
      {mobile ? chips : null}
      <Grid $mobile={mobile}>
        {shown.entries.map(entry => (
          <PastSeasonItem key={entry.season.id} entry={entry} mobile={mobile} />
        ))}
      </Grid>
    </section>
  )
}

function PastSeasonItem({ entry, mobile }: { entry: PastSeasonEntry; mobile: boolean }) {
  const { t } = useTranslation()
  const currentMinuteMs = useCurrentMinuteMs()
  const size = mobile ? 56 : 80

  return (
    <Item $mobile={mobile}>
      <Badge
        player={entry.player}
        divisionContext={getDivisionContext(new Date(currentMinuteMs), entry.season)}
        size={size}
        $size={size}
      />
      <DivisionName $mobile={mobile}>{matchmakingDivisionToLabel(entry.division, t)}</DivisionName>
      <SeasonName $mobile={mobile}>{entry.season.name}</SeasonName>
    </Item>
  )
}
