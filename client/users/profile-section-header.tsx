import * as React from 'react'
import styled, { css } from 'styled-components'
import { TextButton } from '../material/button'
import { LinkButton } from '../material/link-button'
import { titleLarge } from '../styles/typography'

/** Puts the links and controls on their own line, still right-aligned, when they don't fit. */
const Root = styled.div`
  min-height: 40px;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 16px;
`

const Title = styled.h2<{ $mobile: boolean }>`
  ${titleLarge};
  margin: 0;

  ${props =>
    props.$mobile
      ? css`
          font-size: 22px;
          line-height: 28px;
        `
      : ''};
  white-space: nowrap;
`

const Right = styled.div`
  margin-left: auto;

  display: flex;
  align-items: center;
  gap: 16px;
`

export interface ProfileSectionHeaderProps {
  title: React.ReactNode
  /** Links or controls to show at the right edge of the header. */
  children?: React.ReactNode
  /** Uses the smaller title of the narrow layout. */
  mobile?: boolean
  className?: string
}

/** The header of a profile section: a title with an optional slot for links or controls. */
export function ProfileSectionHeader({
  title,
  children,
  mobile = false,
  className,
}: ProfileSectionHeaderProps) {
  return (
    <Root className={className}>
      <Title $mobile={mobile}>{title}</Title>
      {children ? <Right>{children}</Right> : null}
    </Root>
  )
}

export interface ProfileSectionLinkProps {
  label: string
  href: string
}

/** A "View all"-style link for a section header: an amber text button with a trailing chevron. */
export function ProfileSectionLink({ label, href }: ProfileSectionLinkProps) {
  return (
    <LinkButton href={href}>
      <TextButton styledAs='div' label={label} iconEnd='chevron_right' tabIndex={0} />
    </LinkButton>
  )
}
