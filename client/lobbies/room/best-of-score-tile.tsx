import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { ReconciledResult } from '../../../common/games/results'
import {
  BestOfSideIndex,
  getBestOfScore,
  getBestOfSideName,
  LobbyBestOfJson,
} from '../../../common/lobbies/lobby-best-of'
import { SbUserId } from '../../../common/users/sb-user-id'
import { PlayerResultMarker } from '../../games/result-chip'
import { buttonReset } from '../../material/button-reset'
import { EllipsizedText } from '../../material/ellipsized-text'
import { Tooltip } from '../../material/tooltip'
import { bodyMedium, singleLine, titleMedium } from '../../styles/typography'
import { getBestOfSideResult } from './best-of-display'
import { useUserNames } from './best-of-parts'
import { getScoreEmphasis, ScoreEmphasis, scoreEmphasisStyle } from './series-score'

/** The frame of a timeline tile that opens something, shared by the score tile and the game tiles. */
export const timelineTileButton = css`
  ${buttonReset};

  border-radius: 8px;
  background-color: rgb(from var(--theme-container-low) r g b / 0.7);
  backdrop-filter: blur(4px);
  outline: 1px solid rgb(from var(--theme-on-surface) r g b / 0.08);
  text-align: left;

  &:hover,
  &:focus-visible {
    background-color: rgb(from var(--theme-container-low) r g b / 0.9);
    outline-color: rgb(from var(--theme-on-surface) r g b / 0.2);
  }
`

/** The best-of series' score at the start of the timeline, which opens the series' full results. */
const ScoreTile = styled.button`
  ${timelineTileButton};
  flex: 0 1 208px;
  min-width: 160px;
  padding: 8px 12px;

  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
`

const ScoreRow = styled.div`
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 8px;
`

/** The side's label: its first player's name, which ellipsizes, then the count of the others. */
const ScoreSideLabel = styled(Tooltip)`
  flex: 1 1 auto;
  min-width: 0;
`

const ScoreSideContent = styled.div`
  ${bodyMedium};
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 4px;
`

const ScoreSideName = styled.span`
  ${singleLine};
  min-width: 0;
`

const ScoreSideMore = styled.span`
  flex-shrink: 0;
  white-space: nowrap;
`

/** A named side's label: its name, which ellipsizes with a tooltip showing it whole. */
const ScoreSideTitle = styled(EllipsizedText)`
  ${bodyMedium};
  flex: 1 1 auto;
  min-width: 0;
`

const ScoreValue = styled.span<{ $emphasis: ScoreEmphasis }>`
  ${titleMedium};
  ${props => scoreEmphasisStyle(props.$emphasis)};
  flex-shrink: 0;
  min-width: 2ch;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
`

/**
 * One side's row in the score tile: who it is, and how many games it has won. A named side reads by
 * its name; an unnamed side reads by its first member and how many others it has.
 */
function BestOfScoreRow({
  side,
  sideIndex,
  name,
  score,
  emphasis,
  result,
}: {
  side: ReadonlyArray<SbUserId>
  sideIndex: BestOfSideIndex
  name: string | undefined
  score: number
  /** How the side's number stands against the other side's. */
  emphasis: ScoreEmphasis
  /** How the series ended for the side, once it has, to mark the side with. */
  result: ReconciledResult | undefined
}) {
  const { t } = useTranslation()
  const names = useUserNames(side)
  const testId = `best-of-score-row-${sideIndex + 1}`
  // Both sides of a series always have a result or lack one together, so their rows stay aligned.
  const resultMarker = result !== undefined ? <PlayerResultMarker result={result} /> : null

  if (name !== undefined) {
    return (
      <ScoreRow data-testid={testId}>
        {resultMarker}
        <ScoreSideTitle text={name} />
        <ScoreValue $emphasis={emphasis}>{score}</ScoreValue>
      </ScoreRow>
    )
  }

  return (
    <ScoreRow data-testid={testId}>
      {resultMarker}
      <ScoreSideLabel text={names.join(', ')} tabIndex={-1}>
        <ScoreSideContent>
          <ScoreSideName>{names[0] ?? '…'}</ScoreSideName>
          {names.length > 1 ? (
            <ScoreSideMore>
              {t('lobbies.room.bestOf.sideMore', {
                defaultValue: '+{{extra}}',
                extra: names.length - 1,
              })}
            </ScoreSideMore>
          ) : null}
        </ScoreSideContent>
      </ScoreSideLabel>
      <ScoreValue $emphasis={emphasis}>{score}</ScoreValue>
    </ScoreRow>
  )
}

/**
 * The timeline's leading tile while it shows a best-of series: a row per side with the games it
 * has won, the side ahead set above the other. Once the series is won or drawn, its sides carry a
 * result chip; while it runs, or when it ended early, nothing marks either of them. Clicking it
 * opens the series' full results.
 */
export function BestOfScoreTile({
  bestOf,
  onOpenResults,
}: {
  bestOf: LobbyBestOfJson
  onOpenResults: () => void
}) {
  const { t } = useTranslation()
  const score = getBestOfScore(bestOf)

  return (
    <ScoreTile
      type='button'
      aria-label={t('lobbies.room.bestOf.fullResultsWithScore', {
        defaultValue: 'Full results, {{score}}',
        score: t('lobbies.room.bestOf.score', {
          defaultValue: '{{score1}} – {{score2}}',
          score1: score[0],
          score2: score[1],
        }),
      })}
      onClick={onOpenResults}
      data-testid='best-of-score-tile'>
      {([0, 1] as const).map(sideIndex => (
        <BestOfScoreRow
          key={sideIndex}
          side={bestOf.sides[sideIndex]}
          sideIndex={sideIndex}
          name={getBestOfSideName(bestOf, sideIndex)}
          score={score[sideIndex]}
          emphasis={getScoreEmphasis(score, sideIndex)}
          result={getBestOfSideResult(bestOf, sideIndex)}
        />
      ))}
    </ScoreTile>
  )
}
