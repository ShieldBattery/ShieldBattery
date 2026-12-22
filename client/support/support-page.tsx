import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getErrorStack } from '../../common/errors'
import { useSelfUser } from '../auth/auth-utils'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { elevationPlus1 } from '../material/shadows'
import { replace } from '../navigation/routing'
import { useAppDispatch } from '../redux-hooks'
import { CenteredContentContainer } from '../styles/centered-container'
import { ContainerLevel, containerStyles } from '../styles/colors'
import {
  bodyLarge,
  bodyMedium,
  displayLarge,
  displayMedium,
  displaySmall,
  titleLarge,
  titleMedium,
  titleSmall,
} from '../styles/typography'
import { getSupportStatus } from './action-creators'
import { FundingGoalBlock, useFundingGoalNow } from './funding-goal-block'
import { getFromYouCents, SupportThanks } from './funding-goal-display'
import { useFundingGoals } from './funding-goals-atoms'
import { ServerRegionMap } from './server-region-map'
import { SupportCard, SupportCardStep, SupportStatusLoad } from './support-card'
import { OTHER_SUPPORT_LINKS } from './support-links'
import { SupportPayments } from './support-payments'
import { SupportSubscriptionCard } from './support-subscription-card'
import { SupporterBadgeNotice } from './supporter-badge-notice'

/**
 * The query parameter Stripe adds when it sends someone back here from a payment method that
 * confirms on its own page (the Checkout Session's `return_url`).
 */
const RETURN_SESSION_PARAM = 'session_id'
/** How far back to look for the payment of someone returning from a payment method's own page. */
const RETURN_LOOKBACK_MS = 30 * 60 * 1000

const Root = styled(CenteredContentContainer)`
  position: relative;
`

/**
 * A tonal wash behind the top of the page, under the title and card. It fades in from the left
 * edge, since the scroller's gutter there (kept to center the content) can't be painted by its
 * children and would otherwise show as a hard seam.
 */
const Band = styled.div`
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 440px;

  background:
    radial-gradient(
      120% 90% at 0% 0%,
      rgb(from var(--theme-primary) r g b / 0.16) 0%,
      rgb(from var(--theme-primary) r g b / 0) 60%
    ),
    linear-gradient(
      180deg,
      var(--theme-container-low) 0%,
      var(--theme-container-lowest) 55%,
      rgb(from var(--theme-container-lowest) r g b / 0) 100%
    );
  mask-image: linear-gradient(90deg, transparent 0, #000 240px);
  pointer-events: none;
`

const Content = styled.div`
  position: relative;
  padding-block: 16px 40px;
  container: support-page / inline-size;
`

const Top = styled.div<{ $goalFirst: boolean }>`
  padding-top: 40px;

  display: grid;
  grid-template-columns: minmax(0, 1fr) 400px;
  grid-template-rows: auto auto 1fr;
  grid-template-areas:
    'head card'
    'showcase card'
    'rest card';
  column-gap: 48px;
  align-items: start;

  @container support-page (width < 1100px) {
    grid-template-columns: minmax(0, 1fr) 368px;
    column-gap: 32px;
  }

  @container support-page (width < 880px) {
    grid-template-columns: minmax(0, 1fr) 344px;
  }

  @container support-page (width < 720px) {
    padding-top: 24px;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto;
    /* A funding goal leads into the card, so it comes before it. */
    grid-template-areas: ${props =>
      props.$goalFirst ? `'head' 'showcase' 'card' 'rest'` : `'head' 'card' 'showcase' 'rest'`};
  }
`

const Head = styled.div`
  grid-area: head;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Title = styled.h1`
  ${displayLarge};
  margin: 0;
  color: var(--theme-on-surface);
  text-shadow: 0 2px 4px rgb(0 0 0 / 0.5);

  @container support-page (width < 1100px) {
    ${displayMedium};
  }

  @container support-page (width < 480px) {
    ${displaySmall};
  }
`

const Intro = styled.p`
  ${bodyLarge};
  max-width: 520px;
  margin: 0;
  font-size: 18px;
  line-height: 26px;
  color: var(--theme-on-surface-variant);

  @container support-page (width < 720px) {
    ${bodyLarge};
  }
`

const CardArea = styled.div`
  grid-area: card;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 16px;

  @container support-page (width < 720px) {
    margin-top: 24px;
  }
`

/** The server map, and the funding goal over the bottom of it. */
const Showcase = styled.div<{ $goalFirst: boolean }>`
  --map-max-width: 600px;

  grid-area: showcase;
  min-width: 0;
  padding-top: 32px;

  display: flex;
  flex-direction: column;

  @container support-page (width < 1100px) {
    --map-max-width: 460px;
  }

  @container support-page (width < 720px) {
    --map-max-width: 100%;
    ${props => (props.$goalFirst ? 'padding-top: 16px;' : '')}
  }
`

const RegionMap = styled(ServerRegionMap)`
  max-width: var(--map-max-width);
