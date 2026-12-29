import { useState } from 'react'
import styled from 'styled-components'
import { LadderHideJson } from '../../../common/ladder/ladder'
import { makeSeasonId, MatchmakingSeasonJson, MatchmakingType } from '../../../common/matchmaking'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { TitleMedium } from '../../styles/typography'
import { LadderVisibilityContent } from '../admin/ladder-visibility'

const Container = styled.div`
  max-width: 1152px;
  padding: 16px;
`

const USER = makeSbUserId(990021)
const CURRENT = makeSeasonId(990003)
const PREVIOUS = makeSeasonId(990002)

const SEASONS = [
  { id: CURRENT, name: 'Season 5', startDate: new Date(2026, 9, 1).getTime() },
  { id: PREVIOUS, name: 'Season 4', startDate: new Date(2026, 6, 1).getTime() },
] as MatchmakingSeasonJson[]

const INITIAL_HIDES: LadderHideJson[] = [
  {
    userId: USER,
    seasonId: CURRENT,
    matchmakingType: MatchmakingType.Match1v1,
    hiddenAt: new Date(2026, 11, 20, 18, 30).getTime(),
    reason:
      'Traded wins with their own second account over 40 games, all of them ending within two ' +
      'minutes. See https://example.com/' +
      'a'.repeat(80),
  },
  {
    userId: USER,
    seasonId: PREVIOUS,
    matchmakingType: MatchmakingType.Match2v2,
    hiddenAt: new Date(2026, 11, 21, 9, 5).getTime(),
  },
]

export function LadderVisibilityTest() {
  const [hides, setHides] = useState(INITIAL_HIDES)

  return (
    <Container>
      <TitleMedium>Editable</TitleMedium>
      <LadderVisibilityContent
        hides={hides}
        seasons={SEASONS}
        currentSeasonId={CURRENT}
        readOnly={false}
        disabled={false}
        onHide={({ seasonId, matchmakingTypes, reason }, onHidden) => {
          setHides(
            hides.concat(
              matchmakingTypes.map(matchmakingType => ({
                userId: USER,
                seasonId,
                matchmakingType,
                hiddenAt: Date.now(),
                reason,
              })),
            ),
          )
          onHidden()
        }}
        onUnhide={({ seasonId, matchmakingType }) =>
          setHides(
            hides.filter(h => h.seasonId !== seasonId || h.matchmakingType !== matchmakingType),
          )
        }
      />
      <TitleMedium>Read-only and empty</TitleMedium>
      <LadderVisibilityContent
        hides={[]}
        seasons={SEASONS}
        currentSeasonId={CURRENT}
        readOnly={true}
        disabled={false}
        onHide={() => {}}
        onUnhide={() => {}}
      />
    </Container>
  )
}
