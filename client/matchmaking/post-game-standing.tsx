import {
  animate,
  AnimatePresence,
  AnimationPlaybackControls,
  MotionValue,
  Transition,
  useMotionValue,
  useReducedMotion,
  useTransform,
  Variants,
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
import { numberFormat, roundDelta, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { LeagueBadge } from '../leagues/league-badge'
import { useLocalizedLeague } from '../leagues/use-localized-league'
import logger from '../logging/logger'
import { Tooltip } from '../material/tooltip'
import {
  bodyMedium,
  displaySmall,
  labelMedium,
  singleLine,
  titleLarge,
  titleSmall,
} from '../styles/typography'
import { PlacementPips } from './placement-pips'
import {
  ChampionStep,
  DivisionBarStep,
  getBarFraction,
  getRankDigitPosition,
  getRankLeadingZeros,
  getRankSpin,
  PostGameStanding,
  RankDigitSpin,
  splitLeagueCells,
  StandingBeforeResult,
  StandingChange,
  StandingStep,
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
  position: relative;
  width: 88px;
  height: 88px;

  ${SHORT_WINDOW_QUERY} {
    width: 72px;
    height: 72px;
  }
`

const BadgeArt = styled(m.div)`
  position: absolute;
  inset: 0;
`

const StyledDivisionIcon = styled(DivisionIcon)`
  width: 100%;
  height: 100%;

  filter: saturate(var(--_saturate, 100%)) brightness(var(--_brightness, 1)) blur(var(--_blur, 0));
`

const Middle = styled.div<{ $tight?: boolean }>`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;

  ${SHORT_WINDOW_QUERY} {
    gap: ${props => (props.$tight ? '4px' : '8px')};
  }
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

const RankLine = styled.div`
  ${titleLarge};
  height: 32px;
  display: flex;
  align-items: center;

  font-feature-settings: 'tnum' on;

  ${SHORT_WINDOW_QUERY} {
    height: 28px;
    line-height: 28px;
  }
`

const RankHash = styled.span`
  color: var(--theme-on-surface-variant);
`

const RankDigits = styled.span`
  height: 100%;
  margin-right: 12px;
  display: inline-flex;
  overflow: hidden;

  color: var(--theme-on-surface);
`

const RankDigitPlace = styled.span<{ $collapsed: boolean }>`
  width: ${props => (props.$collapsed ? '0px' : '1ch')};
  height: 100%;
  flex: none;
  overflow: hidden;

  opacity: ${props => (props.$collapsed ? 0 : 1)};
  transition:
    width 250ms ease-out,
    opacity 250ms ease-out;
`

/** The digits 0 to 9 and a second 0, stacked, so a place can turn from 9 back around to 0. */
const RankDigitStrip = styled(m.span)`
  display: flex;
  flex-direction: column;
  align-items: center;

  transition: opacity 150ms;
`

const RankMove = styled(m.span)<{ $up: boolean }>`
  ${titleSmall};
  display: inline-flex;
  align-items: center;
  gap: 2px;

  color: ${props => (props.$up ? 'var(--theme-positive)' : 'var(--theme-negative)')};
`

const PointsTotal = styled.div`
  ${labelMedium};
  ${singleLine};
  color: var(--theme-on-surface-variant);
  font-feature-settings: 'tnum' on;

  & > strong {
    color: var(--theme-on-surface);
    font-weight: inherit;
  }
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

const badgeVariants: Variants = {
  initial: {
    opacity: 0,
    scale: 0.1,
    '--_saturate': '225%',
    '--_brightness': 2,
    '--_blur': '8px',
  },
  animate: { opacity: 1, scale: 1, '--_saturate': '100%', '--_brightness': 1, '--_blur': '0px' },
  exit: { opacity: 0, scale: 0.6, transition: { type: 'spring', duration: 0.1, bounce: 0 } },
}

const badgeTransition: Transition = {
  default: { type: 'spring', duration: 0.5, bounce: 0 },
  opacity: { type: 'spring', duration: 0.3, bounce: 0 },
  scale: { type: 'spring', visualDuration: 0.4, bounce: 0.3 },
}

/**
 * The strip's badge. Whenever `artKey` (what the art shows) changes, the new art punches in: it
 * grows from small with a bounce out of a bright, blurred flash, after the old art shrinks away.
 * The art it first appears with shows as it is.
 */
function PunchingBadge({ artKey, children }: { artKey: string; children: React.ReactNode }) {
  return (
    <BadgeSlot>
      <AnimatePresence initial={false} mode='wait'>
        <BadgeArt
          key={artKey}
          variants={badgeVariants}
          transition={badgeTransition}
          initial='initial'
          animate='animate'
          exit='exit'>
          {children}
        </BadgeArt>
      </AnimatePresence>
    </BadgeSlot>
  )
}

function DivisionBadge({ division }: { division: MatchmakingDivision }) {
  return (
    <PunchingBadge artKey={division}>
      <StyledDivisionIcon division={division} size={88} />
    </PunchingBadge>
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
        <span>{format.format(Math.round(step.low))}</span>
        <ScaleCurrent>{current}</ScaleCurrent>
        <span>{format.format(Math.round(step.high))}</span>
      </Scale>
    </>
  )
}

function RankDigitColumn({
  places,
  index,
  duration,
  progress,
  collapsed,
}: {
  places: ReadonlyArray<RankDigitSpin>
  index: number
  duration: number
  progress: MotionValue<number>
  collapsed: boolean
}) {
  const spin = places[index]
  const y = useTransform(progress, p => {
    const position = getRankDigitPosition(spin, p * duration)
    return `${(-(((position % 10) + 10) % 10) / 11) * 100}%`
  })
  const opacity = useTransform(progress, p =>
    index < getRankLeadingZeros(places, p * duration) ? 0.35 : 1,
  )

  return (
    <RankDigitPlace $collapsed={collapsed}>
      <RankDigitStrip style={{ y, opacity }}>
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((digit, i) => (
          <span key={i}>{digit}</span>
        ))}
      </RankDigitStrip>
    </RankDigitPlace>
  )
}

/**
 * A ladder rank that spins from `from` to `to` as `progress` goes from 0 to 1, a column per digit
 * place like the home page's game counter. It keeps the width of the longer of the two ranks while
 * it spins, and closes any leading 0 once it has `landed`.
 */
function RankNumber({
  from,
  to,
  progress,
  landed,
}: {
  from: number
  to: number
  progress: MotionValue<number>
  landed: boolean
}) {
  const { places, duration } = getRankSpin(from, to)
  const collapsed = landed ? getRankLeadingZeros(places, duration) : 0

  return (
    <RankDigits aria-label={String(to)}>
      {places.map((_, i) => (
        <RankDigitColumn
          key={i}
          places={places}
          index={i}
          duration={duration}
          progress={progress}
          collapsed={i < collapsed}
        />
      ))}
    </RankDigits>
  )
}

/**
 * A Champion's standing: their ladder rank (when known) and points total. `points` drives the
 * total and `rankProgress` the rank's spin; once the rank has `landed`, `showMove` adds how many
 * places it moved, fading in when `animateMove` is set.
 */
function ChampionStanding({
  step,
  points,
  rankProgress,
  rankLanded,
  showMove,
  animateMove,
}: {
  step: ChampionStep
  points: MotionValue<number>
  rankProgress: MotionValue<number>
  rankLanded: boolean
  showMove: boolean
  animateMove: boolean
}) {
  const { t } = useTranslation()
  const format = useFormat(numberFormat())
  const total = useTransform(points, p => format.format(Math.round(p)))
  const rank = step.rank
  const moved = rank ? rank.from - rank.to : 0

  return (
    <>
      {rank ? (
        <RankLine>
          <RankHash>#</RankHash>
          <RankNumber from={rank.from} to={rank.to} progress={rankProgress} landed={rankLanded} />
          {showMove && rankLanded && moved !== 0 ? (
            <RankMove
              $up={moved > 0}
              initial={animateMove ? { opacity: 0 } : false}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}>
              <MaterialIcon icon={moved > 0 ? 'arrow_upward' : 'arrow_downward'} size={18} />
              {format.format(Math.abs(moved))}
            </RankMove>
          ) : null}
        </RankLine>
      ) : null}
      <PointsTotal>
        <m.strong>{total}</m.strong>{' '}
        {t('matchmaking.postGame.pointsLabel', {
          defaultValue_one: 'point',
          defaultValue_other: 'points',
          count: Math.round(step.to),
        })}
      </PointsTotal>
    </>
  )
}

/** What the middle of the strip shows under the label for `step`, at `points`. */
function StepBody({
  step,
  points,
  rankProgress,
  rankLanded,
  showMove,
  animateMove,
}: {
  step: StandingStep
  points: MotionValue<number>
  rankProgress: MotionValue<number>
  rankLanded: boolean
  showMove: boolean
  animateMove: boolean
}) {
  if (step.kind === 'champion') {
    return (
      <ChampionStanding
        step={step}
        points={points}
        rankProgress={rankProgress}
        rankLanded={rankLanded}
        showMove={showMove}
        animateMove={animateMove}
      />
    )
  }
  return step.high > step.low ? <DivisionBar step={step} points={points} /> : null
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
  const staticPoints = useMotionValue(before.step?.to ?? 0)
  const staticRankProgress = useMotionValue(1)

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
        {before.step ? (
          <StepBody
            step={before.step}
            points={staticPoints}
            rankProgress={staticRankProgress}
            rankLanded={true}
            showMove={false}
            animateMove={false}
          />
        ) : null}
      </>
    )
  }

  return (
    <StripRoot $hasLeagues={false}>
      <DivisionBadge division={before.division} />
      <Middle $tight={before.division === MatchmakingDivision.Champion}>{middle}</Middle>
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
        {format.format(roundDelta(pointsChange))}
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
                  <span>{format.format(roundDelta(pointsChange))}</span>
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
 * The standing once the server's result is in. Its reveal plays once, after the window is in view,
 * unless `revealPlayed` was already set when it appeared or the user prefers reduced motion, in
 * which case the final values show straight away. One thing moves at a time: the points and MMR
 * count up while the first division's bar fills (or a Champion's points total counts), then a
 * Champion's rank spins to its new value, then each further division swaps in and fills its bar.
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
  const [rankLanded, setRankLanded] = useState(!shouldAnimate)
  const pointsDelta = useMotionValue(shouldAnimate ? 0 : change.pointsChange)
  const mmrDelta = useMotionValue(shouldAnimate ? 0 : change.ratingChange)
  // The points of the current step: where its bar is, or a Champion's points total
  const stepPoints = useMotionValue(
    shouldAnimate ? (steps[0]?.from ?? 0) : (steps[lastStep]?.to ?? 0),
  )
  // How far a Champion's rank has spun from its old value to its new one, from 0 to 1
  const rankProgress = useMotionValue(shouldAnimate ? 0 : 1)
  const pointsText = useTransform(pointsDelta, v => zeroSignedFormat.format(roundDelta(v)))
  const mmrText = useTransform(mmrDelta, v => signedFormat.format(roundDelta(v)))

  const markPlayed = useEffectEvent(onRevealPlayed)
  // The standing gets rebuilt (with new object identities) whenever the screen's state or the
  // game's record updates, so the reveal is keyed on the change's values and reads the rest of the
  // standing as it goes. The user's ladder rank comes with their standing, which can land shortly
  // after the change itself, so the reveal reads the rank only once it gets to it.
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

    /** Animates `stepPoints` to `to`, with the counting sound playing while it moves. */
    const countTo = async (to: number, options: { duration: number; ease: 'easeInOut' }) => {
      sound = audioManager.playFadeableSound(AvailableSound.ScoreCount, { loop: true })
      const controls = animate(stepPoints, to, options)
      controlsList.push(controls)
      await controls
      sound?.fadeOut(0.1)
      sound = undefined
    }

    const fillBar = async (step: DivisionBarStep) => {
      if (step.to === step.from) {
        return
      }
      const fraction = Math.abs(getBarFraction(step, step.to) - getBarFraction(step, step.from))
      await countTo(step.to, { duration: barDuration(fraction), ease: 'easeInOut' })
    }

    const spinRank = async () => {
      const step = getRevealSteps().steps[0]
      const rank = step?.kind === 'champion' ? step.rank : undefined
      if (!rank || rank.from === rank.to) {
        return
      }
      await delay(150)
      if (canceled) {
        return
      }
      sound = audioManager.playFadeableSound(AvailableSound.ScoreCount, { loop: true })
      const controls = animate(rankProgress, 1, {
        duration: getRankSpin(rank.from, rank.to).duration,
        ease: 'linear',
      })
      controlsList.push(controls)
      await controls
      sound?.fadeOut(0.1)
      sound = undefined
    }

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
      stepPoints.jump(steps[0]?.from ?? 0)
      rankProgress.jump(0)
      setStepIndex(0)
      setRankLanded(false)

      audioManager.playSound(AvailableSound.PointReveal)
      const numberControls = [
        animate(pointsDelta, pointsChange, { duration: 0.75, ease: 'easeOut' }),
        animate(mmrDelta, ratingChange, { duration: 0.75, ease: 'easeOut' }),
      ]
      controlsList.push(...numberControls)

      const first = steps[0]
      if (first?.kind === 'champion') {
        const totalControls = animate(stepPoints, first.to, { duration: 0.75, ease: 'easeOut' })
        controlsList.push(totalControls)
        await Promise.all([...numberControls, totalControls])
        if (canceled) {
          return
        }
        await spinRank()
      } else if (first) {
        await Promise.all([fillBar(first), ...numberControls])
      } else {
        await Promise.all(numberControls)
      }
      if (canceled) {
        return
      }
      rankProgress.jump(1)
      setRankLanded(true)

      for (let i = 1; i < steps.length; i++) {
        const step = steps[i]
        // A Champion arrived at partway through shows its final points total straight away
        stepPoints.jump(step.kind === 'champion' ? step.to : step.from)
        setStepIndex(i)
        if (label !== 'demoted') {
          audioManager.playSound(AvailableSound.RankUp)
        }
        await delay(400)
        if (canceled) {
          return
        }
        if (step.kind === 'bar') {
          await fillBar(step)
          if (canceled) {
            return
          }
        }
      }

      // Only a reveal that played to the end counts as finished: one stopped part way (by leaving
      // view, or by the effect rerunning) plays again from the start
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
    stepPoints,
    rankProgress,
  ])

  const step: StandingStep | undefined = steps[stepIndex]
  const finalStep: StandingStep | undefined = steps[lastStep]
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

  let body: React.ReactNode = null
  if (isPlacement) {
    body = <PlacementPips filled={standing.placementMatch!} />
  } else if (step) {
    body = (
      <StepBody
        key={stepIndex}
        step={step}
        points={stepPoints}
        rankProgress={rankProgress}
        rankLanded={rankLanded}
        showMove={steps.length === 1}
        animateMove={shouldAnimate}
      />
    )
  }

  const roundedPoints = roundDelta(change.pointsChange)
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
      <Middle $tight={step?.kind === 'champion'}>
        {label}
        {body}
      </Middle>
      <Numbers>
        {standing.bonusSplit ? (
          <Tooltip
            position='top'
            tabIndex={0}
            text={t('matchmaking.postGame.bonusSplit', {
              defaultValue: 'Base {{base}} · Bonus {{bonus}}',
              base: zeroSignedFormat.format(roundDelta(standing.bonusSplit.base)),
              bonus: zeroSignedFormat.format(roundDelta(standing.bonusSplit.bonus)),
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
