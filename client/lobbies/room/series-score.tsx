import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { assertUnreachable } from '../../../common/assert-unreachable'
import { BestOfSideIndex } from '../../../common/lobbies/lobby-best-of'
import { getBestOfLeadingSide } from './best-of-display'

/** How one number of a series' score stands against the other: ahead of it, behind it, or level. */
export type ScoreEmphasis = 'leading' | 'trailing' | 'level'

export function getScoreEmphasis(
  score: readonly [number, number],
  side: BestOfSideIndex,
): ScoreEmphasis {
  const leadingSide = getBestOfLeadingSide(score)
  if (leadingSide === undefined) {
    return 'level'
  }
  return leadingSide === side ? 'leading' : 'trailing'
}

const trailingColor = 'rgb(from var(--theme-on-surface) r g b / 0.48)'

/**
 * Sets one number of a series' score apart from the other by weight and colour, so the side ahead
 * reads first. Meant to follow the typography token the number is set in, overriding only its
 * weight; level numbers keep the token's own weight.
 */
export function scoreEmphasisStyle(emphasis: ScoreEmphasis) {
  switch (emphasis) {
    case 'leading':
      return css`
        color: var(--theme-on-surface);
        font-weight: 700;
      `
    case 'trailing':
      return css`
        color: ${trailingColor};
        font-weight: 400;
      `
    case 'level':
      return css`
        color: var(--theme-on-surface);
      `
    default:
      return assertUnreachable(emphasis)
  }
}

/**
 * Lays out the score's numbers and dash. Its font comes from whoever styles it (compose a typography
 * token through `className`), as does the space between its parts (`gap`).
 */
const ScoreRoot = styled.span`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25em;

  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const ScoreNumber = styled.span<{ $emphasis: ScoreEmphasis }>`
  ${props => scoreEmphasisStyle(props.$emphasis)};
`

/** Smaller than the numbers, so it separates them without reading as a bar between them. */
const ScoreDash = styled.span`
  font-size: 0.6em;
  color: ${trailingColor};
  font-weight: 400;
`

/**
 * A best-of series' score as two numbers around a dash, the one ahead set above the other. It reads
 * out as the score's translated text, whatever its parts look like.
 */
export function SeriesScore({
  score,
  className,
  testId,
}: {
  score: readonly [number, number]
  className?: string
  testId?: string
}) {
  const { t } = useTranslation()
  const [score1, score2] = score
  return (
    <ScoreRoot
      className={className}
      role='img'
      aria-label={t('lobbies.room.bestOf.score', {
        defaultValue: '{{score1}} – {{score2}}',
        score1,
        score2,
      })}
      data-testid={testId}>
      <ScoreNumber aria-hidden={true} $emphasis={getScoreEmphasis(score, 0)}>
        {score1}
      </ScoreNumber>
      <ScoreDash aria-hidden={true}>–</ScoreDash>
      <ScoreNumber aria-hidden={true} $emphasis={getScoreEmphasis(score, 1)}>
        {score2}
      </ScoreNumber>
    </ScoreRoot>
  )
}
