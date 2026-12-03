import { atom } from 'jotai'

/**
 * Whether the app is still retrying, in the background, to load the session of a stored login
 * token after the startup request for it got no answer from the server. While true the user is
 * shown as logged out even though their token may be valid.
 */
export const sessionRestorePendingAtom = atom(false)
