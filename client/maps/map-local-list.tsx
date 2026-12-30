import { TFunction } from 'i18next'
import * as React from 'react'
import { Suspense, use, useDeferredValue, useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useClient } from 'urql'
import {
  LocalMapFile,
  LocalMapIndexProgress,
  LocalMapQuery,
  LocalMapRoot,
  LocalMapSort,
} from '../../common/map-library'
import { redirectToLogin, useSelfUser } from '../auth/auth-utils'
import { MaterialIcon } from '../icons/material/material-icon'
import { crumbsForPath, FolderBreadcrumb, FolderRows } from '../lists/folder-navigation'
import InfiniteScrollList from '../lists/infinite-scroll-list'
import { IconButton, TextButton } from '../material/button'
import { Tooltip } from '../material/tooltip'
import { push } from '../navigation/routing'
import { LoadingDotsArea } from '../progress/dots'
import { bodyMedium } from '../styles/typography'
import {
  isInMapRoots,
  labelMapFolder,
  labelMapFolderPath,
  labelMapRoots,
  MapRootLabels,
  sortMapRoots,
} from './local-map-folders'
import {
  addPickedMapToLibrary,
  readLocalMapFolders,
  readLocalMaps,
  readLocalMapsStatus,
  useChooseLocalMapFile,
  useLocalMapsProgress,
  useLocalMapsVersion,
  useLocalMapUploads,
  useOpenLocalMapFile,
  usePickLocalMapFile,
} from './local-maps'
import {
  CatalogDensity,
  CatalogFilterRow,
  DENSITY_LAYOUT,
  EmptyState,
  EmptyText,
  Grid,
  MapPickOptions,
} from './map-catalog-list'
import {
  CatalogParams,
  CatalogRowFilters,
  CatalogSort,
  isNarrowed,
  LOCAL_SORTS,
  toLocalMapQuery,
} from './map-catalog-params'
import { LocalMapTile } from './map-tile'

/** How many files each page of the listing reads from the index. */
const PAGE_SIZE = 40

/** How the maps on this PC are laid out. */
export enum LocalMapView {
  /** Every map in one list. */
  List = 'list',
  /** Folder by folder, mirroring the folders on disk. */
  Folders = 'folders',
}

export function validateLocalMapView(value: unknown): LocalMapView | undefined {
  return Object.values(LocalMapView).includes(value as LocalMapView)
    ? (value as LocalMapView)
    : undefined
}

const StatusLine = styled.div`
  ${bodyMedium};
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--theme-on-surface-variant);
`

function mapCountLabel(count: number, t: TFunction): string {
  return t('maps.catalog.mapCount', {
    defaultValue: '{{count}} maps',
    defaultValue_one: '{{count}} map',
    count,
  })
}

function IndexingLine({ progress }: { progress: LocalMapIndexProgress | undefined }) {
  const { t } = useTranslation()
  if (!progress) {
    return null
  }
  return (
    <StatusLine>
      <MaterialIcon icon='sync' size={20} />
      {progress.phase === 'scanning'
        ? t('maps.local.scanning', 'Scanning for maps…')
        : t('maps.local.indexing', {
            defaultValue: 'Reading maps… {{done}} of {{total}}',
            done: progress.done,
            total: progress.total,
          })}
    </StatusLine>
  )
}

/** Remembers how many pages of a listing of local maps were loaded, so returning to it shows them again. */
export interface LocalListWindowStore {
  get(listKey: string): number | undefined
  set(listKey: string, pageCount: number): void
}

export interface LocalMapListProps {
  params: CatalogParams
  sort: CatalogSort
  density: CatalogDensity
  view: LocalMapView
  /** The folder shown in the folders view; unset shows the map folders themselves. */
  folder: string | undefined
  /**
   * When set, choosing a map picks it instead of opening its page. A file the server doesn't have is
   * uploaded first, unless `picksLocalFiles` says otherwise.
   */
  pick?: MapPickOptions
  /** Remembers how many pages were loaded across visits to the listing. */
  windowStore?: LocalListWindowStore
  onFiltersChange: (changes: Partial<CatalogRowFilters>) => void
  onSortChange: (sort: CatalogSort) => void
  onDensityChange: (density: CatalogDensity) => void
  onClearFilters: () => void
  onViewChange: (view: LocalMapView) => void
  onFolderChange: (folder: string | undefined) => void
}

