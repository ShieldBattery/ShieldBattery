import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { SbUser } from '../../common/users/sb-user'
import { ProfileChannel } from '../../common/users/user-network'
import { ChannelBadge } from '../chat/channel-badge'
import { ChannelBanner, ChannelBannerPlaceholderImage } from '../chat/channel-banner'
import {
  ChannelActions,
  ChannelBannerAndBadge,
  ChannelCardBadge,
  ChannelCardIndicator,
  ChannelCardRoot,
  ChannelDescription,
  ChannelName,
  ChannelUserCount,
} from '../chat/channel-info-card'
import { urlForChannel } from '../chat/channel-url'
import { useResizeObserver } from '../dom/dimension-hooks'
import { MaterialIcon } from '../icons/material/material-icon'
import { LinkButton } from '../material/link-button'
import { Tooltip } from '../material/tooltip'
import { useAppDispatch } from '../redux-hooks'
import { FlexSpacer } from '../styles/flex-spacer'
import { getUserChannels } from './action-creators'
import { ProfileSectionHeader } from './profile-section-header'

const Cards = styled.div<{ $mobile: boolean }>`
  margin-top: ${props => (props.$mobile ? 16 : 24)}px;

  display: grid;
  grid-template-columns: repeat(${props => (props.$mobile ? 1 : 3)}, minmax(0, 1fr));
  gap: ${props => (props.$mobile ? 16 : 24)}px;
`

const CardLink = styled(LinkButton)`
  min-width: 0;
  border-radius: 4px;

  display: flex;

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: 2px;
  }
`

const Card = styled(ChannelCardRoot)`
  width: 100%;
`

const NameTooltip = styled(Tooltip)`
  display: block;
  min-width: 0;
`

const Name = styled(ChannelName)`
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
`

/** The actions row without its button, so its padding matches on every side. */
const Footer = styled(ChannelActions)`
  padding-bottom: 16px;
`

const OwnerIndicator = styled(ChannelCardIndicator)`
  color: var(--color-amber80);
`

/**
 * The profile section showing the public channels a player owns. Renders nothing while loading, if
 * the request fails, and for a player who owns none.
 */
export function ProfileChannels({ user, mobile }: { user: SbUser; mobile: boolean }) {
  const dispatch = useAppDispatch()
  const [channels, setChannels] = useState<ProfileChannel[]>([])

  useEffect(() => {
    const abortController = new AbortController()
    dispatch(
      getUserChannels(user.id, {
        signal: abortController.signal,
        onSuccess: data => setChannels(data.channels),
        // The section is left out rather than showing an error: it is secondary to the profile.
        onError: () => setChannels([]),
      }),
    )
    return () => {
      abortController.abort()
    }
  }, [dispatch, user.id])

  return <ProfileChannelsView channels={channels} mobile={mobile} />
}

export function ProfileChannelsView({
  channels,
  mobile,
}: {
  channels: ReadonlyArray<ProfileChannel>
  mobile: boolean
}) {
  const { t } = useTranslation()
  if (!channels.length) {
    return null
  }

  return (
    <section>
      <ProfileSectionHeader title={t('users.profile.channels', 'Channels')} mobile={mobile} />
      <Cards $mobile={mobile}>
        {channels.map(c => (
          <ProfileChannelCard key={c.id} channel={c} />
        ))}
      </Cards>
    </section>
  )
}

function ProfileChannelCard({ channel }: { channel: ProfileChannel }) {
  const { t } = useTranslation()

  return (
    <CardLink href={urlForChannel(channel.id, channel.name)} aria-label={channel.name}>
      <Card>
        <ChannelBannerAndBadge>
          {channel.bannerPath ? (
            <ChannelBanner src={channel.bannerPath} />
          ) : (
            <ChannelBannerPlaceholderImage />
          )}
          <ChannelCardBadge>
            <ChannelBadge src={channel.badgePath} channelName={channel.name} />
          </ChannelCardBadge>
        </ChannelBannerAndBadge>
        <CardName name={channel.name} />
        <ChannelUserCount count={channel.userCount} />
        <ChannelDescription description={channel.description} />
        <FlexSpacer />
        <Footer>
          <OwnerIndicator>
            <MaterialIcon icon='crown' size={18} />
            <span>{t('users.profile.channelOwner', 'Owner')}</span>
          </OwnerIndicator>
        </Footer>
      </Card>
    </CardLink>
  )
}

/** A channel name cut to one line, with a tooltip holding the full name when it is cut off. */
function CardName({ name }: { name: string }) {
  const [ref, entry] = useResizeObserver<HTMLDivElement>()
  const target = entry?.target as HTMLElement | undefined
  const isTruncated = target ? target.scrollWidth > target.clientWidth : false

  // The card link is the tab stop, and its accessible name holds the full name.
  return (
    <NameTooltip text={name} disabled={!isTruncated} tabIndex={-1}>
      <Name ref={ref}>{name}</Name>
    </NameTooltip>
  )
}
