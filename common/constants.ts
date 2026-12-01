// common constants, shared between multiple pieces of code (and likely client and server)

// An address has no whitespace, control or invisible format characters, exactly one `@`, and a
// domain with at least one dot and no empty labels. Non-ASCII characters are allowed.
// Keep in step with the `regex` validator on `UpdateCurrentUserChanges.email` in
// server-rs/src/users/mod.rs.
export const EMAIL_PATTERN =
  /^[^@\s\p{Cc}\p{Cf}]+@[^@\s\p{Cc}\p{Cf}.]+(?:\.[^@\s\p{Cc}\p{Cf}.]+)+$/u
export const EMAIL_MINLENGTH = 3
export const EMAIL_MAXLENGTH = 100

export const LOBBY_NAME_MAXLENGTH = 50

export const PASSWORD_MINLENGTH = 6

export const USERNAME_ALLOWED_CHARACTERS = String.raw`[A-Za-z0-9\`~!$^&*()[\]\-_+=.{}]+`
/**
 * Matches a full username. `.` and `..` are excluded because URL path normalization collapses them
 * when they are used as a path segment, so they can't be addressed by name.
 */
export const USERNAME_PATTERN = new RegExp(String.raw`^(?!\.{1,2}$)${USERNAME_ALLOWED_CHARACTERS}$`)
export const USERNAME_MINLENGTH = 1
export const USERNAME_MAXLENGTH = 16

export const CHANNEL_ALLOWED_CHARACTERS = String.raw`[A-Za-z0-9\`~!$^&*()[\]\-_+=.{}|?<>:;,'"]+`
export const CHANNEL_PATTERN = new RegExp(String.raw`^${CHANNEL_ALLOWED_CHARACTERS}$`)
export const CHANNEL_MAXLENGTH = 64

/**
 * The maximum length of a chat message (in channels, whispers, lobbies, etc.). The server trims
 * longer messages to this length rather than rejecting them.
 */
export const CHAT_MESSAGE_MAXLENGTH = 2000

export const STARCRAFT_DOWNLOAD_URL = 'https://download.battle.net/desktop'

/**
 * The largest millisecond timestamp representable by a JavaScript `Date` (±8.64e15, per ECMA-262).
 * Timestamps taken from user input should be capped to this during validation: anything past it
 * constructs an `Invalid Date`, which throws when serialized (e.g. by the DB driver).
 */
export const MAX_DATE_TIMESTAMP = 8640000000000000

export function isValidUsername(username: string): boolean {
  return !!(
    username &&
    username.length >= USERNAME_MINLENGTH &&
    username.length <= USERNAME_MAXLENGTH &&
    USERNAME_PATTERN.test(username)
  )
}

export function isValidEmail(email: string): boolean {
  return !!(
    email &&
    email.length >= EMAIL_MINLENGTH &&
    email.length <= EMAIL_MAXLENGTH &&
    EMAIL_PATTERN.test(email)
  )
}

export function isValidPassword(password: string): boolean {
  return !!(password && password.length >= PASSWORD_MINLENGTH)
}

export function isValidChannelName(channel: string): boolean {
  return !!(channel && channel.length <= CHANNEL_MAXLENGTH && CHANNEL_PATTERN.test(channel))
}

export function isValidLobbyName(name: string): boolean {
  return typeof name === 'string' && name.length > 0 && name.length <= LOBBY_NAME_MAXLENGTH
}

export function validRace(r: string): boolean {
  return r === 'r' || r === 't' || r === 'z' || r === 'p'
}