/**
 * The map files in the user's map folders, as the app's index has them: filtered, searched and
 * sorted locally, either as one list or folder by folder.
 */
export function LocalMapList(listProps: LocalMapListProps) {
  // Files on disk have no tags, so a tags filter left in the params doesn't apply here
  const props = { ...listProps, params: { ...listProps.params, tags: [] } }
  return (
    <Suspense
      fallback={
        <>
          <LocalFilterRow {...props} totalCount={undefined} />
          <LoadingDotsArea />
        </>
      }>
      <LocalMapListContent {...props} />
    </Suspense>
  )
}

function LocalFilterRow({
  params,
  sort,
  density,
  view,
  totalCount,
  onFiltersChange,
  onSortChange,
  onDensityChange,
  onClearFilters,
  onViewChange,
}: LocalMapListProps & { totalCount: number | undefined }) {
  const { t } = useTranslation()
  const viewLabel =
    view === LocalMapView.Folders
      ? t('maps.local.showList', 'Show as one list')
      : t('maps.local.showFolders', 'Show folders')
  return (
    <CatalogFilterRow
      params={params}
      sort={sort}
      density={density}
      totalCount={totalCount}
      sorts={LOCAL_SORTS}
      offersBestMatch={false}
      showServerFilters={false}
      viewToggle={
        <Tooltip text={viewLabel} position='bottom' tabIndex={-1}>
          <IconButton
            icon={<MaterialIcon icon={view === LocalMapView.Folders ? 'view_list' : 'folder'} />}
            ariaLabel={viewLabel}
            onClick={() =>
              onViewChange(view === LocalMapView.Folders ? LocalMapView.List : LocalMapView.Folders)
            }
          />
        </Tooltip>
      }
      onFiltersChange={onFiltersChange}
      onSortChange={onSortChange}
      onDensityChange={onDensityChange}
      onClearFilters={onClearFilters}
    />
  )
}

/** What the list shows: which files, and whether the folders are shown around them. */
interface LocalListing {
  query: Omit<LocalMapQuery, 'offset' | 'limit'>
  inFolders: boolean
  /** The folder shown; unset at the top level. */
  folder?: string
  /** Whether a search or filter narrows the files down. */
  narrowed: boolean
}

/**
 * Searching or filtering looks through everything beneath the current folder (or every folder, at
 * the top level) and lists the matches instead of the folders.
 */
function toLocalListing({
  params,
  sort,
  inFolders,
  folder,
}: {
  params: CatalogParams
  sort: CatalogSort
  inFolders: boolean
  folder: string | undefined
}): LocalListing {
  const narrowed = isNarrowed(params)
  const folderFilter =
    inFolders && folder !== undefined ? { path: folder, recursive: narrowed } : undefined
  return { query: toLocalMapQuery(params, sort, folderFilter), inFolders, folder, narrowed }
}

