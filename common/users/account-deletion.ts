/**
 * How many days an account stays scheduled for deletion before it is actually deleted. Logging in
 * during this time cancels the deletion.
 */
export const ACCOUNT_DELETION_GRACE_DAYS = 14

/** The body of a request to schedule the current user's account for deletion. */
export interface RequestAccountDeletionRequest {
  /** The account's current password, to confirm the request comes from its owner. */
  password: string
}

export interface RequestAccountDeletionResponse {
  /** When the account will be deleted unless the deletion is canceled, in ms since the epoch. */
  scheduledFor: number
}

/** An account's deletion, as shown to staff. All times are in ms since the epoch. */
export interface AccountDeletionJson {
  /** When the owner asked for the account to be deleted. */
  requestedAt: number
  /** When the deletion is finalized, unless the owner cancels it first. */
  scheduledFor: number
  /** When the account was deleted. Unset while the deletion is still pending. */
  finalizedAt?: number
  /** When the account's name change history and IP records were removed. */
  recordsPurgedAt?: number
}

export interface AdminGetAccountDeletionResponse {
  /** Unset if the account has no scheduled or finished deletion. */
  deletion?: AccountDeletionJson
}

/**
 * The data included alongside an `AccountPendingDeletion` error when logging in to an account that
 * is scheduled for deletion.
 */
export interface AccountPendingDeletionErrorData {
  /** When the account will be deleted unless the deletion is canceled, in ms since the epoch. */
  scheduledFor: number
}
