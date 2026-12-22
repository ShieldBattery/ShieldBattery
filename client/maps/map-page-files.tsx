import { ReactNode, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { CombinedError, useMutation } from 'urql'
import { Link } from 'wouter'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { urlForMapCompare } from '../../common/map-url'
import { filterColorCodes, SbMapId } from '../../common/maps'
import { RestrictionKind } from '../../common/users/restrictions'
import { useHasAnyPermission } from '../admin/admin-permissions'
import { useSelfUser } from '../auth/auth-utils'
import { useOverflowingElement } from '../dom/overflowing-element'
import { FragmentType, graphql, useFragment } from '../gql'
import {
  MapKind,
  MapPageFiles_FamilyFragmentFragment,
  MapPageFiles_FileFragmentFragment,
} from '../gql/graphql'
import { numberFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { RoomChip, SectionLabel } from '../lobbies/room/room-parts'
import { IconButton, TextButton } from '../material/button'
import { Card } from '../material/card'
import { CheckBox } from '../material/check-box'
import { EllipsizedText } from '../material/ellipsized-text'
import { MenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { SegmentedButtonGroup } from '../material/segmented-button'
import { Tooltip } from '../material/tooltip'
import { push } from '../navigation/routing'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { bodyMedium, bodySmall, singleLine, titleSmall } from '../styles/typography'
import {
  openMapFamilyActionDialog,
  openMapFileUnlinkDialog,
  openMapOwnerAddFileDialog,
} from './action-creators'
import {
  duplicateFileNames,
  orderFamilyFiles,
  uploadedDateFormat,
  urlForMapFile,
  useFamilyFileLabel,
  visibleFamilyFiles,
} from './map-family-files'
import { MapFamilySetDefaultMutation } from './map-make-recommended'
import {
  errorCode,
  ownerErrorText,
  setKindErrorText,
  useSetMapFilesLocked,
  useSetMapKind,
} from './map-owner-actions'
import { fileChangeErrorText } from './map-publish'

export const MapPageFiles_FileFragment = graphql(/* GraphQL */ `
  fragment MapPageFiles_FileFragment on SbMap {
    id
    name
    listed
    firstSeenAt
    stats {
      id
      games28d
      gamesTotal
    }
  }
`)

export const MapPageFiles_FamilyFragment = graphql(/* GraphQL */ `
  fragment MapPageFiles_FamilyFragment on MapFamily {
    id
    name
    listed
    filesLocked
    current {
      id
      name
      kind
    }
    defaultMap {
      id
    }
    defaultSetBy @include(if: $canManageMaps) {
      id
      name
    }
    owner {
      id
    }
    files {
      id
      ...MapPageFiles_FileFragment
    }
  }
`)

const FilesUnlinkMutation = graphql(/* GraphQL */ `
  mutation MapPageFilesUnlink($fileId: SbMapId!) {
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

const compactNumber = numberFormat({ notation: 'compact', maximumFractionDigits: 1 })

const FilesCard = styled(Card)`
  padding: 16px 6px 12px;

  display: flex;
  flex-direction: column;
  gap: 8px;
`

const Rows = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
`

const Row = styled.div<{ $selected: boolean }>`
  position: relative;
  min-height: 40px;

  display: flex;
  align-items: center;

  border-radius: 6px;
  background-color: ${props => (props.$selected ? 'var(--theme-container-high)' : 'transparent')};

  ${props =>
    props.$selected
      ? ''
      : css`
          &:hover {
            background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
          }
        `}

  /* The row's own link is its first child; the comparison link has its own focus ring */
  &:has(> a:first-child:focus-visible) {
    outline: 2px solid var(--theme-primary);
    outline-offset: -2px;
  }
`

/**
 * Laid over the spot the row's meta text occupies, which fades out while the button shows, so
 * showing it moves nothing. It stays in the tab order while hidden, and focusing it shows it. It
 * sits just left of the menu button's space when the row has one, otherwise in the spot a menu
 * button would take.
 */
const CompareOverlay = styled.div<{ $withMenu: boolean }>`
  position: absolute;
  top: 0;
  bottom: 0;
  right: ${props => (props.$withMenu ? '40px' : '0')};

  display: flex;
  align-items: center;

  opacity: 0;
  pointer-events: none;
  transition: opacity 80ms linear;

  ${Row}:hover &,
  ${Row}:focus-within & {
    opacity: 1;
    pointer-events: auto;
  }

  @media (hover: none) {
    display: none;
  }
`

/** The gap between the parts of a row. */
const ROW_GAP = 8

/**
 * The row's text and chips. It carries the row's inner padding, so the link covers the whole row
 * (up to the menu button) for clicking.
 */
const rowBody = css<{ $withMenu: boolean }>`
  flex: 1 1 auto;
  min-width: 0;
  min-height: 40px;
  padding: 4px ${props => (props.$withMenu ? '4px' : '12px')} 4px 12px;

  display: flex;
  align-items: center;
  gap: ${ROW_GAP}px;

  color: inherit;
  text-decoration: none;
`

const RowContent = styled.div<{ $withMenu: boolean }>`
  ${rowBody};
`

const RowLink = styled(Link)<{ $withMenu: boolean }>`
  ${rowBody};

  &:hover {
    text-decoration: none;
  }

  &:focus-visible {
    outline: none;
  }
`

/**
 * The first part of a row to give way once the meta text has dropped its date: it shrinks, with an
 * ellipsis, down to a few characters (fewer for a shorter name), well before the chips shrink. Its
 * shrink factor is far above the chips' and far below the date slot's, so a deficit's share that
 * lands on a later item stays a negligible fraction of a pixel (any larger would cut text that fits).
 */
const FileName = styled(EllipsizedText)<{ $link: boolean; $minChars: number }>`
  ${titleSmall};
  flex: 0 1000000 auto;
  min-width: ${props => props.$minChars}ch;
  color: ${props => (props.$link ? 'var(--theme-amber)' : 'var(--theme-on-surface)')};
`

/**
 * A tooltip around a chip, which shrinks (clipping the chip's text with an ellipsis) only after the
 * meta text's date has dropped and the name has reached its minimum width.
 */
const ChipTooltip = styled(Tooltip)`
  flex: 0 1 auto;
  min-width: 0;
`

const MenuTooltip = styled(Tooltip)`
  flex-shrink: 0;
`

/**
 * Sized to the row's height, so it keeps the row one line and its hover and focus backgrounds stay
 * clear of the row's text.
 */
const MenuButton = styled(IconButton)`
  width: 40px;
  min-height: 40px;
`

/** Stands in for the menu button on rows without one. */
const MenuSpacer = styled.div`
  width: 40px;
  flex-shrink: 0;
`

const RowChip = styled(RoomChip)`
  flex: 0 1 auto;
  min-width: 0;
  padding: 2px 6px;
`

const DefaultChip = styled(RowChip)`
  display: flex;
  align-items: center;
  gap: 2px;

  background-color: rgb(from var(--theme-positive) r g b / 0.16);
  color: var(--theme-positive);
`

const DefaultChipLabel = styled.span`
  ${singleLine};
  min-width: 0;
`

const DefaultChipStar = styled(MaterialIcon)`
  flex-shrink: 0;
`

/**
 * The meta text's shared look. It gives way to the comparison button that a row of a non-recommended
 * file lays over it; touch devices don't show that button.
 */
const metaText = css`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;
  transition: opacity 80ms linear;

  @media (hover: hover) {
    ${Row}[data-has-compare]:hover &,
    ${Row}[data-has-compare]:focus-within & {
      opacity: 0;
    }
  }
`

/**
 * The date of a file whose name another file shares, shown whole or not at all. It shrinks before
 * anything else in the row does, down to nothing. Its zero-width `::before` is always the first item
 * on the line, so the date is never first and wraps onto a second line as soon as the slot is
 * narrower than it, where the fixed height and overflow clip it away (the `::before` is as tall as
 * the visible line, so that line doesn't collapse). The negative margin takes up the row's gap to
 * the games count, so no gap is left once the slot has shrunk to nothing.
 */
const MetaDate = styled.span`
  ${metaText};
  flex: 0 1000000000000 auto;
  min-width: 0;
  height: 16px;
  margin-left: auto;
  margin-right: -${ROW_GAP}px;

  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  overflow: hidden;

  &::before {
    content: '';
    height: 16px;
  }

  & > span {
    white-space: pre;
  }
`

/** The games count, right-aligned in the row. Only the first meta item takes the free space. */
const MetaGames = styled.span`
  ${metaText};
  flex-shrink: 0;
  margin-left: auto;
  white-space: nowrap;

  ${MetaDate} + & {
    margin-left: 0;
  }
`

const ShowAllButton = styled(TextButton)`
  align-self: flex-start;
  /** Lines the label up with the rows' text, past the button's own padding. */
  margin-left: -4px;
`

const Header = styled.div`
  /** Lines the label up with the rows' text. */
  padding-inline: 12px 6px;

  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
`

const FilesLabel = styled(SectionLabel)`
  padding: 0;
`

const LockSetting = styled.div`
  /** Lines the box up with the rows' text. */
  padding-inline: 10px;
`

const KindSettingRoot = styled.div`
  margin-top: 8px;
  padding-inline: 10px;

  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
`

const KindLabel = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface);
`

type FileData = MapPageFiles_FileFragmentFragment
type FamilyData = MapPageFiles_FamilyFragmentFragment

/**
 * The files that make up a map: the recommended file (the one players get) first, then the rest by
 * how much they're played. Selecting one shows it on the page. A map has one recommended file and
 * it changes by making another file recommended, so the recommended file's own menu has no
 * recommendation action. Staff can change which files the map holds, and the map's owner can take
 * files out of it while they aren't restricted from publishing. A file with no actions has no menu
 * button; its row still reserves the button's width when another visible row has one, so the rows'
 * text lines up. A file other than the recommended one offers a comparison with the recommended
 * file, on hover or keyboard focus. The owner and staff also add files here, choose whether other
 * players can, and pick whether the map is melee or UMS. Everyone else only sees the card when the map has more than one file.
 */
export function MapFilesCard({
  family: familyRef,
  selected: selectedRef,
}: {
  family: FragmentType<typeof MapPageFiles_FamilyFragment>
  /** The file the page shows, which may not be among the files the viewer can see. */
  selected: FragmentType<typeof MapPageFiles_FileFragment>
}) {
  const { t } = useTranslation()
  const family = useFragment(MapPageFiles_FamilyFragment, familyRef)
  const familyFiles = useFragment(MapPageFiles_FileFragment, family.files)
  const selected = useFragment(MapPageFiles_FileFragment, selectedRef)
  const canManageMaps = useHasAnyPermission('manageMaps')
  const selfUser = useSelfUser()
  const restrictedFromPublishing = useAppSelector(
    s => !!s.auth.self?.restrictions.has(RestrictionKind.MapPublishing),
  )
  const dispatch = useAppDispatch()
  const [expanded, setExpanded] = useState(false)
  const ownerControls =
    !canManageMaps &&
    !restrictedFromPublishing &&
    !!selfUser &&
    !!family.owner &&
    family.owner.id === selfUser.id

  const files = familyFiles.some(f => f.id === selected.id)
    ? familyFiles
    : [...familyFiles, selected]
  const canAdd = canManageMaps || ownerControls
  if (files.length < 2 && !canAdd) {
    return null
  }

  const ordered = orderFamilyFiles(
    files.map(f => ({ ...f, gamesTotal: f.stats?.gamesTotal ?? 0 })),
    family.current.id,
  )
  const { rows, hiddenCount } = visibleFamilyFiles(ordered, selected.id, expanded)
  const duplicateNames = duplicateFileNames(files)
  const reserveMenuSpace = rows.some(
    f => fileActionKinds(f, family, files.length, canManageMaps, ownerControls).length > 0,
  )

  return (
    <FilesCard>
      <Header>
        <FilesLabel>{t('maps.files.title', 'Versions')}</FilesLabel>
        {canAdd ? (
          <TextButton
            label={t('maps.owner.addFileMenuItem', 'Add version')}
            iconStart='add'
            onClick={() =>
              dispatch(openMapOwnerAddFileDialog({ familyId: family.id, mapName: family.name }))
            }
          />
        ) : null}
      </Header>
      <Rows>
        {rows.map(file => (
          <FileRow
            key={file.id}
            file={file}
            family={family}
            files={files}
            duplicateNames={duplicateNames}
            selectedId={selected.id}
            canManageMaps={canManageMaps}
            ownerControls={ownerControls}
            reserveMenuSpace={reserveMenuSpace}
          />
        ))}
      </Rows>
      {hiddenCount || expanded ? (
        <ShowAllButton
          label={
            expanded
              ? t('maps.files.showFewer', 'Show fewer')
              : t('maps.files.showAll', {
                  defaultValue: 'Show all {{count}}',
                  count: files.length,
                })
          }
          iconEnd={<MaterialIcon icon={expanded ? 'expand_less' : 'expand_more'} />}
          onClick={() => setExpanded(!expanded)}
        />
      ) : null}
      {canAdd ? <KindSetting familyId={family.id} kind={family.current.kind} /> : null}
      {canAdd && family.owner ? (
        <FilesLockSetting familyId={family.id} locked={family.filesLocked} />
      ) : null}
    </FilesCard>
  )
}

function KindSetting({ familyId, kind }: { familyId: string; kind: MapKind }) {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()
  const setKind = useSetMapKind()
  const [pendingKind, setPendingKind] = useState<MapKind>()
  const labelId = useId()

  return (
    <KindSettingRoot>
      <KindLabel id={labelId}>{t('maps.owner.kindLabel', 'Map type')}</KindLabel>
      <SegmentedButtonGroup
        segments={[
          { value: MapKind.Melee, label: t('maps.catalog.lensMelee', 'Melee') },
          { value: MapKind.Ums, label: t('maps.catalog.lensUms', 'UMS') },
        ]}
        value={pendingKind ?? kind}
        disabled={pendingKind !== undefined}
        ariaLabelledBy={labelId}
        onChange={newKind => {
          if (newKind === kind) {
            return
          }
          setPendingKind(newKind)
          setKind(familyId, newKind)
            .catch((err: unknown) =>
              snackbarController.showSnackbar(
                setKindErrorText(err instanceof CombinedError ? errorCode(err) : undefined, t),
              ),
            )
            .finally(() => setPendingKind(undefined))
        }}
      />
    </KindSettingRoot>
  )
}

function FilesLockSetting({ familyId, locked }: { familyId: string; locked: boolean }) {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()
  const setFilesLocked = useSetMapFilesLocked()
  const [pending, setPending] = useState(false)

  return (
    <LockSetting>
      <CheckBox
        label={t('maps.owner.othersCanAdd', 'Other users can add versions')}
        checked={!locked}
        disabled={pending}
        onChange={event => {
          setPending(true)
          setFilesLocked(familyId, !event.target.checked)
            .catch(() => snackbarController.showSnackbar(ownerErrorText(t)))
            .finally(() => setPending(false))
        }}
      />
    </LockSetting>
  )
}

function FileRow({
  file,
  family,
  files,
  duplicateNames,
  selectedId,
  canManageMaps,
  ownerControls,
  reserveMenuSpace,
}: {
  file: FileData
  family: FamilyData
  files: ReadonlyArray<FileData>
  duplicateNames: ReadonlySet<string>
  selectedId: SbMapId
  canManageMaps: boolean
  /** Whether the viewer can change the map as its owner. */
  ownerControls: boolean
  /** Whether any visible row has a menu button, so rows without one keep its width free. */
  reserveMenuSpace: boolean
}) {
  const { t } = useTranslation()
  const numbers = useFormat(compactNumber)
  const uploadedDate = useFormat(uploadedDateFormat)
  const fileLabel = useFamilyFileLabel(files)
  const [recommendedRef, recommendedCut] = useOverflowingElement<HTMLSpanElement>()
  const [unlistedRef, unlistedCut] = useOverflowingElement<HTMLDivElement>()

  const name = filterColorCodes(file.name)
  const isSelected = file.id === selectedId
  const isDefault = file.id === family.current.id
  const isPicked = family.defaultMap?.id === file.id
  const games = file.stats?.gamesTotal ?? 0
  const gamesText = t('maps.files.games', {
    defaultValue: '{{formattedCount}} games',
    defaultValue_one: '{{formattedCount}} game',
    count: games,
    formattedCount: numbers.format(games),
  })
  const dateText = duplicateNames.has(name) ? uploadedDate.format(new Date(file.firstSeenAt)) : null

  const recommendedLabel = t('maps.files.recommended', 'Recommended')
  let recommendedDetail = t(
    'maps.files.recommendedTooltip',
    'The version players get when they pick this map',
  )
  if (canManageMaps) {
    // Admin-only details, so they aren't translated
    recommendedDetail = isPicked
      ? `Picked by ${family.defaultSetBy?.name ?? 'staff'}`
      : 'Most played'
  }
  const defaultChip = (
    <ChipTooltip
      text={recommendedCut ? `${recommendedLabel} · ${recommendedDetail}` : recommendedDetail}
      position='top'>
      <DefaultChip>
        <DefaultChipStar icon='star' size={14} filled={true} />
        <DefaultChipLabel ref={recommendedRef}>{recommendedLabel}</DefaultChipLabel>
      </DefaultChip>
    </ChipTooltip>
  )

  // A listed map's recommended file is always listed, so a row never carries both this chip and the
  // Recommended one. On a map with no listed file, every row would carry it, and the page header
  // already says so for the file it shows.
  const showUnlisted = !file.listed && family.listed
  const unlistedLabel = t('maps.page.unlisted', 'Unlisted')
  const unlistedDetail =
    canManageMaps && isPicked && !isDefault
      ? 'Picked as recommended, but unused while unlisted'
      : undefined
  const unlistedTooltip = unlistedCut
    ? [unlistedLabel, unlistedDetail].filter(Boolean).join(' · ')
    : unlistedDetail
  const unlistedChip = (
    <ChipTooltip
      text={unlistedTooltip ?? ''}
      disabled={!unlistedTooltip}
      position='top'
      tabIndex={unlistedDetail ? 0 : -1}>
      <RowChip ref={unlistedRef}>{unlistedLabel}</RowChip>
    </ChipTooltip>
  )

  const content = (
    <>
      <FileName
        $link={!isSelected}
        $minChars={Math.min(6, Array.from(name).length)}
        text={name}
        tooltipText={fileLabel(file)}
      />
      {isDefault ? defaultChip : null}
      {showUnlisted ? unlistedChip : null}
      {dateText ? (
        <MetaDate>
          <span>{dateText} · </span>
        </MetaDate>
      ) : null}
      <MetaGames>{gamesText}</MetaGames>
    </>
  )

  const actions = fileActionKinds(file, family, files.length, canManageMaps, ownerControls)
  let menu: ReactNode = null
  if (actions.length > 0) {
    menu = (
      <FileMenu
        file={file}
        family={family}
        files={files}
        selectedId={selectedId}
        staff={canManageMaps}
        actions={actions}
      />
    )
  } else if (reserveMenuSpace) {
    menu = <MenuSpacer />
  }
  const compareLabel = t('maps.files.compareWithRecommended', 'Compare with recommended version')
  return (
    <Row
      $selected={isSelected}
      aria-current={isSelected ? 'true' : undefined}
      data-has-compare={isDefault ? undefined : 'true'}>
      {isSelected ? (
        <RowContent $withMenu={reserveMenuSpace}>{content}</RowContent>
      ) : (
        <RowLink $withMenu={reserveMenuSpace} href={urlForMapFile(family, file.id)}>
          {content}
        </RowLink>
      )}
      {isDefault ? null : (
        <CompareOverlay $withMenu={reserveMenuSpace}>
          <MenuTooltip text={compareLabel} position='top' tabIndex={-1}>
            <MenuButton
              icon={<MaterialIcon icon='compare' />}
              ariaLabel={compareLabel}
              onClick={() => push(urlForMapCompare(family.current.id, file.id))}
            />
          </MenuTooltip>
        </CompareOverlay>
      )}
      {menu}
    </Row>
  )
}

type FileActionKind = 'makeRecommended' | 'split' | 'move' | 'unlink'

/**
 * The actions a file's menu offers, in order. The map's current file is already the recommended
 * one, so it has no recommendation action.
 */
function fileActionKinds(
  file: FileData,
  family: FamilyData,
  fileCount: number,
  staff: boolean,
  ownerControls: boolean,
): FileActionKind[] {
  const kinds: FileActionKind[] = []
  if (!staff && !ownerControls) {
    return kinds
  }
  if (file.id !== family.current.id) {
    kinds.push('makeRecommended')
  }
  if (staff) {
    if (fileCount > 1) {
      kinds.push('split')
    }
    kinds.push('move')
  } else if (fileCount > 1) {
    kinds.push('unlink')
  }
  return kinds
}

/**
 * The menu of actions on one file of a map, for staff or for the map's owner. Staff move files
 * between maps with their own tools, which aren't translated; the owner takes a file out of the
 * map.
 */
function FileMenu({
  file,
  family,
  files,
  selectedId,
  staff,
  actions,
}: {
  file: FileData
  family: FamilyData
  files: ReadonlyArray<FileData>
  selectedId: SbMapId
  staff: boolean
  actions: ReadonlyArray<FileActionKind>
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const fileLabel = useFamilyFileLabel(files)
  const [, setDefault] = useMutation(MapFamilySetDefaultMutation)
  const [, unlinkFile] = useMutation(FilesUnlinkMutation)
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('right', 'top')
  const [open, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })

  // Only a listed file can be the recommended file of a map with listed files
  const canBeDefault = file.listed || !family.listed

  const labelOf = (current: { id: SbMapId; name: string }) => {
    const found = files.find(f => f.id === current.id)
    return found
      ? fileLabel({ name: current.name, firstSeenAt: found.firstSeenAt })
      : filterColorCodes(current.name)
  }

  const makeRecommended = () => {
    setDefault({ fileId: file.id })
      .then(result => {
        if (result.error || !result.data) {
          throw new Error(result.error?.graphQLErrors[0]?.message ?? result.error?.message)
        }
        snackbarController.showSnackbar(
          t('maps.files.recommendedChanged', 'Recommended version is now {{fileName}}', {
            fileName: labelOf(result.data.mapFamilySetDefault.current),
          }),
        )
      })
      .catch((err: Error) => {
        snackbarController.showSnackbar(
          staff
            ? `Couldn't change the recommended version: ${err.message}`
            : t('maps.files.recommendError', "Couldn't change the recommended version"),
        )
      })
  }

  const onUnlink = () => {
    unlinkFile({ fileId: file.id })
      .then(result => {
        if (result.error || !result.data) {
          snackbarController.showSnackbar(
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
        // The page follows the file it shows into its new map
        if (file.id === selectedId) {
          push(urlForMapFile(result.data.mapFileUnlink.family, file.id))
        }
      })
      .catch(swallowNonBuiltins)
  }

  const openAction = (action: 'split' | 'move') =>
    dispatch(
      openMapFamilyActionDialog({ action, familyId: family.id, fileId: file.id, selectedId }),
    )
  const items = actions.map(kind => {
    switch (kind) {
      case 'makeRecommended':
        return {
          text: t('maps.files.makeRecommended', 'Set as recommended'),
          secondaryText: canBeDefault
            ? undefined
            : t('maps.files.unlistedCantBeRecommended', "Unlisted versions can't be recommended"),
          disabled: !canBeDefault,
          onClick: makeRecommended,
        }
      // Admin-only, so not translated
      case 'split':
        return { text: 'Split into its own map', onClick: () => openAction('split') }
      case 'move':
        return { text: 'Move to another map', onClick: () => openAction('move') }
      default:
        return {
          text: t('maps.publish.unlinkMenuItem', 'Remove from this map'),
          onClick: () =>
            dispatch(
              openMapFileUnlinkDialog({
                fileName: file.name,
                mapName: family.name,
                onConfirm: onUnlink,
              }),
            ),
        }
    }
  })
  const menuLabel = staff ? 'Version actions' : t('maps.files.fileActions', 'Version actions')

  return (
    <>
      <MenuTooltip text={menuLabel} position='top' tabIndex={-1}>
        <MenuButton
          ref={anchorRef}
          icon={<MaterialIcon icon='more_vert' />}
          ariaLabel={menuLabel}
          ariaHasPopup='menu'
          ariaExpanded={open}
          onClick={openMenu}
        />
      </MenuTooltip>
      <Popover
        open={open}
        onDismiss={closeMenu}
        anchorX={anchorX ?? 0}
        anchorY={anchorY ?? 0}
        originX='right'
        originY='top'>
        <MenuList dense={true}>
          {items.map(item => (
            <MenuItem
              key={item.text}
              text={item.text}
              dense={true}
              secondaryText={'secondaryText' in item ? item.secondaryText : undefined}
              disabled={'disabled' in item ? item.disabled : undefined}
              onClick={() => {
                closeMenu()
                item.onClick()
              }}
            />
          ))}
        </MenuList>
      </Popover>
    </>
  )
}
