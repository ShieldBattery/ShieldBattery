import { TFunction } from 'i18next'
import * as React from 'react'
import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { useClient } from 'urql'
import { mapPageFromUrl, MapPageTarget, urlForMap } from '../../common/map-url'
import {
  filterColorCodes,
  MapInfoJson,
  MapVisibility,
  SbMapId,
  tilesetToName,
} from '../../common/maps'
import { SbUserId } from '../../common/users/sb-user-id'
import { useOverflowingElement } from '../dom/overflowing-element'
import { MapOwnerKind } from '../gql/graphql'
import { TransInterpolation } from '../i18n/i18next'
import { MaterialIcon } from '../icons/material/material-icon'
import {
  BackdropCard,
  BackdropCardAction,
  BackdropCardHeader,
  BackdropCardLoading,
  BackdropCardMeta,
  BackdropCardMetaText,
  BackdropCardTitle,
  backdropTextShadow,
  CardClickBoundary,
  CardTooltip,
  getBackdropCardHeight,
  TooltipText,
} from '../messaging/backdrop-card'
import { isShieldBatteryUrl } from '../navigation/external-link'
import { push } from '../navigation/routing'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { bodySmall, singleLine, titleLarge } from '../styles/typography'
import { ConnectedUsername } from '../users/connected-username'
import { batchGetMapInfo, batchLookUpMapPageId, openMapPreviewDialog } from './action-creators'
import { MapPageLookup } from './actions'
import { VerifiedMakerIcon } from './map-byline'
import { useMapHostAction } from './map-host-action'

/**
 * Returns the map page a chat message link points at, or undefined if the link isn't a ShieldBattery
 * map page link (an external URL, or a ShieldBattery URL for something else, such as a map
 * collection, a comparison of two maps or a tab of the map browser).
 */
export function mapFromMessageLink(href: string): MapPageTarget | undefined {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return undefined
  }

  return isShieldBatteryUrl(url) ? mapPageFromUrl(url) : undefined
}

/** The map file a map page link shows, and what's known about the map it's in. */
export interface LinkedMapFile {
  fileId: SbMapId
  /** Whether the link's `file` param picked the file, so opening the link has to keep it. */
  isFromParam: boolean
  /** The map the file is in, or undefined if the link never had to be looked up. */
  lookup: ReadonlyDeep<MapPageLookup> | undefined
}

/**
 * Returns the file a map page link shows, picked the way the page picks it: the file the link's id
 * names, or else the one its `file` param names, or else the map's current file. Returns null if
 * the link's id names no map, and undefined while that takes a lookup that hasn't been answered.
 *
 * `idLookup` and `fileLookup` are what the link's id and `file` param name, each undefined until
 * it's known. A link whose id is a file that's already loaded (`isIdLoadedFile`) needs neither.
 */
export function resolveLinkedMapFile(
  target: MapPageTarget,
  {
    idLookup,
    fileLookup,
    isIdLoadedFile,
  }: {
    idLookup: ReadonlyDeep<MapPageLookup> | null | undefined
    fileLookup: ReadonlyDeep<MapPageLookup> | null | undefined
    isIdLoadedFile: boolean
  },
): LinkedMapFile | null | undefined {
  if (idLookup === null) {
    return null
  }
  if (idLookup === undefined) {
    return isIdLoadedFile
      ? { fileId: target.id as SbMapId, isFromParam: false, lookup: undefined }
      : undefined
  }
  if (idLookup.fileId) {
    return { fileId: idLookup.fileId, isFromParam: false, lookup: idLookup }
  }
  if (target.fileId) {
    if (fileLookup === undefined) {
      return undefined
    }
    if (fileLookup?.fileId) {
      return { fileId: fileLookup.fileId, isFromParam: true, lookup: fileLookup }
    }
  }
  return { fileId: idLookup.currentFileId, isFromParam: false, lookup: idLookup }
}

/** Text heights of the body's lines, from the typography tokens they use. */
const NAME_HEIGHT = 32
const DETAIL_HEIGHT = 20

/** The name, the maker, and the facts. */
const BODY_HEIGHT = NAME_HEIGHT + DETAIL_HEIGHT * 2

const MAP_LINK_CARD_HEIGHT = getBackdropCardHeight(BODY_HEIGHT)

const Body = styled.div`
  ${backdropTextShadow};
  height: ${BODY_HEIGHT}px;
  min-width: 0;

  display: flex;
  flex-direction: column;
  justify-content: center;
`

const NameText = styled(TooltipText)`
  ${titleLarge};
  min-width: 0;
  color: var(--theme-on-surface);
`

const FactsText = styled(TooltipText)`
  ${bodySmall};
  min-width: 0;
  line-height: ${DETAIL_HEIGHT}px;
  color: var(--theme-on-surface-variant);
`

const MakerLine = styled.div`
  ${bodySmall};
  min-width: 0;
  height: ${DETAIL_HEIGHT}px;

  display: flex;
  align-items: center;
  gap: 0.3em;

  color: var(--theme-on-surface-variant);
  white-space: nowrap;

  /* The username renders inside its tooltip's wrapper, which is what actually sits in the line. */
  & > * {
    min-width: 0;
  }
`

