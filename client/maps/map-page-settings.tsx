import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { CombinedError } from 'urql'
import { useHasAnyPermission } from '../admin/admin-permissions'
import { FragmentType, graphql, useFragment } from '../gql'
import { MapKind } from '../gql/graphql'
import { SectionLabel } from '../lobbies/room/room-parts'
import { Card } from '../material/card'
import { CheckBox } from '../material/check-box'
import { SegmentedButtonGroup } from '../material/segmented-button'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { bodyMedium } from '../styles/typography'
import {
  errorCode,
  ownerErrorText,
  setKindErrorText,
  useIsActiveMapOwner,
  useSetMapFilesLocked,
  useSetMapKind,
} from './map-owner-actions'

export const MapPageSettings_FamilyFragment = graphql(/* GraphQL */ `
  fragment MapPageSettings_FamilyFragment on MapFamily {
    id
    filesLocked
    current {
      id
      kind
    }
    owner {
      id
    }
  }
`)

const SettingsCard = styled(Card)`
  padding: 16px;

  display: flex;
  flex-direction: column;
  gap: 8px;
`

const SettingsLabel = styled(SectionLabel)`
  /** Lines the text up with the checkbox's box, which is inset within the checkbox. */
  padding: 0 0 0 2px;
`

const KindSettingRoot = styled.div`
  padding-inline-start: 2px;

  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
`

const KindLabel = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface);
`

/**
 * What a map's owner and staff can set about the map as a whole: whether it's melee or UMS, and,
 * for a map with an owner, whether other users can add versions. Nobody else sees the card.
 */
export function MapSettingsCard({
  family: familyRef,
}: {
  family: FragmentType<typeof MapPageSettings_FamilyFragment>
}) {
  const { t } = useTranslation()
  const family = useFragment(MapPageSettings_FamilyFragment, familyRef)
  const canManageMaps = useHasAnyPermission('manageMaps')
  const isOwner = useIsActiveMapOwner(family.owner?.id)
  if (!canManageMaps && !isOwner) {
    return null
  }

  return (
    <SettingsCard>
      <SettingsLabel>{t('maps.owner.settingsTitle', 'Settings')}</SettingsLabel>
      <KindSetting familyId={family.id} kind={family.current.kind} />
      {family.owner ? <FilesLockSetting familyId={family.id} locked={family.filesLocked} /> : null}
    </SettingsCard>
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
  )
}
