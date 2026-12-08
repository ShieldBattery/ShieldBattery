import * as React from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useRoute } from 'wouter'
import { urlPath } from '../../../common/urls'
import { SbUser } from '../../../common/users/sb-user'
import { useSelfPermissions } from '../../auth/auth-utils'
import { MaterialIcon } from '../../icons/material/material-icon'
import { IconButton } from '../../material/button'
import { LinkButton } from '../../material/link-button'
import { Tooltip } from '../../material/tooltip'
import { LoadingDotsArea } from '../../progress/dots'
import { bodyLarge, labelSmall } from '../../styles/typography'
import { AdminIpAddressesPage } from './ip-addresses-page'
import { AdminLinkedAccountsPage } from './linked-accounts-page'
import { AdminNameHistoryPage } from './name-history-page'
import { AdminNotesPage, useStaffNotes } from './notes-page'
import { AdminPermissionsPage } from './permissions-page'
import { AdminPunishmentsPage } from './punishments-page'
import { AdminReportsPage } from './reports-page'
import { AdminStaffActionsPage } from './staff-actions-page'

export enum AdminSubPage {
  Permissions = 'permissions',
  Punishments = 'punishments',
  Reports = 'reports',
  Notes = 'notes',
  StaffActions = 'staff-actions',
  IpAddresses = 'ip-addresses',
  LinkedAccounts = 'linked-accounts',
  NameHistory = 'name-history',
}

export const ALL_ADMIN_SUB_PAGES: ReadonlyArray<AdminSubPage> = Object.values(AdminSubPage)

const AdminLayoutRoot = styled.div`
  width: 100%;
  margin: 34px 0 0;
  padding: 0 24px;

  display: flex;
  flex-direction: column;
  align-items: center;

  gap: 32px;
`

const AdminNavigation = styled.nav`
  min-width: 0;
  width: auto;

  display: flex;
  flex-direction: row;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 4px;
`

const AdminNavLink = styled(LinkButton)<{ $active: boolean }>`
  width: auto;
  height: auto;
  min-height: 0;

  display: flex;

  --_icon-color: ${props => (props.$active ? 'var(--theme-amber)' : 'var(--theme-on-surface)')};
`

const AdminNavIconButton = styled(IconButton)`
  width: 56px;
  height: 56px;
  color: var(--_icon-color);
`

const NavIcon = styled.span`
  position: relative;
  display: inline-flex;
`

const NavCountBadge = styled.span`
  ${labelSmall};
  position: absolute;
  top: -4px;
  right: -10px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;

  border-radius: 8px;
  background-color: var(--theme-amber);
  color: var(--theme-on-amber);
  text-align: center;

  pointer-events: none;
`

const AdminContent = styled.div`
  flex: 1;
  width: 100%;
`

const LoadingError = styled.div`
  ${bodyLarge};
  width: 100%;
  margin-top: 40px;
  margin-bottom: 48px;
  padding: 0 24px;
`

export interface AdminUserPageLayoutProps {
  user: SbUser
}