const MakerUsername = styled(ConnectedUsername)`
  ${bodySmall};
  ${singleLine};
  min-width: 0;
  font-weight: 600;
  color: var(--theme-on-surface);
`

const CreditText = styled.span`
  ${singleLine};
  font-weight: 600;
  color: var(--theme-on-surface);
`

/** A user as an interactive name, which handles its own clicks. */
function LineUsername({ userId }: { userId: SbUserId }) {
  return (
    <CardClickBoundary>
      <MakerUsername userId={userId} showTooltipForOverflow='top' />
    </CardClickBoundary>
  )
}

/** The name of a maker with no account. `children` is that same name, as the translation places it. */
function CreditedMaker({ name, children }: { name: string; children?: React.ReactNode }) {
  const [ref, isOverflowing] = useOverflowingElement<HTMLSpanElement>()
  return (
    <CardTooltip text={name} position='top' disabled={!isOverflowing}>
      <CreditText ref={ref}>{children}</CreditText>
    </CardTooltip>
  )
}

/** Who made the map, or for a map with no known maker, who published the shown file. */
function MapMakerLine({
  ownerId,
  ownerKind,
  credit,
  publisherId,
}: {
  ownerId: SbUserId | undefined
  ownerKind: MapOwnerKind | undefined
  credit: string | undefined
  publisherId: SbUserId | undefined
}) {
  const { t } = useTranslation()

  if (ownerId !== undefined) {
    return (
      <MakerLine>
        <Trans t={t} i18nKey='maps.page.byMaker'>
          by <LineUsername userId={ownerId} />
        </Trans>
        {ownerKind === MapOwnerKind.Staff ? (
          <VerifiedMakerIcon
            tooltip={t('maps.page.verifiedTooltip', 'Staff confirmed this user made this map')}
            tabIndex={-1}
          />
        ) : null}
      </MakerLine>
    )
  } else if (credit) {
    return (
      <MakerLine>
        <Trans t={t} i18nKey='maps.page.byCredit'>
          by <CreditedMaker name={credit}>{{ credit } as TransInterpolation}</CreditedMaker>
        </Trans>
      </MakerLine>
    )
  } else if (publisherId !== undefined) {
    return (
      <MakerLine>
        <Trans t={t} i18nKey='maps.page.publishedByUser'>
          Published by <LineUsername userId={publisherId} />
        </Trans>
      </MakerLine>
    )
  } else {
    return null
  }
}

const PreviewTooltip = styled(CardTooltip)`
  align-self: center;
  flex-shrink: 0;
`

/** Opens the map's image in the preview dialog, without also opening the map's page. */
function PreviewAction({ onPreview }: { onPreview: () => void }) {
  const { t } = useTranslation()
  const label = t('maps.thumbnail.showMapPreview', 'Show map preview')
  return (
    <PreviewTooltip text={label} position='top'>
      <BackdropCardAction
        ariaLabel={label}
        onClick={onPreview}
        testName='map-link-card-preview-button'>
        <MaterialIcon icon='zoom_in' size={18} />
      </BackdropCardAction>
    </PreviewTooltip>
  )
}

/** Returns the card's line of facts: how the map is played, its player count, size and tileset. */
export function mapLinkFacts(map: ReadonlyDeep<MapInfoJson>, t: TFunction): string {
  const isUms = map.kind === 'ums'
  return [
    isUms ? t('maps.catalog.lensUms', 'UMS') : t('maps.catalog.lensMelee', 'Melee'),
    ...(isUms && map.mapData.isEud ? [t('maps.page.eud', 'EUD')] : []),
    t('maps.catalog.players', {
      defaultValue: '{{count}} players',
      defaultValue_one: '{{count}} player',
      count: isUms ? map.mapData.umsSlots : map.mapData.slots,
    }),
    `${map.mapData.width}×${map.mapData.height}`,
    tilesetToName(map.mapData.tileset, t),
  ].join(' · ')
}

/**
 * The presentational part of {@link MapLinkCard}: renders a map over its image without fetching
 * anything itself, so it can be driven directly (e.g. from a devonly test page). Renders a loading
 * placeholder of the loaded card's height while `map` is undefined, so the message it's attached to
 * never grows once the map arrives.
 */