`

const GoalBlock = styled(FundingGoalBlock)`
  position: relative;
  max-width: 560px;
  /* Overlaps the bottom half of the map, where its dots fade out. A percentage of the column's width
   * (which the map's height follows) keeps that the same at any width. */
  margin-top: calc(min(var(--map-max-width), 100%) * -0.187);
`

const Rest = styled.div`
  grid-area: rest;
  min-width: 0;

  display: flex;
  flex-direction: column;
`

const NoPerks = styled.div`
  max-width: 560px;
  margin-top: 40px;

  display: flex;
  flex-direction: column;
  gap: 4px;
`

const NoPerksTitle = styled.h2`
  ${titleLarge};
  margin: 0;
  font-size: 22px;
  line-height: 28px;
  color: var(--theme-on-surface);
`

const NoPerksText = styled.p`
  ${bodyMedium};
  margin: 0;
  color: var(--theme-on-surface-variant);
`

const Uses = styled.section`
  margin-top: 56px;
  padding-top: 24px;
  border-top: 1px solid var(--theme-outline-variant);

  display: flex;
  flex-direction: column;
  gap: 20px;
`

const SectionTitle = styled.h2`
  ${titleMedium};
  margin: 0;
  color: var(--theme-on-surface);
`

const UsesGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 24px 32px;

  @container support-page (width < 880px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  @container support-page (width < 480px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 20px;
  }
`

const Use = styled.div`
  display: flex;
  flex-direction: column;
  gap: 6px;
`

const UseTitle = styled.h3`
  ${titleLarge};
  margin: 0;
  font-size: 20px;
  line-height: 24px;
  color: var(--theme-on-surface);
`

const UseText = styled.p`
  ${bodyMedium};
  margin: 0;
  color: var(--theme-on-surface-variant);
`

const Lower = styled.div`
  margin-top: 48px;

  display: flex;
  flex-direction: column;
  gap: 40px;
`

const OtherWays = styled.section`
  display: flex;
  flex-direction: column;
  gap: 12px;
`

const OtherWaysList = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;

  @container support-page (width < 720px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
`

const OtherWayLink = styled.a`
  ${containerStyles(ContainerLevel.Low)};
  ${elevationPlus1};

  position: relative;
  min-width: 0;
  padding: 16px;

  display: flex;
  align-items: center;
  gap: 12px;

  border-radius: 4px;

  &:link,
  &:visited,
  &:hover,
  &:active {
    color: var(--theme-on-surface);
    text-decoration: none;
  }

  &::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    transition: background-color 150ms linear;
  }

  &:hover::after {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.04);
  }

  &:active::after {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }
`

const BrandTile = styled.span`
  width: 32px;
  height: 32px;
  flex-shrink: 0;

  display: flex;
  align-items: center;
  justify-content: center;

  border-radius: 6px;
  background-color: var(--theme-grey-blue-container);
  color: var(--theme-on-surface);
  fill: currentColor;

  & > svg {
    width: 20px;
    height: 20px;
  }
`

const OtherWayName = styled.span`
  ${titleSmall};
  flex-grow: 1;
  min-width: 0;
`

const OpenIcon = styled(MaterialIcon)`
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

/**
 * Returns the card step for someone coming back from a payment method's own page: waiting for the
 * server to record what they paid.
 */
function stepForReturnFromPayment(): SupportCardStep | undefined {
  return new URLSearchParams(location.search).has(RETURN_SESSION_PARAM)
    ? { type: 'confirming', pending: { sinceMs: Date.now() - RETURN_LOOKBACK_MS } }
    : undefined
}