function LocalMapListContent(props: LocalMapListProps) {
  const { t } = useTranslation()
  const { params, sort, view, onFolderChange, onClearFilters } = props
  const progress = useLocalMapsProgress()

  // Reads follow this and the deferred listing, so changing the filters or the folder (or the index
  // changing) keeps the current results on screen until the new ones are ready instead of blanking
  // the list
  const version = useDeferredValue(useLocalMapsVersion())
  const status = use(readLocalMapsStatus(version))
  const rootLabels = labelMapRoots(status.ok ? status.value.roots : [], t)
  // A folder that's no longer among the map folders leads back to the top level
  const requestedFolder =
    props.folder !== undefined && status.ok && !isInMapRoots(props.folder, rootLabels)
      ? undefined
      : props.folder

  // Deferred as a whole: a part that changed ahead of the others would show files of the previous
  // listing under the new one's layout until the rest caught up
  const listingKey = useDeferredValue(
    JSON.stringify(
      toLocalListing({
        params,
        sort,
        inFolders: view === LocalMapView.Folders,
        folder: requestedFolder,
      }),
    ),
  )
  const { query, folder, inFolders, narrowed } = JSON.parse(listingKey) as LocalListing
  const queryKey = JSON.stringify(query)

  const showFiles = !inFolders || folder !== undefined || narrowed
  const firstPage = showFiles
    ? use(readLocalMaps({ ...query, offset: 0, limit: PAGE_SIZE }, version))
    : undefined
  const showFolderRows = inFolders && !narrowed
  const folders = showFolderRows ? use(readLocalMapFolders(folder, version)) : undefined

  const total = firstPage?.ok ? firstPage.value.total : undefined
  const crumbs = crumbsForPath(folder, t('maps.local.mapFolders', 'Map folders'), (path, name) =>
    labelMapFolder(path, name, rootLabels),
  )

  let files: React.ReactNode = null
  if (firstPage) {
    if (!firstPage.ok) {
      files = (
        <EmptyState>
          <EmptyText>{t('maps.local.loadError', "Couldn't read maps on this PC.")}</EmptyText>
        </EmptyState>
      )
    } else if (firstPage.value.total === 0) {
      let text: string
      if (narrowed) {
        text = t('maps.catalog.noMatches', 'No maps match these filters.')
      } else if (status.ok && status.value.totalIndexed === 0 && !progress) {
        text = t('maps.local.noMapFiles', 'No map files found in your map folders.')
      } else if (inFolders) {
        text = t('maps.local.emptyFolder', 'No maps in this folder.')
      } else {
        text = t('maps.catalog.noMaps', 'No maps here yet.')
      }
      // A folder holding only subfolders is no reason for an empty state
      const hasSubfolders = folders?.ok && folders.value.length > 0
      files =
        hasSubfolders && !narrowed ? null : (
          <EmptyState>
            <EmptyText>{text}</EmptyText>
            {narrowed ? (
              <TextButton
                label={t('maps.catalog.clearFilters', 'Clear filters')}
                onClick={onClearFilters}
              />
            ) : null}
          </EmptyState>
        )
    } else {
      files = (
        <LocalMapGrid
          key={queryKey}
          listKey={queryKey}
          query={query}
          version={version}
          firstPageTotal={firstPage.value.total}
          spansFolders={!inFolders || narrowed}
          rootLabels={rootLabels}
          {...props}
        />
      )
    }
  }

  return (
    <>
      <LocalFilterRow {...props} totalCount={total} />
      <IndexingLine progress={progress} />
      {status.ok && !status.value.roots.some(r => r.key === LocalMapRoot.Install) ? (
        <StatusLine>
          <MaterialIcon icon='info' size={20} />
          {t(
            'maps.local.noInstallFolder',
            'Set your StarCraft path in Settings to include maps from your install folder.',
          )}
        </StatusLine>
      ) : null}
      {props.pick && !props.pick.picksLocalFiles ? (
        <StatusLine>
          <MaterialIcon icon='cloud_upload' size={20} />
          {t(
            'maps.local.pickUploadsNote',
            'Selecting a map uploads it to ShieldBattery the first time so other players can download it.',
          )}
        </StatusLine>
      ) : null}
      {inFolders ? <FolderBreadcrumb crumbs={crumbs} onNavigate={onFolderChange} /> : null}
      {folders?.ok && folders.value.length > 0 ? (
        <FolderRows
          folders={(folder === undefined
            ? sortMapRoots(folders.value, rootLabels)
            : folders.value
          ).map(f => ({
            path: f.path,
            name: labelMapFolder(f.path, f.name, rootLabels),
            count: f.fileCount,
          }))}
          countLabel={count => mapCountLabel(count, t)}
          onOpen={onFolderChange}
        />
      ) : null}
      {files}
    </>
  )
}

