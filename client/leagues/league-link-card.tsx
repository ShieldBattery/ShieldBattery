import { ReactNode, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { GetLeagueByIdResponse, LeagueId, LeagueJson } from '../../common/leagues/leagues'
import { matchmakingTypeToLabel } from '../../common/matchmaking'
import { decodePrettyId, encodePrettyId, isPrettyId } from '../../common/pretty-id'
import { apiUrl } from '../../common/urls'
import { dispatch as globalDispatch } from '../dispatch-registry'
import { longTimestamp, narrowDuration } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import {
  BackdropCard,
  BackdropCardHeader,
  BackdropCardLoading,
  BackdropCardMeta,
  BackdropCardMetaKeyText,
  BackdropCardMetaText,
  BackdropCardTitle,
  backdropTextShadow,
  getBackdropCardHeight,
  TooltipText,
} from '../messaging/backdrop-card'
import { shieldBatteryPathFromLink } from '../navigation/external-link'
import { fetchJson } from '../network/fetch'
import { isFetchError } from '../network/fetch-errors'
import { useAppSelector } from '../redux-hooks'
import { titleMedium } from '../styles/typography'
import { navigateToLeague } from './action-creators'
import { ALL_DETAILS_SUB_PAGES, DetailsSubPage } from './details-sub-page'
import { LeagueBadge } from './league-badge'
import { useLocalizedLeague } from './use-localized-league'

/** The league a chat message link points at, and the page of it the link names (if any). */
export interface LeagueLinkTarget {
  leagueId: LeagueId
  subPage: DetailsSubPage | undefined
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Returns the league a league page path points at, or undefined if the path isn't one.
 *
 * A league path is `/leagues/<routeId>`, optionally followed by a name slug (which is ignored: the
 * route id alone names the league) and then a page of the league. A trailing slash is allowed, but
 * an empty segment anywhere else, or any segment past the page, makes the path not a league path.
 * A page that isn't one of the league's own pages (e.g. a misspelling) still names the league, and
 * the target then has no page, so it opens the league's default page. The route id must be the
 * canonical encoding of a UUID: anything else (including the admin area's `/leagues/admin/...`)
 * can't name a league.
 */
export function leagueFromPath(pathname: string): LeagueLinkTarget | undefined {
  const segments = pathname.split('/').slice(1)
  if (segments.at(-1) === '') {
    segments.pop()
  }
  if (
    segments.length < 2 ||
    segments.length > 4 ||
    segments[0] !== 'leagues' ||
    segments.some(segment => segment.length === 0)
  ) {
    return undefined
  }

  const routeId = segments[1]
  // Checked before decoding, which throws on a segment of the wrong length.
  if (!isPrettyId(routeId)) {
    return undefined
  }
  const leagueId = decodePrettyId(routeId)
  // A pretty id's last character carries only 2 significant bits, so several spellings decode to the
  // same UUID; only the one the app itself produces counts.
  if (!UUID_PATTERN.test(leagueId) || encodePrettyId(leagueId) !== routeId) {
    return undefined
  }

  const subPage = ALL_DETAILS_SUB_PAGES.includes(segments[3] as DetailsSubPage)
    ? (segments[3] as DetailsSubPage)
    : undefined
  return { leagueId: leagueId as LeagueId, subPage }
}

/**
 * Returns the league a chat message link points at, or undefined if the link isn't a ShieldBattery
 * league link (an external URL, or a ShieldBattery URL for something other than a league).
 */
export function leagueFromMessageLink(href: string): LeagueLinkTarget | undefined {
  const pathname = shieldBatteryPathFromLink(href)
  return pathname !== undefined ? leagueFromPath(pathname) : undefined
}

/**
 * Why a league link card has nothing to show: the league doesn't exist or isn't announced yet, or it
 * couldn't be loaded right now.
 */
type LeagueLinkFailure = 'notFound' | 'error'

/**
 * Fetches for league link cards that are in flight, plus leagues known not to be visible. Loaded
 * leagues aren't kept here: they land in the Redux store, which every card reads from first.
 */
const leagueLinkFetches = new Map<LeagueId, Promise<LeagueLinkFailure | undefined>>()

export function resetLeagueLinkFetchesForTesting() {
  leagueLinkFetches.clear()
}

/**
 * Loads a league into the Redux store for a league link card, resolving to why it couldn't be, or
 * undefined once it has been. Every card for the same league shares one fetch. A 404 stays cached
 * for the session: a league that doesn't exist or isn't announced yet is treated as one that won't
 * appear while the client stays open. Any other failure is evicted so a later card retries.
 */
export function loadLeagueForLink(leagueId: LeagueId): Promise<LeagueLinkFailure | undefined> {
  const existing = leagueLinkFetches.get(leagueId)
  if (existing) {
    return existing
  }

  const promise = fetchJson<GetLeagueByIdResponse>(apiUrl`leagues/${leagueId}/`).then(
    (payload): LeagueLinkFailure | undefined => {
      leagueLinkFetches.delete(leagueId)
      globalDispatch({ type: '@leagues/get', payload })
      return undefined
    },
    (err): LeagueLinkFailure => {
      if (isFetchError(err) && err.status === 404) {
        return 'notFound'
      }
      leagueLinkFetches.delete(leagueId)
      return 'error'
    },
  )
  leagueLinkFetches.set(leagueId, promise)
  return promise
}

const BODY_HEIGHT = 48

const BodyRoot = styled.div`
  height: ${BODY_HEIGHT}px;
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 12px;
`

const CardBadge = styled(LeagueBadge)`
  width: ${BODY_HEIGHT}px;
  height: ${BODY_HEIGHT}px;
  flex-shrink: 0;
`

const NameText = styled(TooltipText)`
  ${titleMedium};
  ${backdropTextShadow};
  min-width: 0;
  color: var(--theme-on-surface);
`

/**
 * The card's header: a plain title, then the league's matchmaking type and where it stands in time.
 * A league that hasn't started shows when it does, a running one when it ends, and an ended one how
 * long ago it did, each with the exact time in a tooltip. Status is worked out from `now`, so it's
 * only as current as that.
 */
function LeagueCardHeader({ league, now }: { league: ReadonlyDeep<LeagueJson>; now: number }) {
  const { t } = useTranslation()
  const narrowDurationFormat = useFormat(narrowDuration)
  const longTimestampFormat = useFormat(longTimestamp)

  let status: ReactNode
  if (now < league.startAt) {
    status = (
      <>
        <BackdropCardMetaText
          text={' · ' + t('leagues.list.acceptingSignups', 'Accepting signups')}
        />
        <BackdropCardMetaText
          text={
            ' · ' +
            t('leagues.list.starts', {
              defaultValue: 'Starts {{startDate}}',
              startDate: narrowDurationFormat.format(league.startAt, now),
            })
          }
          tooltip={longTimestampFormat.format(league.startAt)}
        />
      </>
    )
  } else if (now < league.endAt) {
    status = (
      <>
        <BackdropCardMetaText text={' · ' + t('leagues.list.runningNow', 'Running now!')} />
        <BackdropCardMetaText
          text={
            ' · ' +
            t('leagues.list.ends', {
              defaultValue: 'Ends {{endDate}}',
              endDate: narrowDurationFormat.format(league.endAt, now),
            })
          }
          tooltip={longTimestampFormat.format(league.endAt)}
        />
      </>
    )
  } else {
    status = (
      <BackdropCardMetaText
        text={
          ' · ' +
          t('leagues.linkCard.ended', {
            defaultValue: 'Ended {{endDate}}',
            endDate: narrowDurationFormat.format(league.endAt, now),
          })
        }
        tooltip={longTimestampFormat.format(league.endAt)}
      />
    )
  }

  return (
    <BackdropCardHeader>
      <BackdropCardTitle text={t('leagues.linkCard.title', 'League')} />
      <BackdropCardMeta>
        <BackdropCardMetaKeyText text={matchmakingTypeToLabel(league.matchmakingType, t)} />
        {status}
      </BackdropCardMeta>
    </BackdropCardHeader>
  )
}

/**
 * The presentational part of {@link LeagueLinkCard}: renders a league over its image (when it has
 * one) without fetching anything itself, so it can be driven directly (e.g. from a devonly test
 * page). Renders a loading placeholder of the loaded card's height while `league` is undefined, so
 * the message it's attached to never grows once the league arrives.
 */
export function LeagueLinkCardContent({
  league,
  now,
  onClick,
}: {
  league: ReadonlyDeep<LeagueJson> | undefined
  /** The time the league's status is judged against, in unix ms. */
  now: number
  /** Opens the league's page. */
  onClick: () => void
}) {
  const { t } = useTranslation()
  const localized = useLocalizedLeague(league ?? { name: '' })
  const height = getBackdropCardHeight(BODY_HEIGHT)

  if (!league) {
    return <BackdropCardLoading $height={height} aria-hidden={true} />
  }

  return (
    <BackdropCard
      imageUrl={league.imagePath}
      height={height}
      onClick={onClick}
      actionLabel={t('leagues.linkCard.view', 'View league')}
      testName='league-link-card-view-button'>
      <LeagueCardHeader league={league} now={now} />
      <BodyRoot>
        <CardBadge leagueName={localized.name} badgeUrl={league.badgePath} />
        <NameText text={localized.name} />
      </BodyRoot>
    </BackdropCard>
  )
}

/**
 * A card for a league page link posted in chat, the whole of which opens the league (on the page the
 * link names). A league already in the store is shown as it is, with no fetch: one link can render
 * in many messages at once, so the card only loads what the store is missing (see
 * {@link loadLeagueForLink}). The card is about the league itself, so it shows nothing about the
 * viewer's relationship to it.
 *
 * The league's status is judged against the time the card mounted and isn't kept up to date.
 *
 * A league that doesn't exist, isn't announced yet, or can't be loaded renders nothing: the inline
 * link in the message text still works, and shrinking away is safe (only growth breaks the message
 * list's autoscroll). A failed load holds for as long as the card stays mounted, even if the league
 * later lands in the store through another surface, since growing back into a full card would break
 * that autoscroll. A remount retries, apart from a 404, which stays cached.
 */
export function LeagueLinkCard({ target }: { target: LeagueLinkTarget }) {
  const { leagueId, subPage } = target
  const league = useAppSelector(s => s.leagues.byId.get(leagueId))
  const [now] = useState(() => Date.now())
  const hasLeague = league !== undefined
  // How this card's own fetch ended, for the league it was made for.
  const [settled, setSettled] = useState<{
    leagueId: LeagueId
    failure: LeagueLinkFailure | undefined
  }>()

  useEffect(() => {
    if (hasLeague) {
      return undefined
    }

    // The fetch is shared across every card showing this league, so it can't be aborted just because
    // this card goes away -- only ignore a result that arrives after that happens.
    let canceled = false
    loadLeagueForLink(leagueId)
      .then(failure => {
        if (!canceled) {
          setSettled({ leagueId, failure })
        }
      })
      .catch(swallowNonBuiltins)

    return () => {
      canceled = true
    }
  }, [leagueId, hasLeague])

  if (settled?.leagueId === leagueId && settled.failure) {
    return null
  }

  return (
    <LeagueLinkCardContent
      league={league}
      now={now}
      onClick={() => navigateToLeague(leagueId, league, subPage)}
    />
  )
}
