import { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { filterColorCodes } from '../../common/maps'
import { AssignedRaceChar } from '../../common/races'
import {
  ScenarioBest,
  ScenarioInfoJson,
  ScenarioProgressJson,
  ScenarioVisibility,
} from '../../common/sandbox/scenario-api'
import { urlForScenario } from '../../common/sandbox/scenario-url'
import { numberFormat, relativeTimeFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { RaceIcon } from '../lobbies/race-icon'
import { RoomChip } from '../lobbies/room/room-parts'
import {
  MapRowControlButton,
  MapRowLink,
  MapRowName,
  MapRowText,
  MapRowThumbnail,
} from '../maps/map-row-parts'
import { TileBadge } from '../maps/map-tile'
import { DivisionIcon } from '../matchmaking/rank-icon'
import { Card } from '../material/card'
import { EllipsizedText } from '../material/ellipsized-text'
import { LinkButton } from '../material/link-button'
import { Tooltip } from '../material/tooltip'
import { useAppSelector } from '../redux-hooks'
import { bodySmall, labelMedium, labelSmall, singleLine, titleSmall } from '../styles/typography'
import { ScenarioLauncher } from './scenario-launch'
import { ScenarioMapImage } from './scenario-map-image'
import { shownProgress } from './scenario-progress'
import { levelDivision, levelTierLabel, matchupText, visibilityLabel } from './scenario-text'

const levelNumberFormat = numberFormat()
const relativeTime = relativeTimeFormat({ numeric: 'auto' })

const MatchupRoot = styled.span`
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
`

const MatchupIcon = styled(RaceIcon)`
  width: 16px;
  height: 16px;
  flex-shrink: 0;
`

const MatchupText = styled(EllipsizedText)`
  min-width: 0;
`

/** The races of a scenario: the player's and those they play against, with their icons. */
export function ScenarioMatchup({
  race,
  opponentRaces,
  className,
}: {
  race: AssignedRaceChar
  opponentRaces: ReadonlyArray<AssignedRaceChar>
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <MatchupRoot className={className}>
      <MatchupIcon race={race} />
      {opponentRaces.map(r => (
        <MatchupIcon key={r} race={r} />
      ))}
      <MatchupText text={matchupText(race, opponentRaces, t)} />
    </MatchupRoot>
  )
}

/**
 * "Gold · 1,520", the way the game names a level. A level without an MMR above 0 (the lowest one)
 * is named alone.
 */
export function levelText(best: ScenarioBest, t: TFunction, format: (n: number) => string): string {
  if (best.mmr <= 0) {
    return levelTierLabel(best.tier, t)
  }
  return t('scenarios.level.withMmr', '{{level}} · {{mmr}}', {
    level: levelTierLabel(best.tier, t),
    mmr: format(best.mmr),
  })
}

const LevelIcon = styled(DivisionIcon)<{ $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;
`

const LevelRoot = styled.span`
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
`

/**
 * A level as an icon of the ladder division its MMR is in, with its name and MMR as
 * {@link levelText} gives them.
 */
export function ScenarioLevel({
  best,
  iconSize = 20,
  className,
}: {
  best: ScenarioBest
  iconSize?: number
  className?: string
}) {
  const { t } = useTranslation()
  const format = useFormat(levelNumberFormat)
  const division = levelDivision(best.mmr)
  return (
    <LevelRoot className={className}>
      <LevelIcon division={division} size={iconSize} $size={iconSize} />
      <MatchupText text={levelText(best, t, n => format.format(n))} />
    </LevelRoot>
  )
}

const Root = styled.div`
  position: relative;
  min-width: 0;
`

const TileLink = styled(LinkButton)`
  display: flex;
  flex-direction: column;
  gap: 8px;

  border-radius: 8px;
  outline-offset: 2px;
`

const ImageBox = styled.div`
  position: relative;
  aspect-ratio: 1;
  width: 100%;
  overflow: hidden;

  border: 1px solid rgb(from var(--color-blue80) r g b / 0.12);
  border-radius: 6px;
  background-color: var(--theme-container-low);

  ${TileLink}:hover & {
    outline: 2px solid var(--theme-outline-variant);
  }
`

const Text = styled.div`
  min-width: 0;
  padding-inline: 2px;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

const Name = styled(EllipsizedText)`
  ${titleSmall};
  min-width: 0;
  color: var(--theme-on-surface);
`

const Meta = styled.div`
  ${bodySmall};
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--color-grey-blue80);
`

const MetaMap = styled(EllipsizedText)`
  min-width: 0;
  flex-shrink: 1;
`

const Signal = styled.div`
  ${labelSmall};
  ${singleLine};
  min-height: 20px;
  display: flex;
  align-items: center;
  color: var(--color-grey-blue70);
`

const SignalLevel = styled(ScenarioLevel)`
  ${labelMedium};
  color: var(--theme-on-surface);
`

const Footer = styled.div`
  min-height: 28px;
  padding-left: 2px;

  display: flex;
  align-items: center;
  gap: 8px;
`

const VisibilityChip = styled(RoomChip)`
  padding-block: 2px;
`

/** The line under a scenario's name on a tile or card: its races, and the map it's on. */
function ScenarioMeta({ scenario }: { scenario: ScenarioInfoJson }) {
  const map = useAppSelector(s => s.maps.byId.get(scenario.mapId))
  return (
    <Meta>
      <ScenarioMatchup race={scenario.race} opponentRaces={scenario.opponentRaces} />
      {map ? (
        <>
          <span>·</span>
          <MetaMap text={filterColorCodes(map.name)} />
        </>
      ) : null}
    </Meta>
  )
}

/**
 * The line that says where the viewer stands at a scenario: their level, or how many times they
 * tried it, or else who made it.
 */
function ScenarioSignal({
  scenario,
  progress,
  showAuthor,
}: {
  scenario: ScenarioInfoJson
  progress: ReadonlyArray<ScenarioProgressJson>
  showAuthor: boolean
}) {
  const { t } = useTranslation()
  const authorName = useAppSelector(s => s.users.byId.get(scenario.authorId)?.name)
  const shown = shownProgress(scenario.version, progress)
  let content: React.ReactNode = null
  if (shown.best) {
    content = <SignalLevel best={shown.best.best} iconSize={20} />
  } else if (shown.row?.passes) {
    content = t('scenarios.tile.passed', 'Passed')
  } else if (shown.row?.attempts) {
    content = t('scenarios.tile.attempts', {
      defaultValue: '{{count}} attempts',
      defaultValue_one: '{{count}} attempt',
      count: shown.row.attempts,
    })
  } else if (showAuthor && authorName) {
    content = t('scenarios.tile.byAuthor', 'by {{author}}', { author: authorName })
  }
  return <Signal>{content}</Signal>
}

/**
 * A scenario as a tile: its map's image, its name, races and map, and where the viewer stands at
 * it, linking to its page. Official scenarios carry the badge maps carry for staff's picks. Tiles of
 * the viewer's own scenarios say who can see them.
 */
export function ScenarioTile({
  scenario,
  progress,
  imageSize,
  showVisibility = false,
}: {
  scenario: ScenarioInfoJson
  progress: ReadonlyArray<ScenarioProgressJson>
  imageSize: number
  /** Whether the tile says who can see the scenario, as the viewer's own scenarios do. */
  showVisibility?: boolean
}) {
  const { t } = useTranslation()
  const map = useAppSelector(s => s.maps.byId.get(scenario.mapId))
  const official = scenario.visibility === ScenarioVisibility.Official

  return (
    <Root>
      <TileLink href={urlForScenario(scenario.id, scenario.name)}>
        <ImageBox>
          <ScenarioMapImage map={map} unitBounds={scenario.unitBounds} size={imageSize} />
          {official ? <TileBadge>{visibilityLabel(scenario.visibility, t)}</TileBadge> : null}
        </ImageBox>
        <Text>
          <Name text={scenario.name} />
          <ScenarioMeta scenario={scenario} />
          <ScenarioSignal scenario={scenario} progress={progress} showAuthor={!showVisibility} />
        </Text>
      </TileLink>
      {showVisibility ? (
        <Footer>
          <VisibilityChip>{visibilityLabel(scenario.visibility, t)}</VisibilityChip>
        </Footer>
      ) : null}
    </Root>
  )
}

const RecentRoot = styled(Card)`
  position: relative;
  min-height: 72px;
  padding: 8px 8px 8px 12px;

  display: flex;
  align-items: center;
  gap: 8px;

  border-radius: 6px;

  &:hover {
    background-color: var(--theme-container);
  }

  &:has(a:focus-visible) {
    outline: 2px solid var(--theme-primary);
  }
`

const RecentLink = styled(MapRowLink)`
  flex: 1 1 auto;
`

const RecentThumbnail = styled(MapRowThumbnail)`
  width: 56px;
  height: 56px;
`

/** Above the cover of the link it is in, so its cut-off text shows its Tooltip on hover. */
const RecentText = styled(MapRowText)`
  position: relative;
  z-index: 1;
`

const RecentMeta = styled.div`
  ${bodySmall};
  ${singleLine};
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--color-grey-blue80);
`

/** Sits above the link that covers the card, so it can be used. */
const RecentPlay = styled.div`
  position: relative;
  z-index: 1;
  flex-shrink: 0;
`

/** Kept whole while there is room for it, the time played giving way first. */
const RecentLevel = styled(ScenarioLevel)`
  ${labelMedium};
  flex-shrink: 0;
  max-width: 100%;
  color: var(--theme-on-surface);
`

const RecentSeparator = styled.span`
  flex-shrink: 0;
`

const RecentPlayed = styled(EllipsizedText)`
  min-width: 0;
`

/**
 * A scenario the viewer played lately, as a compact card linking to its page: its map's image, its
 * name, their level and when they last played it. In the app it also plays it.
 */
export function ScenarioRecentCard({
  scenario,
  progress,
  launcher,
}: {
  scenario: ScenarioInfoJson
  progress: ReadonlyArray<ScenarioProgressJson>
  launcher: ScenarioLauncher
}) {
  const { t } = useTranslation()
  const map = useAppSelector(s => s.maps.byId.get(scenario.mapId))
  const shown = shownProgress(scenario.version, progress)
  const relative = useFormat(relativeTime)
  const played = relative.format(new Date(shown.lastPlayedAt ?? scenario.updatedAt))
  const playLabel = t('scenarios.page.play', 'Play')
  const opening = launcher.opening?.id === scenario.id

  return (
    <RecentRoot as='li'>
      <RecentLink href={urlForScenario(scenario.id, scenario.name)}>
        <RecentThumbnail>
          <ScenarioMapImage map={map} unitBounds={scenario.unitBounds} size={56} />
        </RecentThumbnail>
        <RecentText>
          <MapRowName text={scenario.name} />
          <RecentMeta>
            {shown.best ? <RecentLevel best={shown.best.best} iconSize={18} /> : null}
            {shown.best ? <RecentSeparator>·</RecentSeparator> : null}
            <RecentPlayed
              text={t('scenarios.tile.playedAgo', 'Played {{time}}', { time: played })}
            />
          </RecentMeta>
        </RecentText>
      </RecentLink>
      {IS_ELECTRON ? (
        <RecentPlay>
          <Tooltip text={launcher.blockedReason ?? playLabel} position='bottom' tabIndex={-1}>
            <MapRowControlButton
              icon={<MaterialIcon icon={opening ? 'hourglass_top' : 'play_arrow'} />}
              ariaLabel={playLabel}
              disabled={!!launcher.blockedReason || !!launcher.opening}
              onClick={() => launcher.open(scenario.id, 'play')}
            />
          </Tooltip>
        </RecentPlay>
      ) : null}
    </RecentRoot>
  )
}