export function MapLinkCardContent({
  map,
  ownerId,
  ownerKind,
  credit,
  isLobbyHost,
  onClick,
  onPreview,
  onPlay,
}: {
  map: ReadonlyDeep<MapInfoJson> | undefined
  /** The map's maker, if they have an account. */
  ownerId?: SbUserId
  ownerKind?: MapOwnerKind
  /** The maker's name staff credited the map to, for a maker with no account. */
  credit?: string
  /** Whether playing the map switches the lobby the viewer is hosting to it. */
  isLobbyHost: boolean
  /** Opens the map's page. */
  onClick: () => void
  /** Shows the map's image up close. */
  onPreview: () => void
  /** Hosts a lobby with the map, or switches the viewer's lobby to it. */
  onPlay: () => void
}) {
  const { t } = useTranslation()

  if (!map) {
    return <BackdropCardLoading $height={MAP_LINK_CARD_HEIGHT} aria-hidden={true} />
  }

  return (
    <BackdropCard
      imageUrl={map.image512Url ?? map.image256Url}
      height={MAP_LINK_CARD_HEIGHT}
      onClick={onClick}
      actionLabel={t('maps.catalog.viewMap', 'View map')}
      testName='map-link-card-view-button'>
      <BackdropCardHeader>
        <BackdropCardTitle text={t('maps.linkCard.title', 'Map')} />
        <BackdropCardMeta>
          {map.visibility === MapVisibility.Unlisted ? (
            <BackdropCardMetaText text={t('maps.page.unlisted', 'Unlisted')} />
          ) : null}
        </BackdropCardMeta>
        {map.image256Url ? <PreviewAction onPreview={onPreview} /> : null}
        <BackdropCardAction onClick={onPlay} testName='map-link-card-play-button'>
          <MaterialIcon icon={isLobbyHost ? 'swap_horiz' : 'add'} size={18} />
          {isLobbyHost
            ? t('maps.page.useInMyLobby', 'Use in lobby')
            : t('maps.page.hostLobby', 'Create lobby')}
        </BackdropCardAction>
      </BackdropCardHeader>
      <Body>
        <NameText text={filterColorCodes(map.name)} />
        <MapMakerLine
          ownerId={ownerId}
          ownerKind={ownerKind}
          credit={credit}
          publisherId={map.publishedBy}
        />
        <FactsText text={mapLinkFacts(map, t)} />
      </Body>
    </BackdropCard>
  )
}

/**
 * A card for a map page link posted in chat, the whole of which opens the page the link names. It
 * shows the same file of the map the page would.
 *
 * Message text is sender-controlled, so what a link costs is bounded by batching: every link on
 * screen shares one lookup of what the links name, then one request for the maps' info. What's
 * already stored is shown at once, and requested again on mount if it's no longer recent: which file
 * is a map's current one can change, and the card hosts the file it shows. An id that names no map
 * is remembered for the session.
 *
 * A link that names no map, or a map that can't be loaded, renders nothing: the inline link in the
 * message text still works, and shrinking away is safe (only growth breaks the message list's
 * autoscroll). A failure holds for as long as the card stays mounted, even if the map later lands in
 * the store through another surface, since growing back into a full card would break that
 * autoscroll. A remount retries.
 */
export function MapLinkCard({ target }: { target: MapPageTarget }) {
  const dispatch = useAppDispatch()
  const client = useClient()
  const { isLobbyHost, play } = useMapHostAction()

  const { id, fileId: paramFileId } = target
  const idLookup = useAppSelector(s => s.maps.pageLookups.get(id))
  const fileLookup = useAppSelector(s =>
    paramFileId ? s.maps.pageLookups.get(paramFileId) : undefined,
  )
  const isIdLoadedFile = useAppSelector(s => s.maps.byId.has(id as SbMapId))
  const linked = resolveLinkedMapFile(target, { idLookup, fileLookup, isIdLoadedFile })
  // A loaded file's own id is shown without a lookup
  const usesLookup = linked === undefined || linked?.lookup !== undefined

  const shownFileId = linked?.fileId
  const map = useAppSelector(s => (shownFileId ? s.maps.byId.get(shownFileId) : undefined))

  const linkKey = `${id}|${paramFileId ?? ''}`
  const [unavailableLink, setUnavailableLink] = useState<string>()

  useEffect(() => {
    if (!usesLookup) {
      return undefined
    }

    let canceled = false
    const onError = () => {
      if (!canceled) {
        setUnavailableLink(linkKey)
      }
    }
    dispatch(batchLookUpMapPageId(client, id, onError))
    if (paramFileId) {
      dispatch(batchLookUpMapPageId(client, paramFileId, onError))
    }
    return () => {
      canceled = true
    }
  }, [dispatch, client, id, paramFileId, linkKey, usesLookup])

  useEffect(() => {
    if (!shownFileId) {
      return undefined
    }

    let canceled = false
    dispatch(
      batchGetMapInfo(shownFileId, () => {
        if (!canceled) {
          setUnavailableLink(linkKey)
        }
      }),
    )
    return () => {
      canceled = true
    }
  }, [dispatch, shownFileId, linkKey])

  if (linked === null || unavailableLink === linkKey) {
    return null
  }

  return (
    <MapLinkCardContent
      map={map}
      ownerId={linked?.lookup?.ownerId}
      ownerKind={linked?.lookup?.ownerKind}
      credit={linked?.lookup?.credit}
      isLobbyHost={isLobbyHost}
      onClick={() =>
        push(
          urlForMap(id, map?.name, target.subPage, linked?.isFromParam ? linked.fileId : undefined),
        )
      }
      onPreview={() => {
        if (map) {
          dispatch(openMapPreviewDialog(map.id))
        }
      }}
      onPlay={() => {
        if (map) {
          play(map.id)
        }
      }}
    />
  )
}
