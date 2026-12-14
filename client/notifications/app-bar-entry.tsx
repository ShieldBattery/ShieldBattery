import keycode from 'keycode'
import * as React from 'react'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { usePathname } from 'wouter/use-browser-location'
import { HotkeyProp, IconButton, useButtonHotkey } from '../material/button'
import { Popover, useElemAnchorPosition, usePopoverController } from '../material/popover'
import { Tooltip } from '../material/tooltip'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { markLocalNotificationsRead, markNotificationsRead } from './action-creators'
import { ConnectedNotificationsList } from './notifications-list'

const ALT_N: HotkeyProp = { keyCode: keycode('n'), altKey: true }

const UnreadIndicator = styled.div`
  width: 12px;
  height: 12px;
  position: absolute;
  left: 6px;
  top: 10px;

  background-color: var(--color-amber80);
  border-radius: 50%;
  border: 2px solid rgb(from var(--color-grey-blue10) r g b / 100%);

  pointer-events: none;
`
const ButtonContainer = styled.div`
  width: 48px;
  height: 48px;
  position: relative;

  display: flex;
  align-items: center;
  justify-content: flex-end;

  contain: layout;
`

const PopoverScrollable = styled.div`
  max-height: calc(var(--sb-popover-max-height) * 0.667);
  overflow-y: auto;
`

const PopoverContents = styled.div`
  width: 320px;
`

export function NotificationsButton({ icon }: { icon: React.ReactNode }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const idToNotification = useAppSelector(s => s.notifications.byId)
  const notificationIds = useAppSelector(s => s.notifications.orderedIds)
  const [localUnreadNotifications, serverUnreadNotifications] = useMemo(() => {
    const local: string[] = []
    const server: string[] = []
    for (const id of notificationIds) {
      const notification = idToNotification.get(id)
      if (!notification || notification.read) {
        continue
      }

      if (notification.local) {
        local.push(id)
      } else {
        server.push(id)
      }
    }

    return [local, server]
  }, [notificationIds, idToNotification])

  const hasUnread = localUnreadNotifications.length + serverUnreadNotifications.length > 0

  const [activityBarOpen, openActivityBar, closeActivityBar] = usePopoverController()
  const onDismiss = useCallback(() => {
    closeActivityBar()
    if (localUnreadNotifications.length) {
      dispatch(markLocalNotificationsRead(localUnreadNotifications))
    }
    if (serverUnreadNotifications.length) {
      dispatch(markNotificationsRead(serverUnreadNotifications))
    }
  }, [closeActivityBar, localUnreadNotifications, serverUnreadNotifications, dispatch])

  // Popovers draw above dialogs, so a dialog opened from a notification (a linked policy, the
  // rules) would be hidden behind this list. Close the list whenever a new dialog opens.
  const dialogCount = useAppSelector(s => s.dialog.history.length)
  const lastDialogCount = useRef(dialogCount)
  const onDialogOpened = useEffectEvent(() => {
    if (activityBarOpen) {
      onDismiss()
    }
  })
  useEffect(() => {
    if (dialogCount > lastDialogCount.current) {
      onDialogOpened()
    }
    lastDialogCount.current = dialogCount
  }, [dialogCount])

  // A notification's action can navigate to another page, and the app bar stays mounted across
  // pages, so the list would otherwise stay open on top of the destination. Close the list
  // whenever the page changes.
  const pathname = usePathname()
  const lastPathname = useRef(pathname)
  const onPathnameChanged = useEffectEvent(() => {
    if (activityBarOpen) {
      onDismiss()
    }
  })
  useEffect(() => {
    if (pathname !== lastPathname.current) {
      onPathnameChanged()
    }
    lastPathname.current = pathname
  }, [pathname])

  // The list is newest-first and grows at the top, so every open starts there rather than wherever
  // a previous one was left. The popover usually mounts fresh (and so is already at the top), but
  // reopening it while its close animation is still running reuses the mounted contents, scroll
  // offset and all.
  const scrollableRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (activityBarOpen) {
      scrollableRef.current?.scrollTo(0, 0)
    }
  }, [activityBarOpen])

  const [buttonElem, setButtonElem] = useState<HTMLButtonElement | null>(null)
  useButtonHotkey({ elem: buttonElem, hotkey: ALT_N })

  const [anchorX, anchorY] = useElemAnchorPosition(buttonElem, 'center', 'bottom')

  return (
    <>
      <ButtonContainer>
        <Tooltip
          text={
            hasUnread
              ? t('notifications.activityButton.unread', 'Notifications - unread (Alt + N)')
              : t('notifications.activityButton.read', 'Notifications (Alt + N)')
          }
          position='bottom'
          tabIndex={-1}>
          <IconButton
            ref={setButtonElem}
            icon={icon}
            onClick={openActivityBar}
            testName='notifications-button'
          />
        </Tooltip>
        {hasUnread ? <UnreadIndicator /> : null}
      </ButtonContainer>
      <Popover
        open={activityBarOpen}
        onDismiss={onDismiss}
        anchorX={anchorX ?? 0}
        anchorY={(anchorY ?? 0) - 8}
        originX='center'
        originY='top'>
        <PopoverScrollable ref={scrollableRef}>
          <PopoverContents>
            <ConnectedNotificationsList />
          </PopoverContents>
        </PopoverScrollable>
      </Popover>
    </>
  )
}
