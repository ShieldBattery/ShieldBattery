import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { GameSource } from '../../common/games/configuration'
import { gameTypeToLabel } from '../../common/games/game-type'
import { GameRecordJson, getGameTypeLabel } from '../../common/games/games'
import { MapInfoJson } from '../../common/maps'
import { RelativeTime } from '../i18n/date-formats'
import { durationFormat, useFormat } from '../i18n/locale-formats'
import { bodyLarge, displayLarge, labelMedium } from '../styles/typography'
import { formatGameLengthWithUnits } from './game-time'

const gameLengthFormat = durationFormat({
  style: 'narrow',
  minutesDisplay: 'always',
  secondsDisplay: 'always',
})

const Root = styled.div`
  position: relative;
  padding: 24px 24px 0;

  display: flex;
  flex-direction: column;
`

/** The map's image, fading into the page from its right edge. */
const BackdropImage = styled.img`
  position: absolute;
  top: 0;
  right: 24px;
  width: 60%;
  height: 100%;

  border-radius: 0 8px 0 0;
  mask-image:
    linear-gradient(90deg, transparent 0%, #000 62%),
    linear-gradient(0deg, transparent 0%, #000 55%);
  mask-composite: intersect;
  object-fit: cover;
  opacity: 0.6;
  pointer-events: none;
`

const BannerContent = styled.div`
  position: relative;
  min-width: 0;
`

const EyebrowRow = styled.div`
  min-height: 24px;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
`

const Eyebrow = styled.span`
  ${labelMedium};

  color: var(--theme-amber);
  letter-spacing: 1.6px;
  text-transform: uppercase;
`

const StatusChip = styled.div<{ $color: string }>`
  ${labelMedium};

  height: 24px;
  padding: 0 12px;

  display: flex;
  align-items: center;
  flex-shrink: 0;

  border: 1px solid currentColor;
  border-radius: 12px;
  color: ${props => props.$color};
  white-space: nowrap;
`

export type HeadlineTone = 'positive' | 'negative' | 'neutral'

const TONE_COLORS: Record<HeadlineTone, string> = {
  positive: 'var(--theme-positive)',
  negative: 'var(--theme-negative)',
  neutral: 'var(--theme-on-surface)',
}

const Headline = styled.h1<{ $tone: HeadlineTone }>`
  ${displayLarge};

  margin: 8px 0 4px;

  color: ${props => TONE_COLORS[props.$tone]};
`

const MetaLine = styled.div`
  ${bodyLarge};

  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 8px;

  color: var(--theme-on-surface-variant);
`

const MetaSeparator = styled.span`
  color: var(--theme-outline);
`

export interface GameResultsBannerProps {
  game: ReadonlyDeep<GameRecordJson>
  /** The game's map, for the backdrop. */
  map: ReadonlyDeep<MapInfoJson> | undefined
  headline: string
  headlineTone: HeadlineTone
  /** The game is being played right now. */
  isLive: boolean
  /** Disputed, for a viewer who may see that. */
  showDisputed: boolean
  /** A review of the disputed results is waiting on an admin, for a viewer who may see that. */
  showReviewRequested: boolean
  /** Hides the game's length, which gives away how the game went. */
  masked: boolean
}

/**
 * The top of the results page: what kind of game it was, how it ended, when it was played and how
 * long it lasted, over a backdrop of its map.
 */
export function GameResultsBanner({
  game,
  map,
  headline,
  headlineTone,
  isLive,
  showDisputed,
  showReviewRequested,
  masked,
}: GameResultsBannerProps) {
  const { t } = useTranslation()
  const lengthFormatter = useFormat(gameLengthFormat)
  const [failedBackdropUrl, setFailedBackdropUrl] = useState<string>()

  const eyebrow =
    game.config.gameSource === GameSource.Lobby
      ? t('gameDetails.eyebrowCustomGame', {
          defaultValue: 'Custom game · {{gameType}}',
          gameType: gameTypeToLabel(game.config.gameType, t),
        })
      : getGameTypeLabel(game, t)
  const showLength = !!game.gameLength && !masked

  return (
    <Root>
      {map?.image1024Url && map.image1024Url !== failedBackdropUrl ? (
        <BackdropImage
          src={map.image1024Url}
          alt=''
          draggable={false}
          onError={() => setFailedBackdropUrl(map.image1024Url)}
        />
      ) : null}
      <BannerContent>
        <EyebrowRow>
          <Eyebrow>{eyebrow}</Eyebrow>
          {isLive ? (
            <StatusChip $color='var(--color-amber90)'>
              {t('gameDetails.statusLive', 'Live')}
            </StatusChip>
          ) : null}
          {game.manuallyResolved ? (
            <StatusChip $color='var(--theme-on-surface-variant)'>
              {t('gameDetails.statusManuallyResolved', 'Manually resolved')}
            </StatusChip>
          ) : null}
          {showDisputed ? (
            <StatusChip $color='var(--theme-amber)'>
              {t('gameDetails.statusDisputed', 'Disputed')}
            </StatusChip>
          ) : null}
          {showReviewRequested ? (
            <StatusChip $color='var(--theme-on-surface-variant)'>
              {t('gameDetails.statusReviewRequested', 'Review requested')}
            </StatusChip>
          ) : null}
        </EyebrowRow>
        <Headline $tone={headlineTone}>{headline}</Headline>
        <MetaLine>
          <RelativeTime timestampMs={game.startTime} style='long' />
          {showLength ? (
            <>
              <MetaSeparator aria-hidden={true}>·</MetaSeparator>
              <span>{formatGameLengthWithUnits(game.gameLength!, lengthFormatter)}</span>
            </>
          ) : null}
        </MetaLine>
      </BannerContent>
    </Root>
  )
}
