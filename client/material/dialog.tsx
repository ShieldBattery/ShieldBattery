import keycode from 'keycode'
import { Transition, Variants } from 'motion/react'
import * as m from 'motion/react-m'
import * as React from 'react'
import { useCallback, useContext } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { useIsDocumentVisible } from '../dom/document-visibility'
import { MaterialIcon } from '../icons/material/material-icon'
import { useKeyListener } from '../keyboard/key-listener'
import { ContainerLevel, containerStyles } from '../styles/colors'
import { labelMedium, titleLarge } from '../styles/typography'
import { IconButton } from './button'
import { useScrollIndicatorState } from './scroll-indicator'
import { elevationPlus3 } from './shadows'
import { zIndexDialog } from './zindex'

const ESCAPE = keycode('esc')

export interface DialogContextValue {
  isTopDialog: boolean
}
export const DialogContext = React.createContext<DialogContextValue>({
  isTopDialog: true,
})

const Container = styled.div`
  position: absolute;
  left: var(--pixel-shove-x, 0);
  right: 0;
  top: var(--pixel-shove-y, 0);
  bottom: 0;

  display: flex;
  align-items: center;
  justify-content: space-around;
  pointer-events: none;
  z-index: ${zIndexDialog};

  & > * {
    --pixel-shove-x: 0;
    --pixel-shove-y: 0;
  }
`

const Surface = styled(m.div)<{
  $isTopDialog?: boolean
  $fixedSize?: { width: number; height: number }
}>`
  ${elevationPlus3};
  ${containerStyles(ContainerLevel.Normal)};

  ${props =>
    props.$fixedSize
      ? css`
          width: ${props.$fixedSize.width}px;
          height: ${props.$fixedSize.height}px;
        `
      : css`
          width: calc(100% - 160px);
          max-width: 768px;
          max-height: calc(100% - 160px);
        `}
  flex-grow: 0;
  flex-shrink: 0;
  position: relative;

  display: flex;
  flex-direction: column;

  border-radius: 4px;
  contain: paint;
  overscroll-behavior: contain;
  pointer-events: ${props => (props.$isTopDialog ? 'auto' : 'none')};
`

const TitleBar = styled.div<{ $fullBleed?: boolean; $showDivider?: boolean }>`
  position: relative;

  ${props =>
    props.$fullBleed
      ? css`
          position: absolute;
          top: 0;
          left: 0;
          width: 100%;

          background-color: rgb(from var(--color-blue10) r g b / 0.5);
          opacity: 0;
          transition: opacity 75ms linear;
          z-index: 1;

          ${Surface}:hover & {
            opacity: 1;
          }
        `
      : ''};

  flex-grow: 0;
  flex-shrink: 0;

  display: flex;
  align-items: center;

  &::after {
    position: absolute;
    left: 0;
    bottom: 0;
    width: 100%;
    height: 1px;

    background-color: ${props =>
      props.$showDivider ? 'var(--theme-outline-variant)' : 'transparent'};
    content: '';
    transition: background-color 125ms linear;
  }
`

export const Title = styled.div`
  ${titleLarge};
  flex-grow: 1;
  padding: 24px 24px 20px;
`

export const Overline = styled.div`
  ${labelMedium};
  margin-bottom: 4px;

  color: var(--theme-amber);
  letter-spacing: 1.6px;
  text-transform: uppercase;
`

/**
 * Sits at the top of the title bar rather than centered in it, so a taller title area (one with
 * an overline, or a wrapped title) doesn't pull the button down away from the dialog's corner.
 * The offset matches where centering puts it against a single-line title.
 */
export const CloseButton = styled(IconButton)`
  flex-shrink: 0;
  align-self: flex-start;
  margin-top: 12px;
  margin-right: 12px;
`

export const Body = styled.div<{ $fullBleed?: boolean }>`
  width: 100%;
  min-height: 64px;
  flex-grow: 1;

  contain: content;
  padding: ${props => (props.$fullBleed ? '0' : '0 24px 24px')};
  overflow: ${props => (props.$fullBleed ? 'hidden' : 'auto')};
`

const Actions = styled.div<{ $showDivider?: boolean }>`
  position: relative;
  flex-grow: 0;
  flex-shrink: 0;
  padding: 8px 4px 4px;

  display: flex;
  /* Buttons that don't fit on one line wrap instead of overflowing the dialog. */
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;

  &::after {
    position: absolute;
    left: 0;
    top: 0;
    width: 100%;
    height: 1px;

    background-color: ${props =>
      props.$showDivider ? 'var(--theme-outline-variant)' : 'transparent'};
    content: '';
    transition: background-color 125ms linear;
  }
`

const TabsContainer = styled.div<{ $showDivider?: boolean }>`
  position: relative;
  padding: 0 24px 8px;

  &::after {
    position: absolute;
    left: 0;
    bottom: 0;
    width: 100%;
    height: 1px;

    background-color: ${props =>
      props.$showDivider ? 'var(--theme-outline-variant)' : 'transparent'};
    content: '';
    transition: background-color 125ms linear;
  }
`

