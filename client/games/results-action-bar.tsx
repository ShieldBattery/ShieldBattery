import * as React from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { MaterialIcon } from '../icons/material/material-icon'
import { FilledButton, IconButton, OutlinedButton } from '../material/button'
import { Divider } from '../material/menu/divider'
import { MenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { Tooltip } from '../material/tooltip'
import { CopyLinkButton } from '../navigation/copy-link-button'
import { bodyMedium } from '../styles/typography'
import { ResultsMenuItemKind } from './results-menu'
import { SpoilerFreeChip } from './spoiler-free'

const Root = styled.div`
  width: 100%;
  margin-top: 24px;
  padding: 0 24px;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`

const Spacer = styled.div`
  flex-grow: 1;
`

const ViewCount = styled.span`
  ${bodyMedium};

  padding: 0 8px;

  color: var(--theme-on-surface-variant);
  white-space: nowrap;
`

const MENU_ITEM_ICONS: Record<ResultsMenuItemKind, string> = {
  saveReplay: 'save',
  downloadReplay: 'download',
  resolveResults: 'fact_check',
  refundPoints: 'paid',
  dismissReviewRequest: 'cancel',
  copyGameId: 'frame_source',
}

export interface ResultsActionBarProps {
  /**
   * The one filled action. The desktop app watches the replay; the web opens the game in the
   * desktop app. Absent when the viewer has neither.
   */
  primary?: {
    label: string
    iconStart: string
    disabled?: boolean
    onClick: () => void
  }
  showRequestReview: boolean
  requestReviewDisabled: boolean
  onRequestReview: () => void
  showReport: boolean
  onReport: () => void
  /** The overflow menu's groups of actions; the menu is not shown when there are none. */
  menuGroups: ResultsMenuItemKind[][]
  disabledMenuItems: ReadonlySet<ResultsMenuItemKind>
  onMenuItem: (kind: ResultsMenuItemKind) => void
  /** How many people have watched or downloaded the replay; hidden at 0. */
  viewCount: number
  spoilerFree: boolean
  setSpoilerFree: (spoilerFree: boolean) => void
  /** Hides the Spoiler-free chip, e.g. for a player looking at the game they just played. */
  hideSpoilerFree: boolean
}

/** The results page's single row of actions. */
export function ResultsActionBar({
  primary,
  showRequestReview,
  requestReviewDisabled,
  onRequestReview,
  showReport,
  onReport,
  menuGroups,
  disabledMenuItems,
  onMenuItem,
  viewCount,
  spoilerFree,
  setSpoilerFree,
  hideSpoilerFree,
}: ResultsActionBarProps) {
  const { t } = useTranslation()
  const [anchor, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition<HTMLButtonElement>(
    'left',
    'bottom',
  )
  const [menuOpen, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })

  const menuLabels: Record<ResultsMenuItemKind, string> = {
    saveReplay: t('gameDetails.menuSaveReplay', 'Save replay…'),
    downloadReplay: t('gameDetails.menuDownloadFile', 'Download file'),
    resolveResults: t('gameDetails.buttonResolveResults', 'Resolve results'),
    refundPoints: t('gameDetails.buttonRefundPoints', 'Refund points'),
    dismissReviewRequest: t('gameDetails.buttonDismissReviewRequest', 'Dismiss request'),
    copyGameId: t('gameDetails.buttonCopyGameId', 'Copy ID'),
  }

  const menuItems: React.ReactNode[] = []
  menuGroups.forEach((group, groupIndex) => {
    if (groupIndex > 0) {
      menuItems.push(<Divider key={`divider-${groupIndex}`} $dense={true} />)
    }
    for (const kind of group) {
      menuItems.push(
        <MenuItem
          key={kind}
          icon={<MaterialIcon icon={MENU_ITEM_ICONS[kind]} />}
          text={menuLabels[kind]}
          disabled={disabledMenuItems.has(kind)}
          onClick={() => {
            closeMenu()
            onMenuItem(kind)
          }}
        />,
      )
    }
  })

  return (
    <Root>
      {primary ? (
        <FilledButton
          label={primary.label}
          iconStart={primary.iconStart}
          disabled={primary.disabled}
          onClick={primary.onClick}
        />
      ) : null}
      {showRequestReview ? (
        <OutlinedButton
          label={t('gameDetails.buttonRequestReview', 'Request review')}
          iconStart='gavel'
          disabled={requestReviewDisabled}
          onClick={onRequestReview}
        />
      ) : null}
      {showReport ? (
        <OutlinedButton
          label={t('gameDetails.buttonReport', 'Report')}
          iconStart='flag'
          onClick={onReport}
        />
      ) : null}
      {menuGroups.length > 0 ? (
        <>
          <Tooltip text={t('games.sidePanel.moreActions', 'More actions')} disabled={menuOpen}>
            <IconButton
              ref={anchor}
              icon={<MaterialIcon icon='more_vert' />}
              ariaLabel={t('games.sidePanel.moreActions', 'More actions')}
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
            originX='left'
            originY='top'>
            <MenuList dense={true}>{menuItems}</MenuList>
          </Popover>
        </>
      ) : null}
      {viewCount > 0 ? (
        <ViewCount>
          {t('gameDetails.viewCount', {
            defaultValue_one: '{{count}} view',
            defaultValue_other: '{{count}} views',
            count: viewCount,
          })}
        </ViewCount>
      ) : null}
      <Spacer />
      {hideSpoilerFree ? null : (
        <SpoilerFreeChip spoilerFree={spoilerFree} setSpoilerFree={setSpoilerFree} />
      )}
      <CopyLinkButton
        startingText={t('gameDetails.buttonCopyLink', 'Copy link to game')}
        tooltipPosition='left'
      />
    </Root>
  )
}