function LocalMapGrid({
  listKey,
  query,
  version,
  firstPageTotal,
  spansFolders,
  rootLabels,
  density,
  pick,
  windowStore,
}: LocalMapListProps & {
  /** Identifies the listing's contents, apart from the version of the index they're read at. */
  listKey: string
  query: Omit<LocalMapQuery, 'offset' | 'limit'>
  version: number
  firstPageTotal: number
  /** Whether the listing spans folders, so each tile shows where its file is. */
  spansFolders: boolean
  rootLabels: MapRootLabels
}) {
  const [pageCount, setPageCount] = useState(() => windowStore?.get(listKey) ?? 1)
  const storeWindow = useEffectEvent((key: string, count: number) => {
    windowStore?.set(key, count)
  })
  useEffect(() => {
    storeWindow(listKey, pageCount)
  }, [listKey, pageCount])

  const layout = DENSITY_LAYOUT[density]
  // The total can shrink below what was loaded (the index changed, or the count was remembered
  // from an earlier visit), so only the pages that still exist are shown
  const shownPages = Math.min(pageCount, Math.max(1, Math.ceil(firstPageTotal / PAGE_SIZE)))
  const hasMore = shownPages * PAGE_SIZE < firstPageTotal

  return (
    <InfiniteScrollList
      nextLoadingEnabled={true}
      isLoadingNext={false}
      hasNextData={hasMore}
      onLoadNextData={() => {
        if (hasMore) {
          setPageCount(shownPages + 1)
        }
      }}>
      <Grid $minTileWidth={layout.minTileWidth}>
        {Array.from({ length: shownPages }, (_, i) => (
          <Suspense key={i} fallback={null}>
            <LocalMapPage
              query={{ ...query, offset: i * PAGE_SIZE, limit: PAGE_SIZE }}
              version={version}
              spansFolders={spansFolders}
              rootLabels={rootLabels}
              pick={pick}
            />
          </Suspense>
        ))}
      </Grid>
    </InfiniteScrollList>
  )
}

function LocalMapPage({
  query,
  version,
  spansFolders,
  rootLabels,
  pick,
}: {
  query: LocalMapQuery
  version: number
  spansFolders: boolean
  rootLabels: MapRootLabels
  pick?: MapPickOptions
}) {
  const selfUser = useSelfUser()
  const page = use(readLocalMaps(query, version))
  const client = useClient()
  const uploads = useLocalMapUploads()
  const chooseFile = useChooseLocalMapFile()
  const pickFile = usePickLocalMapFile()
  const openFile = useOpenLocalMapFile()

  const choose = (file: LocalMapFile) => {
    if (!selfUser) {
      redirectToLogin(push)
      return
    }
    if (!pick) {
      openFile(file)
      return
    }
    const finishPick = pick.beginPick()
    if (pick.picksLocalFiles) {
      pickFile(file, finishPick)
      return
    }
    chooseFile(file, map => {
      if (!map.uploaded) {
        addPickedMapToLibrary(client, map.id)
      }
      return finishPick(map.id)
    })
  }

  if (!page.ok) {
    return null
  }
  return (
    <>
      {page.value.files.map(file => (
        <LocalMapTile
          key={file.id}
          file={file}
          upload={uploads.get(file.path)}
          selected={!!file.hash && file.hash === pick?.selectedHash}
          queuePositions={file.hash ? pick?.queuePositionsByHash?.get(file.hash) : undefined}
          disabled={!!pick?.disabled}
          folderLabel={spansFolders ? labelMapFolderPath(file.folder, rootLabels) : undefined}
          canDemo={!pick}
          onActivate={() => choose(file)}
        />
      ))}
    </>
  )
}

/**
 * A link to the maps on this PC that match `search`, shown beside another tab's results so a map's
 * whereabouts don't hide it. Shows nothing when none match.
 */
export function LocalMatchesLink({ search, onOpen }: { search: string; onOpen: () => void }) {
  return (
    <Suspense fallback={null}>
      <LocalMatchesLinkContent search={search} onOpen={onOpen} />
    </Suspense>
  )
}

function LocalMatchesLinkContent({ search, onOpen }: { search: string; onOpen: () => void }) {
  const { t } = useTranslation()
  const version = useDeferredValue(useLocalMapsVersion())
  const deferredSearch = useDeferredValue(search)
  const read = use(
    readLocalMaps(
      { search: deferredSearch, sort: LocalMapSort.Name, offset: 0, limit: 0 },
      version,
    ),
  )
  if (!read.ok || read.value.total === 0) {
    return null
  }
  return (
    <TextButton
      label={t('maps.local.matchesOnThisPc', {
        defaultValue: '{{count}} on this PC',
        count: read.value.total,
      })}
      iconStart='computer'
      onClick={onOpen}
    />
  )
}
