import * as React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useMutation, useQuery } from 'urql'
import { GRANTED_TITLE_IDS } from '../../../common/titles'
import { AdminUserTitleJson } from '../../../common/titles-network'
import { SbUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import { useSelfPermissions, useSelfUser } from '../../auth/auth-utils'
import { useForm, useFormCallbacks } from '../../forms/form-hook'
import { graphql, useFragment } from '../../gql'
import { AdminUserProfile_PermissionsFragment } from '../../gql/graphql'
import { shortTimestamp } from '../../i18n/date-formats'
import { useFormat } from '../../i18n/locale-formats'
import { logger } from '../../logging/logger'
import { TextButton } from '../../material/button'
import { CheckBox } from '../../material/check-box'
import { LoadingDotsArea } from '../../progress/dots'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { useSnackbarController } from '../../snackbars/snackbar-overlay'
import { bodyLarge, bodySmall, TitleLarge } from '../../styles/typography'
import {
  adminGetUserTitles,
  adminGrantUserTitle,
  adminRevokeUserTitle,
} from '../../titles/action-creators'
import { getTitleName } from '../../titles/title-strings'
import { adminSetStaffBadge } from '../action-creators'
import { PERMISSION_LABELS } from './permission-labels'

const Root = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const AdminSection = styled.div`
  block-size: min-content;
  padding: 16px 16px 0;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 4px;
`

const StaffBadgeContent = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px 0;
`

const SectionDescription = styled.div`
  ${bodyLarge};
  max-width: 600px;
  color: var(--theme-on-surface-variant);
`

const LoadingError = styled.div`
  ${bodyLarge};
  width: 100%;
  margin-top: 40px;
  margin-bottom: 48px;
`

const PermissionsGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  max-width: 600px;
  gap: 8px 16px;
  margin: 16px 0;

  @media (max-width: 600px) {
    grid-template-columns: 1fr;
  }
`

const AdminUserProfileQuery = graphql(/* GraphQL */ `
  query AdminUserProfile($userId: SbUserId!, $includePermissions: Boolean!) {
    user(id: $userId) {
      id
      ...AdminUserProfile_Permissions @include(if: $includePermissions)
    }
  }
`)

const PermissionsFragment = graphql(/* GraphQL */ `
  fragment AdminUserProfile_Permissions on SbUser {
    id
    permissions {
      id
      editPermissions
      debug
      useDevelopmentClient
      banUsers
      manageLeagues
      manageMaps
      manageMapPools
      manageMatchmaking
      manageMatchmakingTimes
      manageMatchmakingSeasons
      massDeleteMaps
      moderateChatChannels
      manageNews
      manageBugReports
      manageGameReports
      manageRestrictedNames
      manageSignupCodes
      manageLiveStreams
    }
  }
`)

const UpdatePermissionsMutation = graphql(/* GraphQL */ `
  mutation AdminUpdateUserPermissions($userId: SbUserId!, $permissions: SbPermissionsInput!) {
    userUpdatePermissions(userId: $userId, permissions: $permissions) {
      ...AdminUserProfile_Permissions
    }
  }
`)

export interface AdminPermissionsPageProps {
  user: SbUser
}

export function AdminPermissionsPage({ user }: AdminPermissionsPageProps) {
  const selfUser = useSelfUser()!
  const selfPermissions = useSelfPermissions()

  const [{ data }] = useQuery({
    query: AdminUserProfileQuery,
    variables: {
      userId: user.id,
      includePermissions: !!selfPermissions?.editPermissions,
    },
  })
  const userData = useFragment(PermissionsFragment, data?.user)

  if (!selfPermissions?.editPermissions) {
    return <LoadingError>Access denied.</LoadingError>
  }

  if (!userData?.permissions) {
    return <LoadingDotsArea />
  }

  return (
    <Root>
      <AdminSection>
        <TitleLarge>Permissions</TitleLarge>
        <PermissionsEditor
          userId={userData.id}
          permissions={userData.permissions}
          isSelf={selfUser.id === user.id}
        />
      </AdminSection>

      <AdminSection>
        <TitleLarge>Staff badge</TitleLarge>
        <StaffBadgeEditor userId={user.id} />
      </AdminSection>

      <AdminSection>
        <TitleLarge>Titles</TitleLarge>
        <TitlesEditor key={user.id} userId={user.id} created={user.created} />
      </AdminSection>
    </Root>
  )
}

const GrantedTitlesGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  max-width: 600px;
  gap: 8px 16px;
`

const EarnedTitlesList = styled.ul`
  max-width: 600px;
  margin: 0;
  padding: 0;

  display: flex;
  flex-direction: column;
  gap: 12px;

  list-style: none;
`

const EarnedTitleRow = styled.li`
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: 40px;
`

const EarnedTitleText = styled.div`
  flex-grow: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
`

const EarnedTitleName = styled.div<{ $revoked: boolean }>`
  ${bodyLarge};
  color: ${props => (props.$revoked ? 'var(--theme-on-surface-variant)' : 'var(--theme-on-surface)')};
  text-decoration: ${props => (props.$revoked ? 'line-through' : 'none')};
`

const EarnedTitleStatus = styled.div`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const GRANTED_TITLE_ID_SET: ReadonlySet<string> = new Set(GRANTED_TITLE_IDS)

function TitlesEditor({ userId, created }: { userId: SbUserId; created: number }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const formatDate = useFormat(shortTimestamp)
  const [titles, setTitles] = useState<ReadonlyArray<AdminUserTitleJson>>()
  const [savingTitleId, setSavingTitleId] = useState<string>()

  useEffect(() => {
    const abortController = new AbortController()
    dispatch(
      adminGetUserTitles(userId, {
        signal: abortController.signal,
        onSuccess: res => setTitles(res.titles),
        onError: () => snackbarController.showSnackbar('There was a problem loading the titles'),
      }),
    )
    return () => abortController.abort()
  }, [dispatch, snackbarController, userId])

  if (!titles) {
    return (
      <StaffBadgeContent>
        <LoadingDotsArea />
      </StaffBadgeContent>
    )
  }

  const titlesById = new Map(titles.map(title => [title.id, title]))
  const isHeld = (titleId: string) => {
    const title = titlesById.get(titleId)
    return !!title && title.revokedAt === undefined
  }
  // Includes granted titles this build doesn't know, so they can still be revoked.
  const otherTitles = titles.filter(title => !GRANTED_TITLE_ID_SET.has(title.id))

  const onToggle = (titleId: string) => {
    const revoking = isHeld(titleId)
    const action = revoking ? adminRevokeUserTitle : adminGrantUserTitle
    setSavingTitleId(titleId)
    dispatch(
      action(userId, titleId, {
        onSuccess: res => {
          setSavingTitleId(undefined)
          setTitles(res.titles)
          snackbarController.showSnackbar(revoking ? 'Title revoked' : 'Title granted')
        },
        onError: () => {
          setSavingTitleId(undefined)
          snackbarController.showSnackbar('There was a problem saving the title')
        },
      }),
    )
  }

  return (
    <StaffBadgeContent>
      <SectionDescription>
        Titles handed out by hand rather than earned. Granting a title doesn&apos;t change the one
        they display.
      </SectionDescription>
      <GrantedTitlesGrid>
        {GRANTED_TITLE_IDS.map(titleId => (
          <CheckBox
            key={titleId}
            checked={isHeld(titleId)}
            onChange={() => onToggle(titleId)}
            label={getTitleName(titleId, t)}
            inputProps={{ tabIndex: 0 }}
            disabled={savingTitleId !== undefined}
          />
        ))}
      </GrantedTitlesGrid>

      <SectionDescription>
        Titles they have earned. A revoked title is never earned again unless it&apos;s restored.
      </SectionDescription>
      {otherTitles.length ? (
        <EarnedTitlesList>
          {otherTitles.map(title => {
            const revoked = title.revokedAt !== undefined
            return (
              <EarnedTitleRow key={title.id}>
                <EarnedTitleText>
                  <EarnedTitleName $revoked={revoked}>
                    {getTitleName(title.id, t, created) || title.id}
                  </EarnedTitleName>
                  <EarnedTitleStatus>
                    {title.revokedAt !== undefined
                      ? `Revoked ${formatDate.format(title.revokedAt)}`
                      : `Unlocked ${formatDate.format(title.unlockedAt)}`}
                  </EarnedTitleStatus>
                </EarnedTitleText>
                <TextButton
                  label={revoked ? 'Restore' : 'Revoke'}
                  onClick={() => onToggle(title.id)}
                  disabled={savingTitleId !== undefined}
                />
              </EarnedTitleRow>
            )
          })}
        </EarnedTitlesList>
      ) : (
        <EarnedTitleStatus>No earned titles.</EarnedTitleStatus>
      )}
    </StaffBadgeContent>
  )
}

function StaffBadgeEditor({ userId }: { userId: SbUserId }) {
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const staffBadge = useAppSelector(s => !!s.users.byId.get(userId)?.staffBadge)
  const [isSaving, setIsSaving] = useState(false)

  const onChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = event.target.checked
    setIsSaving(true)

    dispatch(
      adminSetStaffBadge(userId, newValue, {
        onSuccess: () => {
          setIsSaving(false)
          snackbarController.showSnackbar(newValue ? 'Staff badge granted' : 'Staff badge removed')
        },
        onError: () => {
          setIsSaving(false)
          snackbarController.showSnackbar('There was a problem saving the staff badge')
        },
      }),
    )
  }

  return (
    <StaffBadgeContent>
      <SectionDescription>
        Marks this account as speaking for ShieldBattery — shown as a badge on their avatar.
        Independent of the permissions above.
      </SectionDescription>
      <CheckBox
        checked={staffBadge}
        onChange={onChange}
        label='Show staff badge'
        inputProps={{ tabIndex: 0 }}
        disabled={isSaving}
      />
    </StaffBadgeContent>
  )
}

