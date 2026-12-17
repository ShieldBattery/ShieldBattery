import { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { bodyMedium, titleLarge } from '../styles/typography'
import { LivePill, TwitchMark, UptimePill } from '../twitch/live-indicators'
import { ProfileSectionHeader } from './profile-section-header'

/** The parts of a live stream the profile's Live section shows. */
export interface ProfileLiveStream {
  twitchLogin: string
  title: string
  viewerCount: number
  startedAt: string
  thumbnailUrl: string
}

/** What the Live section needs to know about the service a stream is broadcast on. */
interface LiveStreamProvider {
  getHeading: (t: TFunction) => string
  /** The service's small brand mark, shown in a corner of the thumbnail. */
  Mark: React.ComponentType
  getUrl: (stream: ProfileLiveStream) => string
  /** The stream's address as it is written out next to the viewer count. */
  getDisplayUrl: (stream: ProfileLiveStream) => string
}

const TWITCH_PROVIDER: LiveStreamProvider = {
  getHeading: t => t('users.profile.live.twitchHeading', 'Live on Twitch'),
  Mark: TwitchMark,
  getUrl: stream => `https://twitch.tv/${stream.twitchLogin}`,
  getDisplayUrl: stream => `twitch.tv/${stream.twitchLogin}`,
}

/** Returns the service `stream` is broadcast on. */
function getLiveStreamProvider(stream: ProfileLiveStream): LiveStreamProvider {
  return TWITCH_PROVIDER
}

const Entry = styled.a<{ $mobile: boolean }>`
  margin-top: ${props => (props.$mobile ? 16 : 20)}px;

  display: ${props => (props.$mobile ? 'block' : 'flex')};
  align-items: flex-start;
  gap: 24px;

  color: inherit;
  text-decoration: none;

  &:link,
  &:visited {
    color: inherit;
  }

  &:hover,
  &:focus-visible {
    text-decoration: none;
    outline: none;
  }
`

const Thumb = styled.div<{ $mobile: boolean }>`
  position: relative;
  flex-shrink: 0;
  ${props =>
    props.$mobile
      ? css`
          width: 100%;
          aspect-ratio: 16 / 9;
        `
      : css`
          width: 320px;
          height: 180px;
        `};

  border-radius: 6px;
  overflow: hidden;

  ${Entry}:hover &,
  ${Entry}:focus-visible & {
    outline: 2px solid var(--theme-live);
    outline-offset: 2px;
  }
`

const ThumbImage = styled.img`
  display: block;
  width: 100%;
  height: 100%;

  object-fit: cover;
  background-color: var(--theme-container-highest);
`

const Corner = styled.div<{ $top?: boolean; $right?: boolean }>`
  position: absolute;
  ${props => (props.$top ? 'top' : 'bottom')}: 8px;
  ${props => (props.$right ? 'right' : 'left')}: 8px;

  display: flex;
`

const Text = styled.div<{ $mobile: boolean }>`
  min-width: 0;
  ${props =>
    props.$mobile
      ? css`
          margin-top: 12px;
        `
      : css`
          max-width: 560px;
          padding-top: 4px;
        `};
`

const Title = styled.div`
  ${titleLarge};
  font-size: 22px;
  line-height: 28px;

  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
`

const Meta = styled.div<{ $mobile: boolean }>`
  ${bodyMedium};
  margin-top: ${props => (props.$mobile ? 4 : 8)}px;

  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
`

/** The profile section shown while the player is streaming: the stream, as one link to it. */
export function ProfileLiveSection({
  stream,
  mobile,
}: {
  stream: ProfileLiveStream
  mobile: boolean
}) {
  const { t } = useTranslation()
  const provider = getLiveStreamProvider(stream)

  return (
    <section>
      <ProfileSectionHeader title={provider.getHeading(t)} mobile={mobile} />
      <Entry $mobile={mobile} href={provider.getUrl(stream)} target='_blank' rel='noopener'>
        <Thumb $mobile={mobile}>
          <ThumbImage src={stream.thumbnailUrl} alt='' loading='lazy' />
          <Corner $top={true}>
            <LivePill />
          </Corner>
          <Corner>
            <UptimePill startedAt={stream.startedAt} />
          </Corner>
          <Corner $right={true}>
            <provider.Mark />
          </Corner>
        </Thumb>
        <Text $mobile={mobile}>
          <Title>{stream.title}</Title>
          <Meta $mobile={mobile}>
            {t('twitch.liveStreams.viewers', '{{count}} watching', { count: stream.viewerCount })}
            {' \u00B7 '}
            {provider.getDisplayUrl(stream)}
          </Meta>
        </Text>
      </Entry>
    </section>
  )
}
