import * as React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { CombinedError, useMutation, useQuery } from 'urql'
import { Link, useRoute } from 'wouter'
import { useLocationProperty } from 'wouter/use-browser-location'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { GameType, gameTypeToLabel } from '../../common/games/game-type'
import {
  MAP_PAGE_FILE_PARAM,
  MAP_REPORT_PARAM,
  MapCatalogTab,
  mapFileIdFromSegment,
  mapIdFromRouteSegment,
  MapPageId,
  MapPageSubPage,
  mapPageSubPageFromSegments,
  urlForMapCatalog,
  urlForMapCompare,
} from '../../common/map-url'
import {
  filterColorCodes,
  makeMapFamilyId,
  makeSbMapId,
  SbMapId,
  Tileset,
  tilesetToName,
} from '../../common/maps'
import { matchmakingTypeToLabel } from '../../common/matchmaking'
import { SbUserId } from '../../common/users/sb-user-id'
import { useHasAnyPermission } from '../admin/admin-permissions'
import { useSelfUser } from '../auth/auth-utils'
import { FragmentType, graphql, useFragment } from '../gql'
import { MapDelistedKind, MapKind, MapOwnerKind } from '../gql/graphql'
import { dateTimeFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { LoadErrorRow } from '../lists/load-error-row'
import { RoomChip, SectionLabel } from '../lobbies/room/room-parts'
import { FilledButton, IconButton, OutlinedButton } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { Card } from '../material/card'
import { MenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { elevationPlus1 } from '../material/shadows'
import { Tooltip } from '../material/tooltip'
import { useScrollMemory } from '../navigation/router-hooks'
import { push, replace } from '../navigation/routing'
import { makeServerUrl } from '../network/server-url'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
import { SandboxPage } from '../sandbox/sandbox-page'
import { MapScenariosPage } from '../scenarios/map-scenarios-page'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { CenteredContentContainer } from '../styles/centered-container'
import {
  bodyLarge,
  bodyMedium,
  displayMedium,
  displaySmall,
  labelLarge,
  titleSmall,
} from '../styles/typography'
import { ConnectedUsername } from '../users/connected-username'
import {
  openMapDelistDialog,
  openMapDownloadDialog,
  openMapFamilyActionDialog,
  openMapFamilyReportDialog,
  openMapFeatureDialog,
  openMapFileLinkDialog,
  openMapFileUnlinkDialog,
  openMapOwnerClaimDialog,
  openMapOwnerEditDialog,
  openMapOwnerRelinquishDialog,
  openMapPreviewDialog,
  openMapPublishDialog,
  openMapTagsDialog,
  regenMapImage,
  removeFromMyMaps,
  updateMap,
} from './action-creators'
import { AddToCollectionButton } from './map-add-to-collection'
import { MapByline } from './map-byline'
import { catalogSearchForTag } from './map-catalog-params'
import { DescriptionForm, NameForm } from './map-edit-forms'
import { correctedMapPageUrl, SelectedFileState, urlForMapFile } from './map-family-files'
import { useToggleMapFavorite } from './map-favorites'
import { featuredChipText } from './map-feature-weeks'
import { useMapHostAction, useMapSandboxAction, useOpenNewScenario } from './map-host-action'
import { MapFileImage } from './map-image'
import { claimMenuState } from './map-owner'
import {
  claimBlockedText,
  claimErrorText,
  errorCode,
  ownerErrorText,
  useClaimMapOwner,
  useRelinquishMapOwner,
} from './map-owner-actions'
import { MapLiveGames, MapOpenLobbies, MapRecentGames } from './map-page-activity'
import { MapCollectionsCard } from './map-page-collections'
import { MapFilesCard } from './map-page-files'
import { MapGamesPage } from './map-page-games'
import { MapSettingsCard } from './map-page-settings'
import { MapMatchupsCard, MapStatsCard } from './map-page-stats'
import { forceTeamsText, umsForceLayout } from './map-page-summaries'
import { fileChangeErrorText } from './map-publish'
import { MapReportBar } from './map-report-bar'
import { TagChip, TagLink } from './map-tag-chip'
import { mapTagLabel } from './map-tags'
import { useUnpublishMap } from './map-unpublish'

const MapPageFamilyQuery = graphql(/* GraphQL */ `
  query MapPageFamily($id: UUID!, $canManageMaps: Boolean!) {
    mapFamily(id: $id) {
      id
      file {
        id
      }
      family {
        id
        name
        current {
          id
          kind
        }
        files {
          id
        }
        owner {
          id
          name
        }
        ownerKind
        credit
        ...MapPage_TagsFragment
        ...MapPage_FeaturedFragment
        ...MapPageStats_FamilyFragment
        ...MapPageFiles_FamilyFragment
        ...MapPageSettings_FamilyFragment
      }
    }
  }
`)

const MapPageFileQuery = graphql(/* GraphQL */ `
  query MapPageFile($id: SbMapId!, $canManageMaps: Boolean!) {
    map(id: $id) {
      id
      name
      kind
      family {
        id
        name
      }
      stats {
        id
      }
      file {
        id
        image256Url
        ...MapFileImage_FileFragment
      }
      ...MapPage_HeaderFragment
      ...MapPage_ActionsFragment
      ...MapPage_FactsFragment
      ...MapPage_HowToPlayFragment
      ...MapPageMatchups_MapFragment
      ...MapPageFiles_FileFragment
    }
  }
`)

/**
 * Requests results without suspending: the page renders its own loading state instead. Module-level so
 * the query sees the same context every render (a new object would make it start over).
 */
const NO_SUSPENSE_CONTEXT = { suspense: false }

const NotFoundText = styled.div`
  ${bodyLarge};
  padding: 32px 16px;
  color: var(--theme-on-surface-variant);
  text-align: center;
`

function MapNotFound() {
  const { t } = useTranslation()
  return (
    <CenteredContentContainer>
      <NotFoundText>{t('maps.page.notFound', "This map couldn't be found.")}</NotFoundText>
    </CenteredContentContainer>
  )
}

/**
 * The sub-page the path segments after a map page's slug name. A new scenario can only be set up
 * in the app, so elsewhere its setup leads to the map's scenarios, where the way to make one offers
 * the download.
 */
function routeSubPage(
  segment: string | undefined,
  next: string | undefined,
): MapPageSubPage | undefined {
  const subPage = mapPageSubPageFromSegments(segment, next)
  return subPage === MapPageSubPage.NewScenario && !IS_ELECTRON ? MapPageSubPage.Scenarios : subPage
}

/**
 * The route for a map's page: `/maps/:id/:slug?/:subPage?/:subPagePart?`, with an optional `file`
 * param.
 */
export function MapPageRoute() {
  const [match, params] = useRoute('/maps/:id/:slug?/:subPage?/:subPagePart?')
  const subPage = routeSubPage(params?.subPage, params?.subPagePart)

  if (!match) {
    return null
  }

  const pageId = mapIdFromRouteSegment(params.id)
  if (!pageId) {
    return <MapNotFound />
  }

  return <MapPage key={pageId} pageId={pageId} subPage={subPage} />
}

export interface MapPageProps {
  /** The id in the page's path: a map's id, or a file's (which selects that file). */
  pageId: MapPageId
  subPage?: MapPageSubPage
  /**
   * Whether the page replaces the URL with the map's canonical one. Only pages showing a map page
   * outside its own route (dev pages) turn this off.
   */
  correctUrl?: boolean
}

/**
 * A map's page: everything about one map, and the ways to play it. The map's details come from
 * one of its files, the one the URL selects or else its default, while how much it's played and
 * its favorites are the map's as a whole.
 */
export function MapPage({ pageId, subPage, correctUrl = true }: MapPageProps) {
  const { t } = useTranslation()
  const canManageMaps = useHasAnyPermission('manageMaps')
  const pathname = useLocationProperty(() => location.pathname)
  const search = useLocationProperty(() => location.search)
  const searchParams = new URLSearchParams(search)
  const fileParam = searchParams.get(MAP_PAGE_FILE_PARAM)
  const paramFileId = fileParam ? mapFileIdFromSegment(fileParam) : undefined
  const reportId = canManageMaps ? searchParams.get(MAP_REPORT_PARAM) : undefined

  const [{ data: familyData, error: familyError }, reexecuteFamily] = useQuery({
    query: MapPageFamilyQuery,
    variables: { id: pageId, canManageMaps },
    // Others change a map while it isn't open (staff, its maker, publishers), so a cached page is
    // shown at once and then replaced by the current one
    requestPolicy: 'cache-and-network',
    context: NO_SUSPENSE_CONTEXT,
  })
  const lookup = familyData?.mapFamily ?? undefined
  const family = lookup?.family
  const pathFileId = lookup?.file?.id
  const selectedId = pathFileId ?? paramFileId ?? family?.current.id

  const [fileResult, reexecuteFile] = useQuery({
    query: MapPageFileQuery,
    variables: { id: selectedId ?? makeSbMapId(''), canManageMaps },
    pause: !selectedId,
    context: NO_SUSPENSE_CONTEXT,
  })
  // A result for another file (the one selected before) doesn't count
  const fileLoaded =
    !!selectedId && !!fileResult.data && fileResult.operation?.variables.id === selectedId
  const file = fileLoaded ? (fileResult.data?.map ?? undefined) : undefined

  let paramFile: SelectedFileState | undefined
  if (!pathFileId && paramFileId) {
    if (file) {
      paramFile = { kind: 'found', id: file.id, family: file.family }
    } else if (fileLoaded) {
      paramFile = { kind: 'missing' }
    } else {
      paramFile = { kind: 'loading' }
    }
  }

  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  // The games list remembers and restores this container's scroll position itself.
  useScrollMemory(subPage === MapPageSubPage.Games ? null : scroller)

  // The server's page metadata builds the same canonical URL, or a page could keep redirecting
  const correctedUrl =
    family && correctUrl
      ? correctedMapPageUrl({
          pathname,
          search,
          subPage,
          family: { id: family.id, name: family.name },
          pathFileId,
          paramFile,
        })
      : undefined
  useEffect(() => {
    if (correctedUrl) {
      replace(correctedUrl, history.state)
    }
  }, [correctedUrl])

  const refresh = () => {
    reexecuteFamily({ requestPolicy: 'network-only' })
    reexecuteFile({ requestPolicy: 'network-only' })
  }

  let content: React.ReactNode
  if (!familyData) {
    content = familyError ? (
      <NotFoundText>
        <LoadErrorRow
          message={t('maps.page.loadError', "Couldn't load this map")}
          onRetry={refresh}
        />
      </NotFoundText>
    ) : (
      <LoadingDotsArea />
    )
  } else if (!family) {
    content = <NotFoundText>{t('maps.page.notFound', "This map couldn't be found.")}</NotFoundText>
  } else if (!file || file.family.id !== family.id || correctedUrl) {
    // Either still loading, or the URL is about to change to the file's own map
    content =
      fileResult.error && !fileResult.fetching ? (
        <NotFoundText>
          <LoadErrorRow
            message={t('maps.page.loadError', "Couldn't load this map")}
            onRetry={refresh}
          />
        </NotFoundText>
      ) : (
        <LoadingDotsArea />
      )
  } else if (subPage === MapPageSubPage.NewScenario) {
    content = (
      <SandboxPage
        mapId={file.id}
        backUrl={urlForMapFile(family, file.id)}
        scrollParent={scroller}
      />
    )
  } else if (subPage === MapPageSubPage.Scenarios) {
    content = (
      <MapScenariosPage
        familyId={family.id}
        mapName={filterColorCodes(family.name)}
        backUrl={urlForMapFile(family, file.id)}
        newScenarioUrl={urlForMapFile(family, file.id, MapPageSubPage.NewScenario)}
      />
    )
  } else if (subPage === MapPageSubPage.Games) {
    content = (
      <MapGamesPage
        mapId={makeMapFamilyId(family.id)}
        mapName={filterColorCodes(family.name)}
        backUrl={urlForMapFile(family, file.id)}
        scrollParent={scroller}
      />
    )
  } else {
    const fileIds = family.files.map(f => f.id)
    const familyFileIds = fileIds.includes(file.id) ? fileIds : [...fileIds, file.id]
    content = (
      <PageContent>
        {reportId ? (
          <ReportBarRow>
            <MapReportBar reportId={reportId} />
          </ReportBarRow>
        ) : null}
        <Columns>
          <LeftColumn>
            <MapHero mapId={file.id} name={filterColorCodes(file.name)} file={file.file} />
            <MapFacts map={file} />
            <MapFilesCard family={family} selected={file} />
            <MapSettingsCard family={family} />
            <MapCollectionsCard familyId={family.id} />
          </LeftColumn>
          <RightColumn>
            <MapHeaderAndActions
              // An open edit holds text typed for one file, so it can't carry over to another
              key={file.id}
              header={file}
              actions={file}
              tags={family}
              featured={family}
              family={{
                id: family.id,
                name: family.name,
                current: family.current,
                fileCount: familyFileIds.length,
                owner: family.owner ?? undefined,
                ownerKind: family.ownerKind ?? undefined,
                credit: family.credit ?? undefined,
              }}
              onChanged={refresh}
            />
            <MapStatsCard family={family} kind={file.kind} />
            <MapMatchupsCard map={file} />
            <MapHowToPlay map={file} />
            {file.kind === MapKind.Melee ? <MapLiveGames mapIds={familyFileIds} /> : null}
            <MapOpenLobbies mapIds={familyFileIds} />
            <MapRecentGames
              mapId={makeMapFamilyId(family.id)}
              showMapNames={familyFileIds.length > 1}
              allGamesUrl={urlForMapFile(family, file.id, MapPageSubPage.Games)}
            />
          </RightColumn>
        </Columns>
      </PageContent>
    )
  }

  return <CenteredContentContainer ref={setScroller}>{content}</CenteredContentContainer>
}

/** The page's width below which its two columns stack into one. */
const SINGLE_COLUMN_BELOW_PX = 760

const PageContent = styled.div`
  padding-block: 32px 48px;
  container: map-page / inline-size;

  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 16px;
`

const ReportBarRow = styled.div`
  width: 100%;
`

const Columns = styled.div`
  width: 100%;

  display: grid;
  grid-template-columns: clamp(220px, 40%, 420px) minmax(0, 1fr);
  align-items: start;
  gap: 32px;

  @container map-page (width < ${SINGLE_COLUMN_BELOW_PX}px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
  }
`

const LeftColumn = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 16px;

  @container map-page (width < ${SINGLE_COLUMN_BELOW_PX}px) {
    width: 100%;
    max-width: 420px;
  }
`

const RightColumn = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 20px;
`

const HeroFrame = styled.div`
  ${elevationPlus1};
  width: 100%;
  display: block;

  border-radius: 8px;
  overflow: hidden;
  background-color: var(--theme-container);
`

const HeroButton = styled.button`
  ${buttonReset};
  ${elevationPlus1};
  width: 100%;
  padding: 0;
  display: block;

  border-radius: 8px;
  overflow: hidden;
  background-color: var(--theme-container);
  cursor: zoom-in;

  &:focus-visible {
    outline: 2px solid var(--theme-primary);
    outline-offset: 2px;
  }
`

function MapHero({
  mapId,
  name,
  file,
}: {
  mapId: SbMapId
  name: string
  file: React.ComponentProps<typeof MapFileImage>['file'] & { image256Url: string }
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const image = (
    <MapFileImage file={file} name={name} size={512} showSpawns={true} loading='eager' />
  )
  // A map whose images couldn't be rendered has nothing to zoom into.
  if (!file.image256Url) {
    return <HeroFrame>{image}</HeroFrame>
  }

  return (
    <HeroButton
      type='button'
      aria-label={t('maps.thumbnail.showMapPreview', 'Show map preview')}
      onClick={() => dispatch(openMapPreviewDialog(mapId))}>
      {image}
    </HeroButton>
  )
}

const MapPage_FactsFragment = graphql(/* GraphQL */ `
  fragment MapPage_FactsFragment on SbMap {
    id
    kind
    playerCount
    file {
      id
      width
      height
      tileset
      isEud
      umsForces {
        name
        teamId
        players {
          playerId
          isComputer
        }
      }
      analysis {
        id
        baseCount
      }
    }
  }
`)

const FactsCard = styled(Card)`
  padding: 12px 16px;

  display: flex;
  flex-direction: column;
  gap: 10px;
`

const FactRow = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
`

const FactLabel = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const FactValue = styled.div`
  ${labelLarge};
  color: var(--theme-on-surface);
  text-align: right;
  font-variant-numeric: tabular-nums;
`

function MapFacts({ map: mapRef }: { map: FragmentType<typeof MapPage_FactsFragment> }) {
  const { t } = useTranslation()
  const map = useFragment(MapPage_FactsFragment, mapRef)
  const { file } = map
  const isUms = map.kind === MapKind.Ums

  const facts: Array<[label: string, value: React.ReactNode]> = [
    [t('maps.page.size', 'Size'), `${file.width}×${file.height}`],
    [t('maps.page.tileset', 'Tileset'), tilesetToName(file.tileset as Tileset, t)],
    [t('maps.page.players', 'Players'), map.playerCount],
    [
      t('maps.page.type', 'Type'),
      gameTypeToLabel(isUms ? GameType.UseMapSettings : GameType.Melee, t),
    ],
  ]
  if (isUms) {
    const layout = umsForceLayout(file.umsForces)
    if (layout) {
      const teams = forceTeamsText(layout.teams, t)
      facts.push([
        t('maps.page.forces', 'Forces'),
        layout.computers > 0
          ? t('maps.page.forcesWithComputers', {
              defaultValue: '{{teams}} + {{count}} computers',
              defaultValue_one: '{{teams}} + {{count}} computer',
              teams,
              count: layout.computers,
            })
          : teams,
      ])
    }
  } else if (typeof file.analysis?.baseCount === 'number') {
    facts.push([t('maps.page.bases', 'Bases'), file.analysis.baseCount])
  }
  if (file.isEud) {
    facts.push([t('maps.page.eud', 'EUD'), t('maps.page.eudRemasteredOnly', 'Remastered only')])
  }

  return (
    <FactsCard>
      {facts.map(([label, value]) => (
        <FactRow key={label}>
          <FactLabel>{label}</FactLabel>
          <FactValue>{value}</FactValue>
        </FactRow>
      ))}
    </FactsCard>
  )
}

const MapPage_HeaderFragment = graphql(/* GraphQL */ `
  fragment MapPage_HeaderFragment on SbMap {
    id
    name
    description
    kind
    listed
    staffPick
    ladderPools
    publishedAt
    publisher {
      id
      name
    }
    file {
      id
      originalName
      originalDescription
    }
    moderation @include(if: $canManageMaps) {
      id
      delistedAt
      delistedKind
      delistedNote
      delistedBy {
        id
        name
      }
    }
  }
`)

const publishedDateFormat = dateTimeFormat({ year: 'numeric', month: 'short', day: 'numeric' })

const Header = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const Chips = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`

const StaffPickChip = styled(RoomChip)`
  background-color: var(--theme-amber-container);
  color: var(--theme-on-amber-container);
`

const TitleRow = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
`

const CopyLinkButton = styled.div`
  flex-shrink: 0;
`

const Title = styled.h1`
  ${displayMedium};
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--theme-on-surface);

  @container map-page (width < ${SINGLE_COLUMN_BELOW_PX}px) {
    ${displaySmall};
  }
`

const Notice = styled.div`
  ${bodyMedium};
  display: flex;
  align-items: center;
  gap: 8px;

  color: var(--theme-on-surface-variant);
`

/** Lines up with the text of the notice above it, past its icon. */
const NoticeDetail = styled.div`
  ${bodyMedium};
  padding-left: 28px;

  color: var(--theme-on-surface-variant);
  overflow-wrap: anywhere;
  user-select: text;
`

/** A quiet line under the title that says where the shown file sits among the map's files. */
const FileNote = styled.div`
  ${bodyMedium};
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;

  color: var(--theme-on-surface-variant);
`

/** Text with a username in the middle of it. */
const InlineParts = styled.span`
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
`

const HeaderByline = styled(MapByline)`
  && {
    ${bodyMedium};
  }
`

const Description = styled.div`
  ${bodyMedium};
  max-width: 640px;
  color: var(--theme-on-surface-variant);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
`

/** A card of prose taken from a map's file: what it says about itself, or how to play it. */
const ProseCard = styled(Card)`
  padding: 16px 20px;

  display: flex;
  flex-direction: column;
  gap: 8px;

  /* The label lines up with the text under it, which starts flush with the card's padding. */
  & ${SectionLabel} {
    padding: 0;
  }
`

const ProseText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
`

const FromFileName = styled.div`
  ${titleSmall};
  overflow-wrap: anywhere;
  user-select: text;
`

const MapPage_FeaturedFragment = graphql(/* GraphQL */ `
  fragment MapPage_FeaturedFragment on MapFamily {
    id
    featuredWeeks
  }
`)

/** The newest week's start, as the page's other dates show, but in UTC like the weeks are. */
const featuredWeekFormat = dateTimeFormat({
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

/**
 * The text of the header's chip for a map that was the map of the week: just that while it is,
 * otherwise with the latest week it was. Undefined for a map that never was.
 */
function useFeaturedChipText(
  familyRef: FragmentType<typeof MapPage_FeaturedFragment>,
): string | undefined {
  const { t } = useTranslation()
  const family = useFragment(MapPage_FeaturedFragment, familyRef)
  const weekFormat = useFormat(featuredWeekFormat)
  // When the page first rendered is recent enough to tell the current week by
  const [now] = useState(() => Date.now())
  return featuredChipText(family.featuredWeeks, now, date => weekFormat.format(date), t)
}

const MapPage_TagsFragment = graphql(/* GraphQL */ `
  fragment MapPage_TagsFragment on MapFamily {
    id
    tags {
      id
      kind
      name
      names {
        locale
        name
      }
    }
    canEditTags
  }
`)

const TagEditButton = styled(IconButton)`
  width: 32px;
  min-height: 32px;
`

/** An empty chip slot that starts tagging, shaped like the chips it will be replaced by. */
const AddTagsChip = styled(RoomChip).attrs({ as: 'button', type: 'button' })`
  display: inline-flex;
  align-items: center;
  gap: 4px;

  border: 1px dashed var(--theme-outline);
  background-color: transparent;
  cursor: pointer;

  &:hover {
    background-color: var(--theme-container-high);
    color: var(--theme-on-surface);
  }

  &:focus-visible {
    outline: 2px solid var(--theme-primary);
    outline-offset: 2px;
  }
`

/**
 * The map's tags, each a link to every map with that tag, followed by the way to change them for a
 * viewer who can. A map with no tags shows an "Add tags" chip instead, for a viewer who can edit
 * them. Renders as a fragment of chips, to sit in a row of other chips.
 */
function MapTagChips({ family: familyRef }: { family: FragmentType<typeof MapPage_TagsFragment> }) {
  const { t, i18n } = useTranslation()
  const dispatch = useAppDispatch()
  const family = useFragment(MapPage_TagsFragment, familyRef)

  if (!family.tags.length) {
    return family.canEditTags ? (
      <AddTagsChip onClick={() => dispatch(openMapTagsDialog({ familyId: family.id }))}>
        <MaterialIcon icon='add' size={14} />
        {t('maps.tags.addTags', 'Add tags')}
      </AddTagsChip>
    ) : null
  }

  const editLabel = t('maps.tags.editTitle', 'Edit tags')
  return (
    <>
      {family.tags.map(tag => (
        <TagLink key={tag.id} href={urlForMapCatalog(MapCatalogTab.All, catalogSearchForTag(tag))}>
          <TagChip>{mapTagLabel(tag, i18n.language)}</TagChip>
        </TagLink>
      ))}
      {family.canEditTags ? (
        <Tooltip text={editLabel} position='bottom' tabIndex={-1}>
          <TagEditButton
            icon={<MaterialIcon icon='edit' size={18} />}
            ariaLabel={editLabel}
            onClick={() => dispatch(openMapTagsDialog({ familyId: family.id }))}
          />
        </Tooltip>
      ) : null}
    </>
  )
}

/**
 * The map's chips (status, then tags or the way to add them) and name, its byline and notices,
 * then its actions, then a card with its description and what the map file says about itself.
 */
function MapHeader({
  map: mapRef,
  family,
  tags,
  featured,
  editing,
  actions,
  onEditDone,
  onChanged,
}: {
  map: FragmentType<typeof MapPage_HeaderFragment>
  family: ActionsFamily
  tags: FragmentType<typeof MapPage_TagsFragment>
  featured: FragmentType<typeof MapPage_FeaturedFragment>
  editing: 'name' | 'description' | undefined
  /** The map's actions, shown between its header and the card of its description. */
  actions: React.ReactNode
  /** Closes the form editing `field`, if it's the one open. */
  onEditDone: (field: 'name' | 'description') => void
  onChanged: () => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const [saving, setSaving] = useState(false)
  const map = useFragment(MapPage_HeaderFragment, mapRef)
  const tagsData = useFragment(MapPage_TagsFragment, tags)
  const publishedDate = useFormat(publishedDateFormat)
  const poolTypes = map.ladderPools

  const name = filterColorCodes(map.name)
  const description = filterColorCodes(map.description)
  const originalName = filterColorCodes(map.file.originalName)
  const originalDescription = filterColorCodes(map.file.originalDescription)
  const isUms = map.kind === MapKind.Ums
  // A UMS map's own description is how to play it, which has a card of its own.
  const showDescription = !!description && !(isUms && description === originalDescription)
  const fromFileName = originalName !== name ? originalName : undefined
  const fromFileDescription =
    !isUms && originalDescription && originalDescription !== description
      ? originalDescription
      : undefined
  const delisted = map.moderation?.delistedAt ? map.moderation : undefined

  // The form stays open until its text is saved, so a failed save can be tried again
  const saveChange = (
    field: 'name' | 'description',
    change: { name?: string; description?: string },
  ) => {
    setSaving(true)
    dispatch(
      updateMap(map.id, change, {
        onSuccess: () => {
          setSaving(false)
          onEditDone(field)
          onChanged()
        },
        onError: () => {
          setSaving(false)
          snackbarController.showSnackbar(t('maps.page.updateError', "Couldn't update the map"))
        },
      }),
    )
  }

  const featuredText = useFeaturedChipText(featured)
  const hasChips =
    map.staffPick ||
    !map.listed ||
    poolTypes.length > 0 ||
    !!featuredText ||
    tagsData.tags.length > 0 ||
    tagsData.canEditTags

  // Only staff see this, so it's not translated
  let delistedText: React.ReactNode
  if (delisted?.delistedAt) {
    const unpublished = delisted.delistedKind === MapDelistedKind.Publisher
    const date = publishedDate.format(new Date(delisted.delistedAt))
    if (delisted.delistedBy) {
      delistedText = (
        <InlineParts>
          {unpublished ? 'Unpublished by' : 'Delisted by'}
          <ConnectedUsername userId={delisted.delistedBy.id} />
          {`on ${date}`}
        </InlineParts>
      )
    } else {
      delistedText = `${unpublished ? 'Unpublished' : 'Delisted'} on ${date}`
    }
  }

  let descriptionElem: React.ReactNode
  if (editing === 'description') {
    descriptionElem = (
      <DescriptionForm
        initialDescription={map.description}
        saving={saving}
        onSubmit={({ description }) => saveChange('description', { description })}
        onCancel={() => onEditDone('description')}
      />
    )
  } else if (showDescription) {
    descriptionElem = <Description>{description}</Description>
  }

  const onCopyLink = () => {
    const url = new URL(makeServerUrl(urlForMapFile(family, map.id)), location.origin).toString()
    navigator.clipboard
      .writeText(url)
      .then(() => snackbarController.showSnackbar(t('maps.page.linkCopied', 'Link copied')))
      .catch(() =>
        snackbarController.showSnackbar(t('maps.page.linkCopyError', "Couldn't copy link")),
      )
  }

  const header = (
    <Header>
      {hasChips ? (
        <Chips>
          {featuredText ? <RoomChip>{featuredText}</RoomChip> : null}
          {map.staffPick ? (
            <StaffPickChip>{t('maps.page.staffPick', 'Staff pick')}</StaffPickChip>
          ) : null}
          {!map.listed ? <RoomChip>{t('maps.page.unlisted', 'Unlisted')}</RoomChip> : null}
          {poolTypes.map(type => {
            const label = matchmakingTypeToLabel(type, t)
            return (
              <Tooltip
                key={type}
                text={t(
                  'maps.thumbnail.mapPoolChipTooltip',
                  'In the current {{mode}} ladder pool',
                  { mode: label },
                )}
                position='bottom'>
                <RoomChip>{label}</RoomChip>
              </Tooltip>
            )
          })}
          <MapTagChips family={tags} />
        </Chips>
      ) : null}
      {editing === 'name' ? (
        <NameForm
          initialName={map.name}
          saving={saving}
          onSubmit={({ name }) => saveChange('name', { name })}
          onCancel={() => onEditDone('name')}
        />
      ) : (
        <TitleRow>
          <Title>{name}</Title>
          <CopyLinkButton>
            <Tooltip text={t('maps.page.copyLink', 'Copy link')} position='bottom' tabIndex={-1}>
              <IconButton
                icon={<MaterialIcon icon='link' />}
                ariaLabel={t('maps.page.copyLink', 'Copy link')}
                onClick={onCopyLink}
              />
            </Tooltip>
          </CopyLinkButton>
        </TitleRow>
      )}
      {family.current.id !== map.id ? (
        <FileNote>
          <span>{t('maps.files.notRecommended', 'Not the recommended version')}</span>
          <span>·</span>
          <Link href={urlForMapFile(family, family.current.id)}>
            {t('maps.files.viewRecommendedOne', 'View recommended version')}
          </Link>
        </FileNote>
      ) : null}
      <HeaderByline
        owner={family.owner}
        ownerKind={family.ownerKind}
        credit={family.credit}
        publisher={map.listed && map.publishedAt ? (map.publisher ?? undefined) : undefined}
        publishedAt={map.listed ? (map.publishedAt ?? undefined) : undefined}
      />
      {descriptionElem}
      {!map.listed ? (
        <Notice>
          <MaterialIcon icon='link' size={20} />
          {t('maps.page.unlistedNotice', 'Only people with the link can see this map.')}
        </Notice>
      ) : null}
      {delisted?.delistedAt ? (
        <>
          <Notice>
            <MaterialIcon icon='visibility_off' size={20} />
            {delistedText}
          </Notice>
          {delisted.delistedNote ? (
            <NoticeDetail>{`“${delisted.delistedNote}”`}</NoticeDetail>
          ) : null}
        </>
      ) : null}
    </Header>
  )

  return (
    <>
      {header}
      {actions}
      {fromFileName || fromFileDescription ? (
        <ProseCard>
          <SectionLabel>{t('maps.page.fromMapFile', 'From the map file')}</SectionLabel>
          {fromFileName ? <FromFileName>{fromFileName}</FromFileName> : null}
          {fromFileDescription ? <ProseText>{fromFileDescription}</ProseText> : null}
        </ProseCard>
      ) : null}
    </>
  )
}

const MapPage_ActionsFragment = graphql(/* GraphQL */ `
  fragment MapPage_ActionsFragment on SbMap {
    id
    name
    listed
    isFavorited
    inLibrary
    publisher {
      id
    }
    moderation @include(if: $canManageMaps) {
      id
      publishedAt
      delistedKind
    }
  }
`)

/** Selects what the page shows about the file's listing, so it updates from the result. */
const MapPageRelistMutation = graphql(/* GraphQL */ `
  mutation MapPageRelist($fileId: SbMapId!) {
    mapRelist(fileId: $fileId) {
      id
      listed
      publishedAt
      publisher {
        id
        name
      }
      moderation {
        id
        publishedAt
        delistedAt
        delistedKind
        delistedNote
        delistedBy {
          id
          name
        }
      }
    }
  }
`)

const MapPageFileUnlinkMutation = graphql(/* GraphQL */ `
  mutation MapPageFileUnlink($fileId: SbMapId!) {
    mapFileUnlink(fileId: $fileId) {
      id
      file {
        id
        family {
          id
          name
        }
      }
      family {
        id
        name
        current {
          id
        }
      }
      previousFamily {
        id
      }
    }
  }
`)

const MapPageClaimPreviewQuery = graphql(/* GraphQL */ `
  query MapPageClaimPreview($familyId: UUID!) {
    mapOwnerClaimPreview(familyId: $familyId) {
      id
      blockedReason
      instant
      openClaim {
        id
        status
      }
    }
  }
`)

interface MenuEntry {
  icon: string
  text: string
  onClick: () => void
  disabled?: boolean
}

const ActionRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`

/** What the page's actions need to know about the map the shown file is in. */
interface ActionsFamily {
  id: string
  name: string
  /** The map's recommended file, whose kind is the map's. */
  current: { id: SbMapId; kind: MapKind }
  /** How many of the map's files the viewer can see. */
  fileCount: number
  /** The map's maker, if it has one. */
  owner?: { id: SbUserId; name: string }
  ownerKind?: MapOwnerKind
  /** The maker's name staff credited the map to, for a maker with no account. */
  credit?: string
}

/**
 * The map's header, the actions under it (which can put the header's name and description into
 * editing), and the card of its description.
 */
function MapHeaderAndActions({
  header,
  actions,
  tags,
  featured,
  family,
  onChanged,
}: {
  header: FragmentType<typeof MapPage_HeaderFragment>
  actions: FragmentType<typeof MapPage_ActionsFragment>
  tags: FragmentType<typeof MapPage_TagsFragment>
  featured: FragmentType<typeof MapPage_FeaturedFragment>
  family: ActionsFamily
  onChanged: () => void
}) {
  const [editing, setEditing] = useState<'name' | 'description'>()
  return (
    <>
      <MapHeader
        map={header}
        family={family}
        tags={tags}
        featured={featured}
        editing={editing}
        onEditDone={field => setEditing(prev => (prev === field ? undefined : prev))}
        onChanged={onChanged}
        actions={
          <MapActions map={actions} family={family} onEdit={setEditing} onChanged={onChanged} />
        }
      />
    </>
  )
}

/** Wide enough for either of its labels, so the actions after it stay put as they trade places. */
const SandboxButton = styled(OutlinedButton)`
  min-width: 132px;
`

function MapActions({
  map: mapRef,
  family,
  onEdit,
  onChanged,
}: {
  map: FragmentType<typeof MapPage_ActionsFragment>
  family: ActionsFamily
  onEdit: (field: 'name' | 'description') => void
  onChanged: () => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const map = useFragment(MapPage_ActionsFragment, mapRef)
  const selfUser = useSelfUser()
  const canManageMaps = useHasAnyPermission('manageMaps')
  const { isLobbyHost, play } = useMapHostAction()
  const openNewScenario = useOpenNewScenario()
  const sandbox = useMapSandboxAction()

  const [toggleFavorite, favoritePending] = useToggleMapFavorite()
  const unpublish = useUnpublishMap()
  const [, relistFile] = useMutation(MapPageRelistMutation)
  const [, unlinkFile] = useMutation(MapPageFileUnlinkMutation)
  const [claimOwner] = useClaimMapOwner()
  const relinquishOwner = useRelinquishMapOwner()
  // Staff set a map's maker with their own tools
  const [{ data: claimData }] = useQuery({
    query: MapPageClaimPreviewQuery,
    variables: { familyId: family.id },
    pause: !selfUser || canManageMaps,
    requestPolicy: 'cache-and-network',
    context: NO_SUSPENSE_CONTEXT,
  })
  const claimPreview = claimData?.mapOwnerClaimPreview

  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('right', 'bottom')
  const [menuOpen, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })

  const showError = (message: string) => snackbarController.showSnackbar(message)

  const onUnlink = () => {
    unlinkFile({ fileId: map.id })
      .then(result => {
        if (result.error || !result.data) {
          showError(
            fileChangeErrorText(
              result.error ? errorCode(result.error) : undefined,
              t('maps.publish.unlinkError', "Couldn't remove this version from the map"),
              t,
            ),
          )
          return
        }
        snackbarController.showSnackbar(
          t('maps.publish.unlinked', 'Removed from {{mapName}}', {
            mapName: filterColorCodes(family.name),
          }),
        )
        // The page follows the file into its new map
        push(urlForMapFile(result.data.mapFileUnlink.family, map.id))
      })
      .catch(swallowNonBuiltins)
  }

  // Admin-only, so not translated
  const onRelist = () => {
    relistFile({ fileId: map.id })
      .then(result => {
        if (result.error || !result.data) {
          showError(
            `Couldn't relist this version: ${result.error?.graphQLErrors[0]?.message ?? result.error?.message}`,
          )
          return
        }
        snackbarController.showSnackbar(
          result.data.mapRelist.listed ? 'Relisted' : 'No longer blocked',
        )
      })
      .catch(swallowNonBuiltins)
  }

  const onClaim = () => {
    claimOwner(family.id)
      .then(granted => {
        snackbarController.showSnackbar(
          granted
            ? t('maps.owner.claimGranted', "You're now this map's maker")
            : t('maps.owner.claimSent', 'Claim sent to staff'),
        )
      })
      .catch((err: unknown) =>
        showError(err instanceof CombinedError ? claimErrorText(err, t) : ownerErrorText(t)),
      )
  }

  const onRelinquish = () => {
    relinquishOwner(family.id)
      .then(() =>
        snackbarController.showSnackbar(
          t('maps.owner.relinquished', 'Removed your credit from this map'),
        ),
      )
      .catch(() => showError(ownerErrorText(t)))
  }

  const openReportDialog = () =>
    dispatch(
      openMapFamilyReportDialog({
        familyId: family.id,
        fileId: map.id,
        fileCount: family.fileCount,
      }),
    )

  // The menu's items, in the order they're shown after the map's scenarios: changing the map, then
  // taking it out of places, then reporting it. Adding and removing its other versions is done from the versions card.
  const editItems: MenuEntry[] = []
  const removeItems: MenuEntry[] = []
  const reportItems: MenuEntry[] = []
  const isOwner = !!selfUser && family.owner?.id === selfUser.id

  if (canManageMaps) {
    // Unlisted maps always show their file's own name and description, so only listed maps can be
    // edited
    if (map.listed) {
      editItems.push(
        {
          icon: 'edit',
          text: t('maps.details.editName', 'Edit name'),
          onClick: () => onEdit('name'),
        },
        {
          icon: 'notes',
          text: t('maps.details.editDescription', 'Edit description'),
          onClick: () => onEdit('description'),
        },
      )
    }
    // Admin-only, so not translated
    editItems.push(
      {
        icon: 'person_edit',
        text: 'Change maker',
        onClick: () => dispatch(openMapOwnerEditDialog({ familyId: family.id })),
      },
      {
        icon: 'trophy',
        text: 'Feature as map of the week',
        onClick: () =>
          dispatch(
            openMapFeatureDialog({
              target: {
                mapId: map.id,
                familyId: family.id,
                kind: family.current.kind,
                name: filterColorCodes(family.name),
              },
            }),
          ),
      },
      {
        icon: 'merge',
        text: 'Merge into another map',
        onClick: () =>
          dispatch(
            openMapFamilyActionDialog({
              action: 'merge',
              familyId: family.id,
              selectedId: map.id,
            }),
          ),
      },
      {
        icon: 'refresh',
        text: t('maps.thumbnail.regenerateImage', 'Regenerate image'),
        onClick: () =>
          dispatch(
            regenMapImage(map.id, {
              onSuccess: () => {
                snackbarController.showSnackbar(t('maps.server.regenerated', 'Images regenerated'))
                onChanged()
              },
              onError: () =>
                showError(t('maps.server.regenerateError', "Couldn't regenerate map images")),
            }),
          ),
      },
    )
    const delistedKind = map.moderation?.delistedKind
    if (delistedKind !== MapDelistedKind.Staff) {
      removeItems.push({
        icon: 'visibility_off',
        text: map.listed ? 'Delist' : 'Block publishing',
        onClick: () =>
          dispatch(openMapDelistDialog({ fileId: map.id, name: map.name, listed: map.listed })),
      })
    }
    if (!map.listed && delistedKind) {
      // Relisting a file that was never published only lifts the block on publishing it
      editItems.push({
        icon: 'visibility',
        text: map.moderation?.publishedAt ? 'Relist' : 'Unblock publishing',
        onClick: onRelist,
      })
    }
  } else {
    const claimState = claimMenuState(
      isOwner,
      claimPreview
        ? {
            blockedReason: claimPreview.blockedReason,
            instant: claimPreview.instant,
            hasOpenClaim: !!claimPreview.openClaim,
          }
        : undefined,
    )
    const claimItem = {
      icon: 'how_to_reg',
      text: t('maps.owner.claimMenuItem', 'I made this map'),
    }
    switch (claimState.kind) {
      case 'hidden':
        break
      case 'relinquish':
        removeItems.push({
          icon: 'person_remove',
          text: t('maps.owner.relinquish', 'Remove my credit'),
          onClick: () => {
            if (family.ownerKind === MapOwnerKind.Staff) {
              dispatch(openMapOwnerRelinquishDialog({ onConfirm: onRelinquish }))
            } else {
              onRelinquish()
            }
          },
        })
        break
      case 'pending':
        editItems.push({
          icon: 'hourglass_top',
          text: t('maps.owner.claimPending', 'Claim sent to staff'),
          onClick: () => {},
          disabled: true,
        })
        break
      case 'blocked':
        editItems.push({
          ...claimItem,
          onClick: () => showError(claimBlockedText(claimState.reason, t)),
        })
        break
      case 'claim':
        editItems.push({
          ...claimItem,
          onClick: claimState.instant
            ? onClaim
            : () =>
                dispatch(
                  openMapOwnerClaimDialog({ familyId: family.id, ownerName: family.owner?.name }),
                ),
        })
        break
      default:
        claimState satisfies never
    }

    if (selfUser && map.listed && map.publisher?.id === selfUser.id) {
      if (family.fileCount === 1) {
        editItems.push({
          icon: 'merge',
          text: t('maps.publish.linkMenuItem', 'Merge into another map'),
          onClick: () => dispatch(openMapFileLinkDialog({ fileId: map.id, selectedId: map.id })),
        })
      } else if (!isOwner) {
        // The map's maker does this from the versions card
        removeItems.push({
          icon: 'call_split',
          text: t('maps.publish.unlinkMenuItem', 'Remove from this map'),
          onClick: () =>
            dispatch(
              openMapFileUnlinkDialog({
                fileName: map.name,
                mapName: family.name,
                onConfirm: onUnlink,
              }),
            ),
        })
      }
      removeItems.push({
        icon: 'public_off',
        text: t('maps.publish.unpublish', 'Unpublish'),
        onClick: () => unpublish(map.id),
      })
    }
    // Staff and the map's maker fix problems themselves
    if (selfUser && !isOwner) {
      reportItems.push({
        icon: 'flag',
        text: t('maps.report.menuItem', 'Report a problem'),
        onClick: openReportDialog,
      })
    }
  }
  if (map.inLibrary) {
    removeItems.push({
      icon: 'delete',
      text: t('maps.thumbnail.removeFromMyMaps', 'Remove from Your maps'),
      onClick: () =>
        dispatch(
          removeFromMyMaps(map.id, {
            onSuccess: () => {
              snackbarController.showSnackbar(
                t('maps.server.removedFromMyMaps', 'Removed from Your maps'),
              )
              onChanged()
            },
            onError: () =>
              showError(t('maps.server.removeFromMyMapsError', "Couldn't remove from Your maps")),
          }),
        ),
    })
  }
  const menuItems: MenuEntry[] = [
    {
      icon: 'checklist',
      text: t('maps.scenarios.title', 'Scenarios on this map'),
      onClick: () => push(urlForMapFile(family, map.id, MapPageSubPage.Scenarios)),
    },
    {
      icon: 'tune',
      text: t('maps.page.sandboxSetup', 'Set up a sandbox'),
      onClick: () => openNewScenario(urlForMapFile(family, map.id, MapPageSubPage.NewScenario)),
    },
    ...editItems,
    ...removeItems,
    ...reportItems,
  ]

  const favoriteLabel = map.isFavorited
    ? t('maps.thumbnail.removeFromStarred', 'Remove from Starred')
    : t('maps.thumbnail.addToStarred', 'Add to Starred')

  return (
    <ActionRow>
      {isLobbyHost ? (
        <FilledButton
          label={t('maps.page.useInMyLobby', 'Use in lobby')}
          iconStart='swap_horiz'
          onClick={() => play(map.id)}
        />
      ) : (
        <FilledButton
          label={t('maps.page.hostLobby', 'Create lobby')}
          iconStart='add'
          onClick={() => play(map.id)}
        />
      )}
      {sandbox.starting ? (
        <SandboxButton
          label={t('common.actions.cancel', 'Cancel')}
          iconStart='close'
          testName='sandbox-cancel-button'
          onClick={event => {
            // The second click of a double click on the Sandbox button lands here.
            if (event.detail < 2) {
              sandbox.cancel()
            }
          }}
        />
      ) : (
        <SandboxButton
          label={t('maps.page.sandbox', 'Sandbox')}
          iconStart='science'
          testName='sandbox-button'
          onClick={() => sandbox.start(map.id)}
        />
      )}
      {!map.listed && selfUser && (map.inLibrary || canManageMaps) ? (
        <OutlinedButton
          label={t('maps.publish.button', 'Publish')}
          iconStart='public'
          onClick={() => dispatch(openMapPublishDialog({ fileId: map.id, selectedId: map.id }))}
        />
      ) : null}
      <Tooltip text={favoriteLabel} position='bottom' tabIndex={-1}>
        <IconButton
          icon={<MaterialIcon icon='star' filled={map.isFavorited} />}
          ariaLabel={favoriteLabel}
          disabled={favoritePending}
          onClick={() => toggleFavorite(map)}
        />
      </Tooltip>
      {selfUser ? <AddToCollectionButton fileId={map.id} /> : null}
      <Tooltip text={t('maps.thumbnail.downloadMap', 'Download')} position='bottom' tabIndex={-1}>
        <IconButton
          icon={<MaterialIcon icon='download' />}
          ariaLabel={t('maps.thumbnail.downloadMap', 'Download')}
          onClick={() => dispatch(openMapDownloadDialog(map.id))}
        />
      </Tooltip>
      <Tooltip
        text={t('maps.compare.withAnotherMap', 'Compare with another map')}
        position='bottom'
        tabIndex={-1}>
        <IconButton
          icon={<MaterialIcon icon='compare' />}
          ariaLabel={t('maps.compare.withAnotherMap', 'Compare with another map')}
          onClick={() => push(urlForMapCompare(map.id))}
        />
      </Tooltip>
      <Tooltip
        text={t('maps.thumbnail.mapActions', 'Map actions')}
        position='bottom'
        tabIndex={-1}
        disabled={menuOpen}>
        <IconButton
          ref={anchorRef}
          icon={<MaterialIcon icon='more_vert' />}
          ariaLabel={t('maps.thumbnail.mapActions', 'Map actions')}
          ariaHasPopup='menu'
          ariaExpanded={menuOpen}
          onClick={openMenu}
        />
      </Tooltip>
      <Popover
        open={menuOpen}
        onDismiss={closeMenu}
        anchorX={anchorX ?? 0}
        anchorY={anchorY ?? 0}
        originX='right'
        originY='top'>
        <MenuList>
          {menuItems.map(({ icon, text, onClick, disabled }) => (
            <MenuItem
              key={text}
              icon={<MaterialIcon icon={icon} filled={false} />}
              text={text}
              disabled={disabled}
              onClick={() => {
                closeMenu()
                onClick()
              }}
            />
          ))}
        </MenuList>
      </Popover>
    </ActionRow>
  )
}

const MapPage_HowToPlayFragment = graphql(/* GraphQL */ `
  fragment MapPage_HowToPlayFragment on SbMap {
    id
    kind
    file {
      id
      originalDescription
    }
  }
`)

/** A UMS map's own description, which is where its author explains how to play it. */
function MapHowToPlay({ map: mapRef }: { map: FragmentType<typeof MapPage_HowToPlayFragment> }) {
  const { t } = useTranslation()
  const map = useFragment(MapPage_HowToPlayFragment, mapRef)
  const text = filterColorCodes(map.file.originalDescription).trim()
  if (map.kind !== MapKind.Ums || !text) {
    return null
  }

  return (
    <ProseCard>
      <SectionLabel>{t('maps.page.howToPlay', 'How to play')}</SectionLabel>
      <ProseText>{text}</ProseText>
    </ProseCard>
  )
}
