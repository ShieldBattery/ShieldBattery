import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useQuery } from 'urql'
import { SbUser } from '../../common/users/sb-user'
import { useResizeObserver } from '../dom/dimension-hooks'
import { graphql } from '../gql'
import { TransInterpolation } from '../i18n/i18next'
import { numberFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { UploadedMapImage } from '../maps/map-image'
import { Tooltip } from '../material/tooltip'
import { styledWithAttrs } from '../styles/styled-with-attrs'
import { bodyMedium, titleLarge, titleSmall } from '../styles/typography'
import { ProfileRecord } from './profile-record'
import { ProfileSectionHeader } from './profile-section-header'
import { getWinRatePercent } from './profile-sections'

const percentFormat = numberFormat({ style: 'percent', maximumFractionDigits: 0 })
const countFormat = numberFormat({ useGrouping: true })

const DESKTOP_IMAGE_SIZE = 160

const Tiles = styled.div<{ $mobile: boolean }>`
  margin-top: ${props => (props.$mobile ? 16 : 28)}px;

  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  column-gap: ${props => (props.$mobile ? 12 : 32)}px;
`

/**
 * The narrowest tile that still fits the image beside its text. A narrower one (three tiles in a
 * content column squeezed by a pinned sidebar) stacks the image above the text instead.
 */
const SIDE_BY_SIDE_MIN_WIDTH = 280

const DesktopTileContainer = styled.div`
  min-width: 0;
  container-type: inline-size;
`

const DesktopTile = styled.div`
  display: flex;
  align-items: flex-start;
  gap: 24px;

  @container (max-width: ${SIDE_BY_SIDE_MIN_WIDTH - 1}px) {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }
`

const DesktopImage = styled.div`
  flex: none;
  width: ${DESKTOP_IMAGE_SIZE}px;
  height: ${DESKTOP_IMAGE_SIZE}px;
  border-radius: 4px;
  overflow: hidden;

  @container (max-width: ${SIDE_BY_SIDE_MIN_WIDTH - 1}px) {
    width: 100%;
    max-width: ${DESKTOP_IMAGE_SIZE}px;
    height: auto;
    aspect-ratio: 1;
  }
`

const MobileImage = styled.div`
  width: 100%;
  aspect-ratio: 1;
  border-radius: 4px;
  overflow: hidden;
`

const NoImage = styled.div`
  width: 100%;
  height: 100%;

  display: flex;
  align-items: center;
  justify-content: center;

  background-color: var(--theme-container);
  color: var(--theme-on-surface-variant);
`

const NoImageIcon = styledWithAttrs(MaterialIcon, { icon: 'image', size: 48 })`
  opacity: 0.5;
`

const DesktopText = styled.div`
  min-width: 0;
  padding-top: 4px;
  flex: 1 1 0;

  container-type: inline-size;
`

const NameTooltip = styled(Tooltip)`
  display: block;
  min-width: 0;
`

const DesktopName = styled.div`
  ${titleLarge};
  font-size: 22px;
  line-height: 28px;
  color: var(--theme-on-surface);

  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
`

const DesktopGames = styled.div`
  ${bodyMedium};
  margin-top: 8px;
  color: var(--theme-on-surface-variant);
`

const DesktopStats = styled.div`
  ${bodyMedium};
  margin-top: 2px;
  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;

  /* A narrow tile puts the record on its own line rather than clipping it. */
  @container (max-width: 160px) {
    white-space: normal;

    & > [data-separator] {
      display: none;
    }

    & > [data-record] {
      display: block;
    }
  }
`

const WinRate = styled.span`
  font-weight: 600;
  color: var(--theme-on-surface);
`

const Record = styled.span`
  color: var(--color-grey-blue80);
  white-space: nowrap;
`

const MobileTile = styled.div`
  min-width: 0;
`

const MobileName = styled.div`
  ${titleSmall};
  margin-top: 10px;
  color: var(--theme-on-surface);

  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
`

const MobileLines = styled.div`
  ${bodyMedium};
  margin-top: 4px;
  font-size: 13px;
  line-height: 18px;
  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;

  & > div {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
`

const ProfileMostPlayedMapsQuery = graphql(/* GraphQL */ `
  query ProfileMostPlayedMaps($userId: SbUserId!) {
    user(id: $userId) {
      id
      mostPlayedMaps {
        id
        games
        wins
        losses
        map {
          id
          name
          mapFile {
            id
            image256Url
            image512Url
            image1024Url
            image2048Url
            width
            height
          }
        }
      }
    }
  }
`)

/** One of a player's most played maps, as the profile shows it. */
export interface ProfileMostPlayedMap {
  id: string
  games: number
  wins: number
  losses: number
  map: {
    name: string
    mapFile: {
      image256Url: string
      image512Url: string
      image1024Url: string
      image2048Url: string
      width: number
      height: number
    }
  }
}

/**
 * The profile section showing the three maps a player has played most, over all of their games.
 * Renders nothing while loading, if the request fails, and for a player with no finished games.
 */
export function ProfileMostPlayedMaps({ user, mobile }: { user: SbUser; mobile: boolean }) {
  // `suspense: false` so the rest of the profile doesn't wait on this section.
  const [{ data }] = useQuery({
    query: ProfileMostPlayedMapsQuery,
    variables: { userId: user.id },
    requestPolicy: 'cache-and-network',
    context: { suspense: false },
  })

  return <ProfileMostPlayedMapsView maps={data?.user?.mostPlayedMaps ?? []} mobile={mobile} />
}

export function ProfileMostPlayedMapsView({
  maps,
  mobile,
}: {
  maps: ReadonlyArray<ProfileMostPlayedMap>
  mobile: boolean
}) {
  const { t } = useTranslation()
  if (!maps.length) {
    return null
  }

  return (
    <section>
      <ProfileSectionHeader
        title={t('users.profile.mostPlayedMaps', 'Most played maps')}
        mobile={mobile}
      />
      <Tiles $mobile={mobile}>
        {maps.map(m =>
          mobile ? <MobileMapTile key={m.id} entry={m} /> : <DesktopMapTile key={m.id} entry={m} />,
        )}
      </Tiles>
    </section>
  )
}

function MapImage({ entry, size }: { entry: ProfileMostPlayedMap; size: number }) {
  return (
    <UploadedMapImage
      map={entry.map}
      size={size}
      forceAspectRatio={1}
      altText=''
      noImageElem={
        <NoImage>
          <NoImageIcon />
        </NoImage>
      }
    />
  )
}

/** A map name clamped to two lines, with a tooltip holding the full name when it is cut off. */
function MapName({ name, NameComponent }: { name: string; NameComponent: typeof DesktopName }) {
  const [ref, entry] = useResizeObserver<HTMLDivElement>()
  const target = entry?.target as HTMLElement | undefined
  const isClamped = target ? target.scrollHeight > target.clientHeight : false

  return (
    <NameTooltip text={name} disabled={!isClamped} tabIndex={isClamped ? 0 : -1}>
      <NameComponent ref={ref}>{name}</NameComponent>
    </NameTooltip>
  )
}

function useMapStats(entry: ProfileMostPlayedMap) {
  const { t } = useTranslation()
  const percent = useFormat(percentFormat)
  const count = useFormat(countFormat)

  return {
    games: t('users.profile.gameCount', {
      defaultValue_one: '{{formattedCount}} game',
      defaultValue: '{{formattedCount}} games',
      count: entry.games,
      formattedCount: count.format(entry.games),
    }),
    winRate: (
      <Trans t={t} i18nKey='users.profile.mapWinRate'>
        <WinRate>
          {
            {
              percent: percent.format(getWinRatePercent(entry.wins, entry.losses) / 100),
            } as TransInterpolation
          }
        </WinRate>{' '}
        won
      </Trans>
    ),
    record: (
      <ProfileRecord
        wins={entry.wins}
        losses={entry.losses}
        variant='inline'
        formatNumber={value => count.format(value)}
      />
    ),
  }
}

function DesktopMapTile({ entry }: { entry: ProfileMostPlayedMap }) {
  const stats = useMapStats(entry)

  return (
    <DesktopTileContainer>
      <DesktopTile>
        <DesktopImage>
          <MapImage entry={entry} size={DESKTOP_IMAGE_SIZE} />
        </DesktopImage>
        <DesktopText>
          <MapName name={entry.map.name} NameComponent={DesktopName} />
          <DesktopGames>{stats.games}</DesktopGames>
          <DesktopStats>
            <span>{stats.winRate}</span>
            <span data-separator={true}>{' · '}</span>
            <Record data-record={true}>{stats.record}</Record>
          </DesktopStats>
        </DesktopText>
      </DesktopTile>
    </DesktopTileContainer>
  )
}

function MobileMapTile({ entry }: { entry: ProfileMostPlayedMap }) {
  const stats = useMapStats(entry)

  return (
    <MobileTile>
      <MobileImage>
        <MapImage entry={entry} size={256} />
      </MobileImage>
      <MapName name={entry.map.name} NameComponent={MobileName} />
      <MobileLines>
        <div>{stats.games}</div>
        <div>{stats.winRate}</div>
        <div>
          <Record>{stats.record}</Record>
        </div>
      </MobileLines>
    </MobileTile>
  )
}
