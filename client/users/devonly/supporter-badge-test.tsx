import styled from 'styled-components'
import { makeSeasonId } from '../../../common/matchmaking'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { UserProfileJson } from '../../../common/users/user-network'
import { ReduxAction } from '../../action-types'
import { IsolatedReduxProvider } from '../../lobbies/devonly/isolated-redux'
import { useAppSelector } from '../../redux-hooks'
import { CenteredContentContainer } from '../../styles/centered-container'
import { ContainerLevel, containerStyles } from '../../styles/colors'
import { labelMedium, titleMedium } from '../../styles/typography'
import { BadgedAvatar } from '../badged-avatar'
import { UserProfilePage } from '../user-profile'
import { UserProfileOverlayContents } from '../user-profile-overlay'

const SUPPORTER = makeSbUserId(90201)
const STAFF_SUPPORTER = makeSbUserId(90202)
const LONG_NAME_SUPPORTER = makeSbUserId(90203)
const NOT_SUPPORTER = makeSbUserId(90204)
const STAFF = makeSbUserId(90205)

const USERS: SbUser[] = [
  { id: SUPPORTER, name: 'nightfall', created: Date.UTC(2021, 4, 2), supporter: true },
  {
    id: STAFF_SUPPORTER,
    name: 'Pachi',
    created: Date.UTC(2019, 0, 12),
    staffBadge: true,
    supporter: true,
  },
  {
    id: LONG_NAME_SUPPORTER,
    name: 'HeartcutterXVIIIoftheNorth',
    created: Date.UTC(2023, 9, 30),
    supporter: true,
  },
  { id: NOT_SUPPORTER, name: 'dronebro', created: Date.UTC(2022, 6, 8) },
  { id: STAFF, name: 'tec27', created: Date.UTC(2018, 2, 3), staffBadge: true },
]

const CASES: ReadonlyArray<[label: string, userId: SbUserId]> = [
  ['Supporter', SUPPORTER],
  ['Staff', STAFF],
  ['Staff and supporter', STAFF_SUPPORTER],
  ['Supporter with a long name', LONG_NAME_SUPPORTER],
  ['Not a supporter', NOT_SUPPORTER],
]

function makeProfile(userId: SbUserId): UserProfileJson {
  return {
    userId,
    ladder: {},
    seasonId: makeSeasonId(1),
    userStats: {
      userId,
      pWins: 12,
      pLosses: 9,
      tWins: 3,
      tLosses: 4,
      zWins: 0,
      zLosses: 1,
      rWins: 0,
      rLosses: 0,
      rPWins: 0,
      rPLosses: 0,
      rTWins: 0,
      rTLosses: 0,
      rZWins: 0,
      rZLosses: 0,
    },
  }
}

const SEED_ACTIONS: ReadonlyArray<ReduxAction> = [{ type: '@users/loadUsers', payload: USERS }]

const Root = styled(CenteredContentContainer)`
  padding-block: 24px 48px;
`

const Note = styled.div`
  ${labelMedium};
  margin-bottom: 16px;
  color: var(--theme-on-surface-variant);
`

const SectionTitle = styled.div`
  ${titleMedium};
  margin: 32px 0 16px;
`

const AvatarRow = styled.div`
  display: flex;
  align-items: flex-end;
  gap: 32px;
`

const SizedAvatar = styled(BadgedAvatar)<{ $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
`

/** The avatar sizes `BadgedAvatar` is used at, and where each comes from. */
const AVATAR_SIZES: ReadonlyArray<[label: string, size: number]> = [
  ['Channel user list', 32],
  ['Cozy chat / channel permissions', 40],
  ['Support thank-you card', 64],
]

const Grid = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 24px;
`

const Cell = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const CellLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

/** Stands in for the popover's surface around the overlay's contents. */
const OverlaySurface = styled.div`
  ${containerStyles(ContainerLevel.Normal)};
  border-radius: 8px;
`

/** Shows just the top of the profile page, where the header is. */
const ProfileFrame = styled.div`
  width: 720px;
  height: 172px;
  overflow: hidden;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 8px;
`

function ProfileHeader({ userId }: { userId: SbUserId }) {
  const user = useAppSelector(s => s.users.byId.get(userId))
  if (!user) {
    return null
  }

  return (
    <ProfileFrame>
      <UserProfilePage
        user={user}
        profile={makeProfile(userId)}
        matchHistory={[]}
        onTabChange={() => {}}
        isAdmin={false}
        seasons={new Map()}
      />
    </ProfileFrame>
  )
}

export function SupporterBadgeTest() {
  return (
    <IsolatedReduxProvider seedActions={SEED_ACTIONS}>
      <Root>
        <Note>
          These users only exist on this page, so the overlay's own request for their profile fails
          and it shows its load error above them.
        </Note>
        <SectionTitle>Badged avatars</SectionTitle>
        <Grid>
          {CASES.map(([label, userId]) => (
            <Cell key={userId}>
              <CellLabel>{label}</CellLabel>
              <AvatarRow>
                {AVATAR_SIZES.map(([sizeLabel, size]) => (
                  <Cell key={size}>
                    <SizedAvatar $size={size} userId={userId} />
                    <CellLabel>{sizeLabel}</CellLabel>
                  </Cell>
                ))}
                <Cell>
                  <SizedAvatar $size={64} userId={userId} forceSupporter={true} />
                  <CellLabel>Thank-you, forced</CellLabel>
                </Cell>
              </AvatarRow>
            </Cell>
          ))}
        </Grid>
        <SectionTitle>Profile overlay</SectionTitle>
        <Grid>
          {CASES.map(([label, userId]) => (
            <Cell key={userId}>
              <CellLabel>{label}</CellLabel>
              <OverlaySurface>
                <UserProfileOverlayContents userId={userId} />
              </OverlaySurface>
            </Cell>
          ))}
        </Grid>
        <SectionTitle>Profile page header</SectionTitle>
        <Grid>
          {CASES.map(([label, userId]) => (
            <Cell key={userId}>
              <CellLabel>{label}</CellLabel>
              <ProfileHeader userId={userId} />
            </Cell>
          ))}
        </Grid>
      </Root>
    </IsolatedReduxProvider>
  )
}
