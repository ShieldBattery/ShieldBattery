import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { getPlayerSlots } from '../../../common/lobbies'
import {
  getResultsByUser,
  getWinsByUser,
  LobbySeriesResult,
} from '../../../common/lobbies/lobby-series'
import { SlotType } from '../../../common/lobbies/slot'
import { SbUserId } from '../../../common/users/sb-user-id'
import { ConnectedAvatar } from '../../avatars/avatar'
import { useAppSelector } from '../../redux-hooks'
import { bodyMedium, labelMedium, labelSmall, singleLine } from '../../styles/typography'
import { ConnectedUsername } from '../../users/connected-username'
import { LobbyUserMenu } from '../lobby-menu-items'
import { ResultStrip } from './series-visuals'

const ScoreboardRoot = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
`

const ScoreboardHeader = styled.div`
  flex-shrink: 0;
  padding-bottom: 4px;

  display: flex;
  align-items: center;
  justify-content: space-between;

  border-bottom: 1px solid var(--theme-outline-variant);
`

const ScoreboardHeaderLabel = styled.div`
  ${labelSmall};
  color: var(--theme-on-surface-variant);
`

const ScoreboardRow = styled.div`
  flex-shrink: 0;
  min-height: 32px;

  display: flex;
  align-items: center;
  gap: 8px;
`

const ScoreboardRank = styled.div`
  ${labelMedium};
  width: 16px;
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

const ScoreboardAvatar = styled(ConnectedAvatar)`
  width: 24px;
  height: 24px;
  flex-shrink: 0;
`

const ScoreboardName = styled.div`
  ${bodyMedium};
  ${singleLine};
  flex-grow: 1;
  min-width: 0;
`

/** A player's results in play order, right-aligned beside their wins. */
const ScoreboardResults = styled.div`
  flex-shrink: 0;

  display: flex;
  align-items: center;
  gap: 3px;
`

/**
 * A player's wins and losses, set above the rest's for those who lead the standings. A cell of its
 * own width, so the results strips' right edges line up down the table.
 */
const ScoreboardRecord = styled.span<{ $leading: boolean }>`
  ${labelMedium};
  min-width: 5ch;
  flex-shrink: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
  ${props =>
    props.$leading
      ? css`
          color: var(--theme-on-surface);
          font-weight: 700;
        `
      : css`
          color: var(--theme-on-surface-variant);
        `}
`

/**
 * The lobby's running standings: every player who has won a game in this lobby, plus everyone
 * currently seated to play, ranked by wins.
 */
export function LobbyScoreboard() {
  const { t } = useTranslation()
  const series = useAppSelector(s => s.lobby.series)
  const lobby = useAppSelector(s => s.lobby.info)
  const usersById = useAppSelector(s => s.users.byId)

  const wins = getWinsByUser(series)
  const results = getResultsByUser(series)
  const seatedPlayerIds = getPlayerSlots(lobby)
    .filter(slot => slot.type === SlotType.Human)
    .map(slot => slot.userId)
    .filter((userId): userId is SbUserId => userId !== undefined)

  const standings = Array.from(new Set<SbUserId>([...wins.keys(), ...seatedPlayerIds]))
    .map(userId => ({
      userId,
      wins: wins.get(userId) ?? 0,
      results: results.get(userId) ?? [],
      name: usersById.get(userId)?.name ?? '…',
    }))
    .sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name))

  // Competition ranking: rows with equal wins share a rank, and the next distinct wins value
  // ranks by how many rows precede it, so e.g. wins 3, 1, 1, 0 rank 1, 2, 2, 4.
  const rows: Array<{
    userId: SbUserId
    wins: number
    results: ReadonlyArray<LobbySeriesResult>
    name: string
    rank: number
  }> = []
  let previousWins: number | undefined
  let previousRank = 0
  for (let index = 0; index < standings.length; index++) {
    const row = standings[index]
    const rank = row.wins === previousWins ? previousRank : index + 1
    previousWins = row.wins
    previousRank = rank
    rows.push({ ...row, rank })
  }

  return (
    <ScoreboardRoot
      role='region'
      aria-label={t('lobbies.room.series.standings', 'Standings')}
      tabIndex={0}>
      <ScoreboardHeader>
        <ScoreboardHeaderLabel>
          {t('lobbies.room.scoreboard.player', 'Player')}
        </ScoreboardHeaderLabel>
        <ScoreboardHeaderLabel>{t('lobbies.room.scoreboard.record', 'W-L')}</ScoreboardHeaderLabel>
      </ScoreboardHeader>
      {rows.map(row => {
        const leading = row.rank === 1 && row.wins > 0

        return (
          <ScoreboardRow key={row.userId}>
            <ScoreboardRank>{row.rank}</ScoreboardRank>
            <ScoreboardAvatar userId={row.userId} />
            <ScoreboardName>
              <ConnectedUsername userId={row.userId} UserMenu={LobbyUserMenu} />
            </ScoreboardName>
            {row.results.length ? (
              <ScoreboardResults>
                <ResultStrip results={row.results} size={16} showTally={false} />
              </ScoreboardResults>
            ) : null}
            <ScoreboardRecord $leading={leading}>
              {t('lobbies.room.results.tally', {
                defaultValue: '{{wins}}-{{losses}}',
                wins: row.wins,
                losses: row.results.filter(result => result === 'loss').length,
              })}
            </ScoreboardRecord>
          </ScoreboardRow>
        )
      })}
    </ScoreboardRoot>
  )
}