export function AdminUserPageLayout({ user }: AdminUserPageLayoutProps) {
  const { t } = useTranslation()
  const selfPermissions = useSelfPermissions()

  const [matches, params] = useRoute<{ adminSubPage?: string }>(
    `/users/:id/:name/admin/:adminSubPage?`,
  )

  const subPageUrl = (subPage: AdminSubPage) =>
    urlPath`/users/${user.id}/${user.name}/admin/${subPage}`

  const canEditPermissions = !!selfPermissions?.editPermissions
  const canBanUsers = !!selfPermissions?.banUsers
  const canManageGameReports = !!selfPermissions?.manageGameReports
  const canViewNotes = canBanUsers || canManageGameReports

  // Held here rather than in the notes page so the navigation can show the note count on any page
  const staffNotes = useStaffNotes(user.id, canViewNotes)

  let adminSubPage =
    matches &&
    params?.adminSubPage &&
    ALL_ADMIN_SUB_PAGES.includes(params.adminSubPage as AdminSubPage)
      ? (params.adminSubPage as AdminSubPage)
      : undefined
  if (!adminSubPage) {
    if (canEditPermissions) {
      adminSubPage = AdminSubPage.Permissions
    } else if (canBanUsers) {
      adminSubPage = AdminSubPage.Punishments
    } else {
      adminSubPage = AdminSubPage.Notes
    }
  }

  let content: React.ReactNode
  switch (adminSubPage) {
    case AdminSubPage.Permissions:
      if (!canEditPermissions) {
        content = <LoadingError>Access denied.</LoadingError>
      } else {
        content = <AdminPermissionsPage user={user} />
      }
      break

    case AdminSubPage.Punishments:
      if (!canBanUsers) {
        content = <LoadingError>Access denied.</LoadingError>
      } else {
        content = <AdminPunishmentsPage user={user} />
      }
      break

    case AdminSubPage.Reports:
      if (!canManageGameReports) {
        content = <LoadingError>Access denied.</LoadingError>
      } else {
        content = <AdminReportsPage user={user} />
      }
      break

    case AdminSubPage.Notes:
      if (!canViewNotes) {
        content = <LoadingError>Access denied.</LoadingError>
      } else {
        content = <AdminNotesPage state={staffNotes} />
      }
      break

    case AdminSubPage.StaffActions:
      if (!canBanUsers) {
        content = <LoadingError>Access denied.</LoadingError>
      } else {
        content = <AdminStaffActionsPage user={user} />
      }
      break

    case AdminSubPage.IpAddresses:
      if (!canBanUsers) {
        content = <LoadingError>Access denied.</LoadingError>
      } else {
        content = <AdminIpAddressesPage user={user} />
      }
      break

    case AdminSubPage.NameHistory:
      if (!canBanUsers) {
        content = <LoadingError>Access denied.</LoadingError>
      } else {
        content = <AdminNameHistoryPage user={user} />
      }
      break

    case AdminSubPage.LinkedAccounts:
      if (!canBanUsers) {
        content = <LoadingError>Access denied.</LoadingError>
      } else {
        content = <AdminLinkedAccountsPage user={user} />
      }
      break

    default:
      adminSubPage satisfies never
      content = <LoadingError>Invalid admin page.</LoadingError>
  }

  return (
    <AdminLayoutRoot>
      <AdminNavigation>
        <AdminNavItem
          title={t('users.admin.permissions.title', 'Permissions')}
          icon='shield_toggle'
          url={subPageUrl(AdminSubPage.Permissions)}
          show={canEditPermissions}
          active={adminSubPage === AdminSubPage.Permissions}
          testName='permissions-button'
        />
        <AdminNavItem
          title={t('users.admin.punishments.title', 'Punishments')}
          icon='bomb'
          url={subPageUrl(AdminSubPage.Punishments)}
          show={canBanUsers}
          active={adminSubPage === AdminSubPage.Punishments}
          testName='punishments-button'
        />
        <AdminNavItem
          title={t('users.admin.reports.title', 'Reports')}
          icon='flag'
          url={subPageUrl(AdminSubPage.Reports)}
          show={canManageGameReports}
          active={adminSubPage === AdminSubPage.Reports}
          testName='reports-button'
        />
        <AdminNavItem
          title={t('users.admin.notes.title', 'Notes')}
          icon='sticky_note_2'
          url={subPageUrl(AdminSubPage.Notes)}
          show={canViewNotes}
          active={adminSubPage === AdminSubPage.Notes}
          count={staffNotes.notes?.length}
          testName='notes-button'
        />
        <AdminNavItem
          title={t('users.admin.staffActions.title', 'Staff actions')}
          icon='history'
          url={subPageUrl(AdminSubPage.StaffActions)}
          show={canBanUsers}
          active={adminSubPage === AdminSubPage.StaffActions}
          testName='staff-actions-button'
        />
        <AdminNavItem
          title={t('users.admin.ipAddresses.title', 'IP addresses')}
          icon='bring_your_own_ip'
          url={subPageUrl(AdminSubPage.IpAddresses)}
          show={canBanUsers}
          active={adminSubPage === AdminSubPage.IpAddresses}
          testName='ip-addresses-button'
        />
        <AdminNavItem
          title={t('users.admin.nameHistory.title', 'Name history')}
          icon='badge'
          url={subPageUrl(AdminSubPage.NameHistory)}
          show={canBanUsers}
          active={adminSubPage === AdminSubPage.NameHistory}
          testName='name-history-button'
        />
        <AdminNavItem
          title={t('users.admin.linkedAccounts.title', 'Linked accounts')}
          icon='group'
          url={subPageUrl(AdminSubPage.LinkedAccounts)}
          show={canBanUsers}
          active={adminSubPage === AdminSubPage.LinkedAccounts}
          testName='linked-accounts-button'
        />
      </AdminNavigation>
      <AdminContent>
        {/*
          Tab pages that load through a suspending query suspend here rather than at a boundary
          above this layout, so only the content area shows a loading state. The tab buttons stay
          mounted and visible, which keeps the hover and focus of the button that was just clicked.
        */}
        <React.Suspense fallback={<LoadingDotsArea />}>
          {content ?? <LoadingDotsArea />}
        </React.Suspense>
      </AdminContent>
    </AdminLayoutRoot>
  )
}

function AdminNavItem({
  title,
  icon,
  url,
  show,
  active,
  count,
  testName,
}: {
  title: string
  icon: string
  url: string
  show: boolean
  active: boolean
  /** A number of items on the page, shown as a badge on the icon when above 0. */
  count?: number
  testName?: string
}) {
  if (!show) return null

  const hasCount = count !== undefined && count > 0
  return (
    <Tooltip text={hasCount ? `${title} (${count})` : title} position='bottom' tabIndex={-1}>
      <AdminNavLink $active={active} href={url}>
        <AdminNavIconButton
          icon={
            <NavIcon>
              <MaterialIcon icon={icon} size={32} />
              {hasCount ? <NavCountBadge>{count > 99 ? '99+' : count}</NavCountBadge> : null}
            </NavIcon>
          }
          styledAs='div'
          testName={testName}
        />
      </AdminNavLink>
    </Tooltip>
  )
}
