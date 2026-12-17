import { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { assertUnreachable } from '../../common/assert-unreachable'
import { RaceChar } from '../../common/races'
import { urlPath } from '../../common/urls'
import { SbUser } from '../../common/users/sb-user'
import { MaterialIcon } from '../icons/material/material-icon'
import { EllipsizedText } from '../material/ellipsized-text'
import { LinkButton } from '../material/link-button'
import { getRaceTheme } from '../styles/colors'
import {
  bodyMedium,
  headlineLarge,
  headlineMedium,
  labelLarge,
  singleLine,
} from '../styles/typography'
import { PROFILE_MOBILE_INSET, PROFILE_WIDE_INSET } from './profile-layout'
import { UserProfileSubPage } from './user-profile-sub-page'

/** A profile page other than the summary, which shows the hero instead of this header. */
export type UserProfileDetailPage = Exclude<UserProfileSubPage, UserProfileSubPage.Summary>

function getSubPageTitle(subPage: UserProfileDetailPage, t: TFunction): string {
  switch (subPage) {
    case UserProfileSubPage.Stats:
      return t('users.profile.subPages.stats', 'Stats')
    case UserProfileSubPage.MatchHistory:
      return t('users.profile.subPages.matchHistory', 'Match history')
    case UserProfileSubPage.Seasons:
      return t('users.profile.subPages.seasons', 'Seasons')
    case UserProfileSubPage.Admin:
      return t('users.profile.subPages.admin', 'Admin')
    default:
      return assertUnreachable(subPage)
  }
}

const Root = styled.div<{ $race: RaceChar | undefined; $mobile: boolean }>`
  width: 100%;
  padding: ${props =>
    props.$mobile ? `8px ${PROFILE_MOBILE_INSET} 20px` : `12px ${PROFILE_WIDE_INSET} 20px`};

  background-color: ${props => getRaceTheme(props.$race).hero};
  color: var(--theme-on-surface);
`

const BackLink = styled(LinkButton)<{ $race: RaceChar | undefined }>`
  ${labelLarge};
  height: 40px;
  margin-left: -6px;
  padding-right: 6px;

  display: inline-flex;
  align-items: center;
  gap: 2px;

  &:link,
  &:visited,
  &:hover,
  &:active {
    color: ${props => getRaceTheme(props.$race).light};
  }

  &:hover > span,
  &:focus-visible > span {
    text-decoration: underline;
  }
`

/**
 * The avatar beside the name, followed by the name and page title. When the sibling page links
 * don't fit beside it, they wrap to their own line, where `space-between` puts them at the start.
 */
const IdentityRow = styled.div<{ $mobile: boolean }>`
  margin-top: ${props => (props.$mobile ? 4 : 8)}px;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
`

const Identity = styled.div<{ $mobile: boolean }>`
  flex: 0 1 auto;
  min-width: 0;

  display: flex;
  align-items: center;
  gap: ${props => (props.$mobile ? 12 : 16)}px;
`

const Avatar = styled.div<{ $race: RaceChar | undefined; $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;

  display: flex;
  align-items: center;
  justify-content: center;

  background-color: ${props => getRaceTheme(props.$race).avatar};
  border-radius: 50%;
  color: ${props => getRaceTheme(props.$race).light};
`

const AvatarImage = styled.img`
  display: block;
  width: 100%;
  height: 100%;

  border-radius: 50%;
  object-fit: cover;
`

const DesktopHeading = styled.h1`
  min-width: 0;
  margin: 0;

  display: flex;
  align-items: baseline;
  gap: 12px;
`

const MobileHeading = styled.h1`
  min-width: 0;
  margin: 0;
`

const nameStyle = css`
  ${headlineLarge};
  display: block;
  flex: 0 1 auto;
  min-width: 0;
  font-weight: 700;
`

const DesktopName = styled(EllipsizedText)`
  ${nameStyle};
  font-size: 40px;
  line-height: 44px;
  letter-spacing: -0.4px;
`

const MobileName = styled(EllipsizedText)`
  ${nameStyle};
  font-size: 24px;
  line-height: 28px;
`

const Separator = styled.span`
  ${headlineMedium};
  flex-shrink: 0;
  font-size: 28px;
  font-weight: 400;
  line-height: 32px;
  color: var(--theme-grey-blue);
`

const DesktopTitle = styled.span`
  ${headlineMedium};
  /* A long name is cut instead, since the page title is short and says where you are. */
  flex-shrink: 0;
  font-size: 28px;
  line-height: 32px;
  white-space: nowrap;
`

const MobileTitle = styled.span<{ $race: RaceChar | undefined }>`
  ${bodyMedium};
  ${singleLine};
  display: block;
  color: ${props => getRaceTheme(props.$race).light};
`

const SiblingNav = styled.nav<{ $mobile: boolean }>`
  flex-shrink: 0;
  margin-left: ${props => (props.$mobile ? -12 : 0)}px;

  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

const SiblingLink = styled(LinkButton)<{ $race: RaceChar | undefined; $active: boolean }>`
  ${labelLarge};
  height: 32px;
  padding: 0 12px;

  display: inline-flex;
  align-items: center;

  border-radius: 8px;
  white-space: nowrap;

  &:link,
  &:visited,
  &:hover,
  &:active {
    color: ${props =>
      props.$active ? 'var(--theme-on-surface)' : getRaceTheme(props.$race).light};
  }

  background-color: ${props =>
    props.$active ? 'rgb(from var(--theme-on-surface) r g b / 0.12)' : 'transparent'};

  &:hover {
    background-color: rgb(
      from var(--theme-on-surface) r g b / ${props => (props.$active ? 0.16 : 0.08)}
    );
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: 2px;
  }
`

const MobileNavRow = styled.div`
  margin-top: 16px;
`

/**
 * The header of a profile's sub-pages (Match history, Stats, Seasons, Admin): a band in the colour
 * of the player's main race, like a slim strip of the Summary page's hero. It holds a link back to
 * the profile, the player and the page's title, and links to the other sub-pages.
 */
export function UserProfileSubPageHeader({
  user,
  race,
  subPage,
  showAdmin,
  mobile,
}: {
  user: SbUser
  /** The player's main race, or `undefined` for a player with no games. */
  race: RaceChar | undefined
  subPage: UserProfileDetailPage
  /** Whether the viewer may open the Admin page, which adds it to the sibling links. */
  showAdmin: boolean
  mobile: boolean
}) {
  const { t } = useTranslation()
  const title = getSubPageTitle(subPage, t)

  const siblings: UserProfileDetailPage[] = [
    UserProfileSubPage.MatchHistory,
    UserProfileSubPage.Stats,
    UserProfileSubPage.Seasons,
  ]
  if (showAdmin) {
    siblings.push(UserProfileSubPage.Admin)
  }
  const nav = (
    <SiblingNav $mobile={mobile} aria-label={t('users.profile.subPages.label', 'Profile pages')}>
      {siblings.map(page => (
        <SiblingLink
          key={page}
          href={urlPath`/users/${user.id}/${user.name}/${page}`}
          aria-current={page === subPage ? 'page' : undefined}
          $race={race}
          $active={page === subPage}>
          {getSubPageTitle(page, t)}
        </SiblingLink>
      ))}
    </SiblingNav>
  )

  const avatarSize = mobile ? 40 : 56
  return (
    <Root $race={race} $mobile={mobile}>
      <BackLink href={urlPath`/users/${user.id}/${user.name}`} $race={race}>
        <MaterialIcon icon='chevron_left' size={20} />
        <span>{t('users.profile.subPages.backToProfile', 'Profile')}</span>
      </BackLink>
      <IdentityRow $mobile={mobile}>
        <Identity $mobile={mobile}>
          <Avatar $race={race} $size={avatarSize}>
            {user.avatarUrl ? (
              <AvatarImage src={user.avatarUrl} alt='' />
            ) : (
              <MaterialIcon icon='person' size={Math.round(avatarSize * 0.62)} />
            )}
          </Avatar>
          {mobile ? (
            <MobileHeading>
              <MobileName text={user.name} />
              <MobileTitle $race={race}>{title}</MobileTitle>
            </MobileHeading>
          ) : (
            <DesktopHeading>
              <DesktopName text={user.name} />
              <Separator aria-hidden={true}>/</Separator>
              <DesktopTitle>{title}</DesktopTitle>
            </DesktopHeading>
          )}
        </Identity>
        {mobile ? null : nav}
      </IdentityRow>
      {mobile ? <MobileNavRow>{nav}</MobileNavRow> : null}
    </Root>
  )
}
