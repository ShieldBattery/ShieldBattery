import * as React from 'react'
import styled from 'styled-components'
import { bodyMedium, titleMedium } from '../styles/typography'

const Container = styled.div<{ $read: boolean }>`
  position: relative;
  padding: 16px 0;

  background-color: ${props => (props.$read ? 'transparent' : 'var(--theme-container-low)')};
`

const IconTextContainer = styled.div`
  display: flex;
  flex-direction: row;
`

const IconContainer = styled.div`
  width: 36px;
  height: auto;
  margin-left: 16px;
  flex-grow: 0;
  flex-shrink: 0;
`

const TextContainer = styled.div`
  margin-left: 16px;
  margin-right: 16px;

  ${bodyMedium};
  flex-grow: 1;
`

const ActionsContainer = styled.div`
  display: flex;
  flex-direction: row;
  justify-content: flex-end;
  margin-top: 16px;

  button {
    margin: 0;
  }
`

const Divider = styled.div`
  height: 1px;
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: 0;
  background-color: var(--theme-outline-variant);
`

const DetailRoot = styled.div`
  margin-top: 12px;
`

const DetailLabel = styled.div`
  color: var(--theme-on-surface-variant);
`

const DetailValue = styled.div`
  ${titleMedium};
  margin-top: 4px;
`

export interface NotificationDetailProps {
  label: string
  children: React.ReactNode
}

/**
 * A labeled value set apart below a notification's main text, for the one or two facts the reader
 * is scanning for (e.g. when a ban ends).
 */
export function NotificationDetail({ label, children }: NotificationDetailProps) {
  return (
    <DetailRoot>
      <DetailLabel>{label}</DetailLabel>
      <DetailValue>{children}</DetailValue>
    </DetailRoot>
  )
}

export interface NotificationProps {
  icon: React.ReactNode
  text: React.ReactNode
  read: boolean
  showDivider: boolean
  ref?: React.Ref<HTMLDivElement>
}

export function ActionlessNotification({ icon, text, read, showDivider, ref }: NotificationProps) {
  return (
    <Container ref={ref} $read={read}>
      <IconTextContainer>
        <IconContainer>{icon}</IconContainer>
        <TextContainer>{text}</TextContainer>
      </IconTextContainer>
      {showDivider && <Divider />}
    </Container>
  )
}

export interface ActionableNotificationProps extends NotificationProps {
  actions: React.ReactNode[]
}

export function ActionableNotification({
  icon,
  text,
  read,
  showDivider,
  actions,
  ref,
}: ActionableNotificationProps) {
  return (
    <Container ref={ref} $read={read}>
      <IconTextContainer>
        <IconContainer>{icon}</IconContainer>
        <TextContainer>{text}</TextContainer>
      </IconTextContainer>
      <ActionsContainer>{actions}</ActionsContainer>
      {showDivider && <Divider />}
    </Container>
  )
}
