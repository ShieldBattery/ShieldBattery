import { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { assertUnreachable } from '../../common/assert-unreachable'
import { urlPath } from '../../common/urls'
import { SbUser } from '../../common/users/sb-user'
import { TextButton } from '../material/button'
import { LinkButton } from '../material/link-button'
import { headlineMedium } from '../styles/typography'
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

const Root = styled.div`
  padding: 24px 0 24px;
`

const BackLink = styled(LinkButton)`
  display: inline-block;
  margin-left: -12px;
`

const Title = styled.h1`
  ${headlineMedium};
  margin: 8px 0 0;
`

/**
 * The header of a profile's sub-pages (Stats, Match history, Seasons, Admin): a link back to the
 * player's profile and the page's title.
 */
export function UserProfileSubPageHeader({
  user,
  subPage,
}: {
  user: SbUser
  subPage: UserProfileDetailPage
}) {
  const { t } = useTranslation()

  return (
    <Root>
      <BackLink href={urlPath`/users/${user.id}/${user.name}`}>
        <TextButton styledAs='div' label={user.name} iconStart='chevron_left' />
      </BackLink>
      <Title>{getSubPageTitle(subPage, t)}</Title>
    </Root>
  )
}