const dialogVariants: Variants = {
  initial: { opacity: 0, y: '-100%', scaleX: 0.6, scaleY: 0.2 },
  animate: { opacity: 1, y: '0%', scaleX: 1, scaleY: 1 },
  exit: { opacity: 0, y: '-120%', scaleX: 0.4, scaleY: 0.15 },
}

const dialogTransition: Transition = {
  default: { type: 'spring', duration: 0.6 },
  opacity: { type: 'spring', duration: 0.35, bounce: 0 },
  scaleX: { type: 'spring', duration: 0.45, bounce: 0 },
  scaleY: { type: 'spring', duration: 0.45, bounce: 0 },
}

export interface DialogProps {
  buttons?: React.ReactNode[]
  children: React.ReactNode
  className?: string
  /**
   * Whether the content of this dialog extends to all edges (e.g. has no padding). If `true`, the
   * content must handle scrolling itself.
   */
  fullBleed?: boolean
  /**
   * Whether the content fills the whole dialog, with no title bar drawn. If `true`, the content must
   * show the title and a close button itself, and `title` is only announced to screen readers.
   */
  bare?: boolean
  /**
   * A size (in pixels) the dialog keeps whatever its content, instead of fitting its content within
   * the window. The content must fit itself to it.
   */
  fixedSize?: { width: number; height: number }
  /**
   * Optional short line shown directly above the title as an amber uppercase eyebrow (e.g. the
   * matchmaking mode for a match dialog). Rendered in the title bar rather than the body, so it
   * stays visible and unclipped regardless of body scrolling.
   */
  overline?: string
  showCloseButton?: boolean
  style?: React.CSSProperties
  tabs?: React.ReactNode
  /**
   * The dialog's title. Left out (along with `overline`, `titleAction` and the close button), the
   * dialog has no title bar, and its content names it.
   */
  title?: React.ReactNode
  titleAction?: React.ReactNode
  onCancel?: () => void
  alwaysHasTopDivider?: boolean
  testName?: string
}

export function Dialog({
  buttons,
  children,
  className,
  fullBleed = false,
  bare = false,
  fixedSize,
  overline,
  showCloseButton = false,
  style,
  tabs,
  title,
  titleAction,
  onCancel,
  alwaysHasTopDivider = false,
  testName,
}: DialogProps) {
  const { t } = useTranslation()
  const dialogContext = useContext(DialogContext)
  const isDocVisible = useIsDocumentVisible()

  useKeyListener({
    onKeyDown: useCallback(
      (event: KeyboardEvent) => {
        if (onCancel && event.keyCode === ESCAPE) {
          onCancel()
          return true
        }

        return false
      },
      [onCancel],
    ),
  })
  const [isAtTop, isAtBottom, topNode, bottomNode] = useScrollIndicatorState()

  const closeButton = showCloseButton ? (
    <CloseButton
      icon={<MaterialIcon icon='close' />}
      title={t('material.dialog.closeDialog', 'Close dialog')}
      onClick={onCancel}
    />
  ) : null

  return (
    <Container
      role='dialog'
      aria-label={bare && typeof title === 'string' ? title : undefined}
      data-testid={testName}>
      {/*
        While the document is hidden (window minimized/fully occluded), animation frames never
        fire, so an entrance animation would never progress and the dialog would stay invisible.
        Mount without it while hidden. The exit stays constant: motion only runs an exit for an
        element that had one before it was removed, so an exit that appeared mid-removal would
        never run and leave the dialog stuck exiting. (Dialogs closed while the document is hidden
        are dropped without an exit by the dialog overlay instead.)
      */}
      <Surface
        className={className}
        style={style}
        variants={dialogVariants}
        initial={isDocVisible ? 'initial' : false}
        animate='animate'
        exit='exit'
        transition={dialogTransition}
        $isTopDialog={dialogContext.isTopDialog}
        $fixedSize={fixedSize}>
        {!bare && (title !== undefined || overline || titleAction || closeButton) ? (
          <TitleBar $fullBleed={fullBleed} $showDivider={!isAtTop && !tabs}>
            <Title>
              {overline ? <Overline>{overline}</Overline> : null}
              {title}
            </Title>
            {titleAction}
            {closeButton}
          </TitleBar>
        ) : null}
        {tabs ? (
          <TabsContainer $showDivider={!isAtTop || alwaysHasTopDivider}>{tabs}</TabsContainer>
        ) : null}

        {bare ? (
          children
        ) : (
          <Body $fullBleed={fullBleed}>
            {topNode}
            {children}
            {bottomNode}
          </Body>
        )}
        {buttons && buttons.length ? (
          <Actions $showDivider={!isAtBottom} data-testid='dialog-actions'>
            {buttons}
          </Actions>
        ) : null}
      </Surface>
    </Container>
  )
}
