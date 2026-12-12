import {
  animate,
  AnimationPlaybackControls,
  MotionValue,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from 'motion/react'
import * as m from 'motion/react-m'
import React, { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { getErrorStack } from '../../common/errors'
import { LeagueJson } from '../../common/leagues/leagues'
import {
  MatchmakingDivision,
  matchmakingDivisionToLabel,
  NUM_PLACEMENT_MATCHES,
} from '../../common/matchmaking'
import { audioManager, AvailableSound, FadeableSound } from '../audio/audio-manager'
import { useIsDocumentVisible } from '../dom/document-visibility'
import { TransInterpolation } from '../i18n/i18next'
import { numberFormat, useFormat } from '../i18n/locale-formats'
import { LeagueBadge } from '../leagues/league-badge'
import { useLocalizedLeague } from '../leagues/use-localized-league'
import logger from '../logging/logger'
import { Tooltip } from '../material/tooltip'
import { bodyMedium, displaySmall, labelMedium, singleLine, titleSmall } from '../styles/typography'
import {
  DivisionBarStep,
  getBarFraction,
  PostGameStanding,
  splitLeagueCells,
  StandingBeforeResult,
  StandingChange,
} from './post-game-view'
import { DivisionIcon } from './rank-icon'

/** The height of the window below which the screen tightens its spacing. */
export const SHORT_WINDOW_QUERY = '@media (max-height: 800px)'

const StripRoot = styled.div<{ $hasLeagues: boolean }>`
  padding-top: 20px;
  border-top: 1px solid rgb(from var(--theme-outline-variant) r g b / 0.5);

  display: grid;
  grid-template-columns: ${props =>
    props.$hasLeagues ? '104px minmax(0, 1fr) auto auto' : '104px minmax(0, 1fr) 168px'};
  align-items: center;
  column-gap: 16px;

  ${SHORT_WINDOW_QUERY} {
    padding-top: 12px;
  }
`

const BadgeSlot = styled.div`
  width: 88px;
  height: 88px;

  ${SHORT_WINDOW_QUERY} {
    width: 72px;
    height: 72px;
  }
`

const StyledDivisionIcon = styled(DivisionIcon)`
  width: 100%;
  height: 100%;
`

const Middle = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const DivisionLabel = styled.div`
  ${titleSmall};
  ${singleLine};
  color: var(--theme-on-surface-variant);

  & > strong {
    color: var(--theme-on-surface);
    font-weight: inherit;
  }
`

const BarTrack = styled.div`
  position: relative;
  height: 8px;
  border-radius: 4px;
  overflow: hidden;

  background-color: var(--theme-grey-blue-container);
`

const BarFill = styled(m.div)`
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;

  background-color: var(--theme-amber);
`

const BarSegment = styled(m.div)<{ $gain: boolean }>`
  position: absolute;
  top: 0;
  bottom: 0;

  background-color: ${props => (props.$gain ? 'var(--theme-positive)' : 'var(--theme-negative)')};
`

const Scale = styled.div`
  ${labelMedium};
  display: grid;
  grid-template-columns: 1fr auto 1fr;

  color: var(--theme-on-surface-variant);
  font-feature-settings: 'tnum' on;

  & > :last-child {
    text-align: end;
  }
`

const ScaleCurrent = styled(m.span)`
  color: var(--theme-on-surface);
`

const Pips = styled.div`
  display: grid;
  grid-template-columns: repeat(${NUM_PLACEMENT_MATCHES}, 1fr);
  gap: 4px;
`

const Pip = styled.div<{ $on: boolean }>`
  height: 8px;
  border-radius: 4px;
  background-color: ${props =>
    props.$on ? 'var(--theme-amber)' : 'var(--theme-grey-blue-container)'};
`

const Numbers = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
`

const PointsLine = styled.div`
  display: flex;
  align-items: baseline;
  gap: 6px;
  white-space: nowrap;
`

const PointsValue = styled(m.span)<{ $sign: number }>`
  ${displaySmall};
  color: ${props => {
    if (props.$sign > 0) return 'var(--theme-positive)'
    if (props.$sign < 0) return 'var(--theme-negative)'
    return 'var(--theme-on-surface)'
  }};
`

const PointsLabel = styled.span`
  ${titleSmall};
  color: var(--theme-on-surface-variant);
`

const MmrLine = styled.div`
  ${labelMedium};
  white-space: nowrap;
  color: var(--theme-on-surface-variant);
  font-feature-settings: 'tnum' on;
`

const StatusText = styled.div`
  ${bodyMedium};
  text-align: end;
  color: var(--theme-on-surface-variant);
`

const Leagues = styled.div`
  align-self: stretch;
  padding-left: 16px;
  border-left: 1px solid rgb(from var(--theme-outline-variant) r g b / 0.5);

  display: grid;
  grid-auto-flow: column;
  grid-template-rows: repeat(3, 24px);
  align-content: center;
  column-gap: 16px;
  row-gap: 4px;

  ${SHORT_WINDOW_QUERY} {
    grid-template-rows: repeat(3, 20px);
  }
`

const LeagueCellRoot = styled.div`
  ${titleSmall};
  height: 100%;
  display: flex;
  align-items: center;
  gap: 6px;

  font-feature-settings: 'tnum' on;
`

const LeagueCellBadge = styled(LeagueBadge)`
  width: 24px;
  height: 24px;
  flex-shrink: 0;

  ${SHORT_WINDOW_QUERY} {
    width: 20px;
    height: 20px;
  }
`

const OverflowTooltip = styled(Tooltip)`
  && {
    display: flex;
    align-items: stretch;
  }
  justify-self: start;
`

const OverflowPill = styled.div`
  ${titleSmall};
  height: 100%;
  padding-inline: 6px;
  display: flex;
  align-items: center;

  border: 1px solid var(--theme-outline);
  border-radius: 6px;
  color: var(--theme-on-surface-variant);
`

const OverflowList = styled.div`
  display: grid;
  grid-template-columns: auto auto;
  column-gap: 12px;
`

function useSignedFormat() {
  return useFormat(numberFormat({ signDisplay: 'exceptZero' }))
}

function useZeroSignedFormat() {
  return useFormat(numberFormat({ signDisplay: 'always' }))
}

function DivisionBadge({ division }: { division: MatchmakingDivision }) {
  return (
    <BadgeSlot>
      <StyledDivisionIcon division={division} size={88} />
    </BadgeSlot>
  )
}

function DivisionBar({ step, points }: { step: DivisionBarStep; points: MotionValue<number> }) {
  const format = useFormat(numberFormat())
  const fromFraction = getBarFraction(step, step.from)
  const fillWidth = useTransform(
    points,
    p => `${Math.min(fromFraction, getBarFraction(step, p)) * 100}%`,
  )
  const segmentLeft = useTransform(
    points,
    p => `${Math.min(fromFraction, getBarFraction(step, p)) * 100}%`,
  )
  const segmentWidth = useTransform(
    points,
    p => `${Math.abs(getBarFraction(step, p) - fromFraction) * 100}%`,
  )
  const current = useTransform(points, p => format.format(Math.round(p)))

  return (
    <>
      <BarTrack>
        <BarFill style={{ width: fillWidth }} />
        <BarSegment
          $gain={step.to >= step.from}
          style={{ left: segmentLeft, width: segmentWidth }}
        />
      </BarTrack>
      <Scale>
        <span>{format.format(step.low)}</span>
        <ScaleCurrent>{current}</ScaleCurrent>
        <span>{format.format(step.high)}</span>
      </Scale>
    </>
  )
}

function PlacementPips({ filled }: { filled: number }) {
  return (
    <Pips>
      {Array.from({ length: NUM_PLACEMENT_MATCHES }, (_, i) => (
        <Pip key={i} $on={i < filled} />
      ))}
    </Pips>
  )
}

function PlacementLabel({ match }: { match: number }) {
  const { t } = useTranslation()
  return (
    <DivisionLabel>
      {t('matchmaking.postGame.placementMatch', {
        defaultValue: 'Placement match {{match}} of {{total}}',
        match,
        total: NUM_PLACEMENT_MATCHES,
      })}
    </DivisionLabel>
  )
}

/** The standing as it was going into the game, while the server's result is not in or not needed. */
function StandingBefore({ before, status }: { before: StandingBeforeResult; status?: string }) {
  const { t } = useTranslation()
  const staticPoints = useMotionValue(before.bar?.to ?? 0)

  let middle: React.ReactNode
  if (before.placementsPlayed !== undefined) {
    middle = (
      <>
        <PlacementLabel match={Math.min(before.placementsPlayed + 1, NUM_PLACEMENT_MATCHES)} />
        <PlacementPips filled={before.placementsPlayed} />
      </>
    )
  } else {
    middle = (
      <>
        <DivisionLabel>
          <strong>{matchmakingDivisionToLabel(before.division, t)}</strong>
        </DivisionLabel>
        {before.bar ? <DivisionBar step={before.bar} points={staticPoints} /> : null}
      </>
    )
  }

  return (
    <StripRoot $hasLeagues={false}>
      <DivisionBadge division={before.division} />
      <Middle>{middle}</Middle>
      <Numbers>{status ? <StatusText>{status}</StatusText> : null}</Numbers>
    </StripRoot>
  )
}

function LeagueCell({
  league,
  pointsChange,
}: {
  league: ReadonlyDeep<LeagueJson>
  pointsChange: number
}) {
  const localized = useLocalizedLeague(league)
  const format = useZeroSignedFormat()
  return (
    <Tooltip text={localized.name} position='top' tabIndex={0}>
      <LeagueCellRoot>
        <LeagueCellBadge leagueName={localized.name} badgeUrl={league.badgePath} />
        {format.format(Math.round(pointsChange))}
      </LeagueCellRoot>
    </Tooltip>
  )
}

function OverflowLeagueName({ league }: { league: ReadonlyDeep<LeagueJson> }) {
  return <span>{useLocalizedLeague(league).name}</span>
}

function LeagueCells({ leagues }: { leagues: StandingChange['leagues'] }) {
  const format = useZeroSignedFormat()
  const { shown, overflow } = splitLeagueCells(leagues)
  return (
    <Leagues>
      {shown.map(({ league, pointsChange }) => (
        <LeagueCell key={league.id} league={league} pointsChange={pointsChange} />
      ))}
      {overflow.length ? (
        <OverflowTooltip
          position='top'
          tabIndex={0}
          text={
            <OverflowList>
              {overflow.map(({ league, pointsChange }) => (
                <React.Fragment key={league.id}>
                  <OverflowLeagueName league={league} />
                  <span>{format.format(Math.round(pointsChange))}</span>
                </React.Fragment>
              ))}
            </OverflowList>
          }>
          <OverflowPill>+{overflow.length}</OverflowPill>
        </OverflowTooltip>
      ) : null}
    </Leagues>
  )
}

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** How long the bar takes to cross `fraction` of its length. */
function barDuration(fraction: number) {
  return Math.min(Math.max(fraction * 2, 0.6), 2)
}

/**
 * The standing once the server's result is in. Its reveal (the points and MMR counting up and the
 * bar's change growing) plays once, after the window is in view, unless `revealPlayed` was already
 * set when it appeared or the user prefers reduced motion, in which case the final values show
 * straight away.
 */
function StandingChanged({
  standing,
  revealPlayed,
  onRevealPlayed,
}: {
  standing: StandingChange
  revealPlayed: boolean
  onRevealPlayed: () => void
}) {
  const { t } = useTranslation()
  const signedFormat = useSignedFormat()
  const zeroSignedFormat = useZeroSignedFormat()
  const reducedMotion = useReducedMotion()
  const pageInView = useIsDocumentVisible()
  const [shouldAnimate] = useState(() => !revealPlayed && !reducedMotion)

  const { change, steps } = standing
  const lastStep = Math.max(steps.length - 1, 0)
  const [stepIndex, setStepIndex] = useState(shouldAnimate ? 0 : lastStep)
  const pointsDelta = useMotionValue(shouldAnimate ? 0 : change.pointsChange)
  const mmrDelta = useMotionValue(shouldAnimate ? 0 : change.ratingChange)
  const barPoints = useMotionValue(
    shouldAnimate ? (steps[0]?.from ?? 0) : (steps[lastStep]?.to ?? 0),
  )
  const pointsText = useTransform(pointsDelta, v => zeroSignedFormat.format(Math.round(v)))
  const mmrText = useTransform(mmrDelta, v => signedFormat.format(Math.round(v)))

  const markPlayed = useEffectEvent(onRevealPlayed)
  // The standing gets rebuilt (with new object identities) whenever the screen's state or the
  // game's record updates, so the reveal is keyed on the change's values and reads the rest of the
  // standing when it starts
  const getRevealSteps = useEffectEvent(() => ({ steps, label: standing.label }))
  const { gameId, pointsChange, ratingChange, points } = change
  const finishedRef = useRef(false)

  useEffect(() => {
    if (!shouldAnimate) {
      markPlayed()
    }
  }, [shouldAnimate])

  useEffect(() => {
    if (!shouldAnimate || !pageInView || finishedRef.current) {
      return undefined
    }
    markPlayed()

    // Leaving view (or unmounting) stops the reveal; coming back into view plays it from the start
    let canceled = false
    const controlsList: AnimationPlaybackControls[] = []
    let sound: FadeableSound | undefined

    const { steps, label } = getRevealSteps()
    const run = async () => {
      // An effect run that is cleaned up synchronously (as React's development double-invocation
      // of mount effects does) must not start a sound or animations, so the run waits a microtask
      // to learn whether it was canceled.
      await Promise.resolve()
      if (canceled) {
        return
      }
      pointsDelta.jump(0)
      mmrDelta.jump(0)
      barPoints.jump(steps[0]?.from ?? 0)
      setStepIndex(0)

      audioManager.playSound(AvailableSound.PointReveal)
      const numberControls = [
        animate(pointsDelta, pointsChange, { duration: 0.75, ease: 'easeOut' }),
        animate(mmrDelta, ratingChange, { duration: 0.75, ease: 'easeOut' }),
      ]
      controlsList.push(...numberControls)

      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]
        if (i > 0) {
          barPoints.jump(step.from)
          setStepIndex(i)
          if (label !== 'demoted') {
            audioManager.playSound(AvailableSound.RankUp)
          }
          await delay(400)
          if (canceled) {
            return
          }
        }
        if (step.to === step.from) {
          continue
        }

        const fraction = Math.abs(getBarFraction(step, step.to) - getBarFraction(step, step.from))
        sound = audioManager.playFadeableSound(AvailableSound.ScoreCount, { loop: true })
        const controls = animate(barPoints, step.to, {
          duration: barDuration(fraction),
          ease: 'easeInOut',
        })
        controlsList.push(controls)
        await controls
        sound?.fadeOut(0.1)
        sound = undefined
        if (canceled) {
          return
        }
      }

      // Only a reveal that played to the end counts as finished: one stopped part way (by leaving
      // view, or by the effect rerunning) plays again from the start
      await Promise.all(numberControls)
      if (canceled) {
        return
      }
      finishedRef.current = true
    }

    run().catch(err => logger.warning(`Error while revealing standing: ${getErrorStack(err)}`))

    return () => {
      canceled = true
      for (const controls of controlsList) {
        controls.stop()
      }
      sound?.fadeOut(0.1)
    }
  }, [
    shouldAnimate,
    pageInView,
    gameId,
    points,
    pointsChange,
    ratingChange,
    pointsDelta,
    mmrDelta,
    barPoints,
  ])

  const step: DivisionBarStep | undefined = steps[stepIndex]
  const finalStep: DivisionBarStep | undefined = steps[lastStep]
  const isPlacement = standing.placementMatch !== undefined
  const division = isPlacement
    ? MatchmakingDivision.Unrated
    : (step?.division ?? MatchmakingDivision.Unrated)

  let label: React.ReactNode
  if (isPlacement) {
    label = <PlacementLabel match={standing.placementMatch!} />
  } else {
    const divisionName = matchmakingDivisionToLabel(
      finalStep?.division ?? MatchmakingDivision.Unrated,
      t,
    )
    switch (standing.label) {
      case 'promoted':
        label = (
          <DivisionLabel>
            <Trans t={t} i18nKey='matchmaking.postGame.promoted'>
              Promoted to <strong>{{ division: divisionName } as TransInterpolation}</strong>
            </Trans>
          </DivisionLabel>
        )
        break
      case 'demoted':
        label = (
          <DivisionLabel>
            <Trans t={t} i18nKey='matchmaking.postGame.demoted'>
              Demoted to <strong>{{ division: divisionName } as TransInterpolation}</strong>
            </Trans>
          </DivisionLabel>
        )
        break
      case 'placed':
        label = (
          <DivisionLabel>
            <Trans t={t} i18nKey='matchmaking.postGame.placed'>
              Placed in <strong>{{ division: divisionName } as TransInterpolation}</strong>
            </Trans>
          </DivisionLabel>
        )
        break
      case 'division':
        label = (
          <DivisionLabel>
            <strong>{divisionName}</strong>
          </DivisionLabel>
        )
        break
      default:
        standing.label satisfies never
    }
  }

  let bar: React.ReactNode = null
  if (isPlacement) {
    bar = <PlacementPips filled={standing.placementMatch!} />
  } else if (step && step.high > step.low) {
    bar = <DivisionBar key={stepIndex} step={step} points={barPoints} />
  }

  const roundedPoints = Math.round(change.pointsChange)
  const pointsLine = (
    <PointsLine>
      <PointsValue $sign={roundedPoints}>{pointsText}</PointsValue>
      <PointsLabel>
        {t('matchmaking.postGame.pointsLabel', {
          defaultValue_one: 'point',
          defaultValue_other: 'points',
          count: Math.abs(roundedPoints),
        })}
      </PointsLabel>
    </PointsLine>
  )

  return (
    <StripRoot $hasLeagues={standing.leagues.length > 0}>
      <DivisionBadge division={division} />
      <Middle>
        {label}
        {bar}
      </Middle>
      <Numbers>
        {standing.bonusSplit ? (
          <Tooltip
            position='top'
            tabIndex={0}
            text={t('matchmaking.postGame.bonusSplit', {
              defaultValue: 'Base {{base}} · Bonus {{bonus}}',
              base: zeroSignedFormat.format(Math.round(standing.bonusSplit.base)),
              bonus: zeroSignedFormat.format(Math.round(standing.bonusSplit.bonus)),
            })}>
            {pointsLine}
          </Tooltip>
        ) : (
          pointsLine
        )}
        {isPlacement ? null : (
          <MmrLine>
            <m.span>{mmrText}</m.span> {t('matchmaking.postGame.mmr', 'MMR')}
          </MmrLine>
        )}
      </Numbers>
      {standing.leagues.length ? <LeagueCells leagues={standing.leagues} /> : null}
    </StripRoot>
  )
}

const NoticeRoot = styled.div`
  padding-top: 20px;
  border-top: 1px solid rgb(from var(--theme-outline-variant) r g b / 0.5);

  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;

  ${SHORT_WINDOW_QUERY} {
    padding-top: 12px;
  }
`

const NoticeText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

/** The standing strip under the players, in whichever state the result has it. */
export function PostGameStandingStrip({
  standing,
  disputeNotice,
  disputeAction,
  revealPlayed,
  onRevealPlayed,
}: {
  standing: PostGameStanding
  /** What a disputed game's results changed, shown in place of the strip. */
  disputeNotice?: string
  /** An action shown under the dispute notice (requesting a review). */
  disputeAction?: React.ReactNode
  revealPlayed: boolean
  onRevealPlayed: () => void
}) {
  const { t } = useTranslation()
  switch (standing.kind) {
    case 'pending':
      return (
        <StandingBefore
          before={standing.before}
          status={t('matchmaking.postGame.pending', 'Pending')}
        />
      )
    case 'confirming':
      return (
        <StandingBefore
          before={standing.before}
          status={t('matchmaking.postGame.confirming', 'Confirming result…')}
        />
      )
    case 'unchanged':
      return <StandingBefore before={standing.before} />
    case 'changed':
      return (
        <StandingChanged
          standing={standing.standing}
          revealPlayed={revealPlayed}
          onRevealPlayed={onRevealPlayed}
        />
      )
    case 'disputed':
      return (
        <NoticeRoot>
          {disputeNotice ? <NoticeText>{disputeNotice}</NoticeText> : null}
          {disputeAction}
        </NoticeRoot>
      )
    case 'none':
      return null
    default:
      return standing satisfies never
  }
}
