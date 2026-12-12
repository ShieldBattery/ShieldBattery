import { useSyncExternalStore } from 'react'

function subscribe(callback: () => void) {
  const nav = window.navigation
  if (!nav) {
    return () => {}
  }

  nav.addEventListener('currententrychange', callback)
  return () => {
    nav.removeEventListener('currententrychange', callback)
  }
}

function getCanGoBack() {
  return window.navigation?.canGoBack ?? false
}

function getCanGoForward() {
  return window.navigation?.canGoForward ?? false
}

/** Returns whether there is a history entry before the current one to traverse to. */
export function useCanGoBack(): boolean {
  return useSyncExternalStore(subscribe, getCanGoBack)
}

/** Returns whether there is a history entry after the current one to traverse to. */
export function useCanGoForward(): boolean {
  return useSyncExternalStore(subscribe, getCanGoForward)
}