export function SupportPage() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()
  const selfId = selfUser?.id
  const [statusLoad, setStatusLoad] = useState<SupportStatusLoad>({ type: 'loading' })
  const [statusRequestCount, setStatusRequestCount] = useState(0)
  const [initialStep] = useState(() => (selfUser ? stepForReturnFromPayment() : undefined))
  const shownGoal = useFundingGoals()
  const goalNow = useFundingGoalNow()
  const [towardGoalId, setTowardGoalId] = useState<string>()
  const [thanks, setThanks] = useState<SupportThanks>()

  useEffect(() => {
    // The marker only means something on arrival, so it shouldn't survive a reload.
    const params = new URLSearchParams(location.search)
    if (params.has(RETURN_SESSION_PARAM)) {
      params.delete(RETURN_SESSION_PARAM)
      const search = params.toString()
      replace(`${location.pathname}${search ? `?${search}` : ''}`)
    }
  }, [])

  useEffect(() => {
    if (selfId === undefined) {
      return undefined
    }

    const abortController = new AbortController()
    dispatch(
      getSupportStatus({
        signal: abortController.signal,
        onSuccess: status => setStatusLoad({ type: 'loaded', status }),
        onError: err => {
          logger.error(`Error loading support status: ${getErrorStack(err)}`)
          // A failed refresh keeps showing what was already loaded.
          setStatusLoad(load => (load.type === 'loaded' ? load : { type: 'failed' }))
        },
      }),
    )

    return () => abortController.abort()
  }, [dispatch, selfId, statusRequestCount])

  const refreshStatus = () => {
    setStatusLoad(load => (load.type === 'failed' ? { type: 'loading' } : load))
    setStatusRequestCount(count => count + 1)
  }

  const payments = selfUser && statusLoad.type === 'loaded' ? statusLoad.status.payments : []
  const subscription =
    selfUser && statusLoad.type === 'loaded' ? statusLoad.status.subscription : undefined
  const supporterUntil =
    selfUser && statusLoad.type === 'loaded' ? statusLoad.status.supporterUntil : undefined

  // Payments can only go toward the dated goal while it runs.
  const towardGoal =
    shownGoal?.goal.kind === 'dated' && !shownGoal.ended && shownGoal.goal.id === towardGoalId
      ? shownGoal.goal
      : undefined

  return (
    <Root>
      <Band />
      <Content>
        <Top $goalFirst={!!shownGoal}>
          <Head>
            <Title>{t('support.page.title', 'Support ShieldBattery')}</Title>
            <Intro>
              {t(
                'support.page.intro',
                'ShieldBattery is built by a team of volunteers who want Brood War to be played for years to come. Your support pays for our servers and helps us keep making ShieldBattery better.',
              )}
            </Intro>
          </Head>
          <CardArea>
            {subscription ? (
              <SupportSubscriptionCard
                subscription={subscription}
                supporterUntil={supporterUntil}
                onStatusChanged={status => setStatusLoad({ type: 'loaded', status })}
              />
            ) : null}
            {!subscription && supporterUntil !== undefined ? (
              <SupporterBadgeNotice supporterUntil={supporterUntil} />
            ) : null}
            <SupportCard
              selfUser={selfUser}
              statusLoad={selfUser ? statusLoad : undefined}
              onStatusLoaded={status => setStatusLoad({ type: 'loaded', status })}
              onRefreshStatus={refreshStatus}
              initialStep={initialStep}
              towardGoal={towardGoal}
              onTowardGoalRemoved={() => setTowardGoalId(undefined)}
              onThanksChange={setThanks}
            />
          </CardArea>
          <Showcase $goalFirst={!!shownGoal}>
            <RegionMap />
            {shownGoal ? (
              <GoalBlock
                shown={shownGoal}
                now={goalNow}
                fromYouCents={getFromYouCents(shownGoal, thanks)}
                onSupportGoal={() => setTowardGoalId(shownGoal.goal.id)}
              />
            ) : null}
          </Showcase>
          <Rest>
            <NoPerks>
              <NoPerksTitle>
                {t('support.page.noPerksTitle', 'ShieldBattery stays free for everyone')}
              </NoPerksTitle>
              <NoPerksText>
                {t(
                  'support.page.noPerksText',
                  "Supporting us doesn't unlock any features. It just helps keep the lights on.",
                )}
              </NoPerksText>
            </NoPerks>
          </Rest>
        </Top>
        <Uses>
          <SectionTitle>{t('support.uses.title', 'Where your support goes')}</SectionTitle>
          <UsesGrid>
            <Use>
              <UseTitle>{t('support.uses.serversTitle', 'Servers')}</UseTitle>
              <UseText>
                {t(
                  'support.uses.serversText',
                  'Our servers cost money every month. More funding means servers in more parts of the world, less lag and faster queues.',
                )}
              </UseText>
            </Use>
            <Use>
              <UseTitle>{t('support.uses.developmentTitle', 'Development')}</UseTitle>
              <UseText>
                {t(
                  'support.uses.developmentText',
                  'Part of it goes to our full-time developer, so they can keep working on ShieldBattery.',
                )}
              </UseText>
            </Use>
            <Use>
              <UseTitle>{t('support.uses.contentTitle', 'Content')}</UseTitle>
              <UseText>
                {t(
                  'support.uses.contentText',
                  'We want to work with artists on sounds, images and video for ShieldBattery.',
                )}
              </UseText>
            </Use>
            <Use>
              <UseTitle>{t('support.uses.eventsTitle', 'Events')}</UseTitle>
              <UseText>
                {t(
                  'support.uses.eventsText',
                  'Anything left over goes toward tournaments and prize pools.',
                )}
              </UseText>
            </Use>
          </UsesGrid>
        </Uses>
        <Lower>
          {payments.length ? <SupportPayments payments={payments} /> : null}
          <OtherWays>
            <SectionTitle>{t('support.otherWays.title', 'Other ways to support')}</SectionTitle>
            <OtherWaysList>
              {OTHER_SUPPORT_LINKS.map(({ name, url, Icon }) => (
                <OtherWayLink key={name} href={url} target='_blank' rel='noopener noreferrer'>
                  <BrandTile>
                    <Icon />
                  </BrandTile>
                  <OtherWayName>{name}</OtherWayName>
                  <OpenIcon icon='open_in_new' size={20} />
                </OtherWayLink>
              ))}
            </OtherWaysList>
          </OtherWays>
        </Lower>
      </Content>
    </Root>
  )
}
