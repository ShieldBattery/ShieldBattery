import { Immutable } from 'immer'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { GameRecordJson } from '../../common/games/games'
import { urlPath } from '../../common/urls'
import { SbUser } from '../../common/users/sb-user'
import { navigateToGameResults } from '../games/action-creators'
import { GameListEntry } from '../games/game-list-entry'
import { SpoilerFreeChip, useSpoilerFree } from '../games/spoiler-free'
import { ProfileSectionHeader, ProfileSectionLink } from './profile-section-header'
import { UserProfileSubPage } from './user-profile-sub-page'

const HeaderControls = styled.div<{ $mobile: boolean }>`
  display: flex;
  align-items: center;
  gap: ${props => (props.$mobile ? 12 : 16)}px;
`

/** Establishes the container the shared game row adapts its layout to. */
const Rows = styled.div<{ $mobile: boolean }>`
  margin-top: ${props => (props.$mobile ? 8 : 12)}px;
  container: game-list-rows / inline-size;
`

const Divider = styled.div`
  height: 1px;
  margin: 4px 0;
  background-color: rgb(from var(--theme-outline-variant) r g b / 0.5);
`

/**
 * The profile section listing the player's most recent games. Renders nothing for a player with no
 * games.
 */
export function ProfileLatestGames({
  user,
  games,
  mobile,
}: {
  user: SbUser
  games: Immutable<GameRecordJson[]>
  mobile: boolean
}) {
  const { t } = useTranslation()
  const [spoilerFree, setSpoilerFree] = useSpoilerFree()

  if (!games.length) {
    return null
  }

  return (
    <section>
      <ProfileSectionHeader title={t('users.profile.latestGames', 'Latest games')} mobile={mobile}>
        <HeaderControls $mobile={mobile}>
          <SpoilerFreeChip spoilerFree={spoilerFree} setSpoilerFree={setSpoilerFree} />
          <ProfileSectionLink
            label={
              mobile
                ? t('users.profile.viewAll', 'View all')
                : t('users.profile.viewAllGames', 'View all games')
            }
            href={urlPath`/users/${user.id}/${user.name}/${UserProfileSubPage.MatchHistory}`}
          />
        </HeaderControls>
      </ProfileSectionHeader>
      <Rows $mobile={mobile}>
        {games.map((game, i) => (
          <React.Fragment key={game.id}>
            {i > 0 ? <Divider /> : null}
            <GameListEntry
              game={game}
              forUserId={user.id}
              showResult={true}
              spoilerFree={spoilerFree}
              onClick={gameId => navigateToGameResults(gameId)}
            />
          </React.Fragment>
        ))}
      </Rows>
    </section>
  )
}