function PermissionsEditor({
  userId,
  permissions,
  isSelf,
}: {
  userId: AdminUserProfile_PermissionsFragment['id']
  permissions: AdminUserProfile_PermissionsFragment['permissions']
  isSelf: boolean
}) {
  const [{ fetching }, updatePermissions] = useMutation(UpdatePermissionsMutation)
  const [errorMessage, setErrorMessage] = useState<string>()

  const { submit, bindCheckable, form } = useForm(permissions, {})

  useFormCallbacks(form, {
    onSubmit: model => {
      updatePermissions({ userId, permissions: model })
        .then(result => {
          if (result.error) {
            setErrorMessage(result.error.message)
          } else {
            setErrorMessage(undefined)
          }
        })
        .catch(err => logger.error(`Error changing permissions: ${err.stack ?? err}`))
    },
  })

  const inputProps = {
    tabIndex: 0,
  }

  return (
    <>
      {errorMessage ? <LoadingError>{errorMessage}</LoadingError> : null}
      <form noValidate={true} onSubmit={submit} data-testid='permissions-form'>
        <PermissionsGrid>
          <CheckBox
            {...bindCheckable('editPermissions')}
            label={PERMISSION_LABELS.editPermissions}
            inputProps={inputProps}
            disabled={isSelf || fetching}
          />
          <CheckBox
            {...bindCheckable('debug')}
            label={PERMISSION_LABELS.debug}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('banUsers')}
            label={PERMISSION_LABELS.banUsers}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('useDevelopmentClient')}
            label={PERMISSION_LABELS.useDevelopmentClient}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageLeagues')}
            label={PERMISSION_LABELS.manageLeagues}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageMaps')}
            label={PERMISSION_LABELS.manageMaps}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageMapPools')}
            label={PERMISSION_LABELS.manageMapPools}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageMatchmaking')}
            label={PERMISSION_LABELS.manageMatchmaking}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageMatchmakingTimes')}
            label={PERMISSION_LABELS.manageMatchmakingTimes}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageMatchmakingSeasons')}
            label={PERMISSION_LABELS.manageMatchmakingSeasons}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('massDeleteMaps')}
            label={PERMISSION_LABELS.massDeleteMaps}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('moderateChatChannels')}
            label={PERMISSION_LABELS.moderateChatChannels}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageNews')}
            label={PERMISSION_LABELS.manageNews}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageBugReports')}
            label={PERMISSION_LABELS.manageBugReports}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageGameReports')}
            label={PERMISSION_LABELS.manageGameReports}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageRestrictedNames')}
            label={PERMISSION_LABELS.manageRestrictedNames}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageSignupCodes')}
            label={PERMISSION_LABELS.manageSignupCodes}
            inputProps={inputProps}
            disabled={fetching}
          />
          <CheckBox
            {...bindCheckable('manageLiveStreams')}
            label={PERMISSION_LABELS.manageLiveStreams}
            inputProps={inputProps}
            disabled={fetching}
          />
        </PermissionsGrid>

        <TextButton
          label='Save'
          tabIndex={0}
          onClick={submit}
          disabled={fetching}
          testName='save-permissions-button'
        />
      </form>
    </>
  )
}
