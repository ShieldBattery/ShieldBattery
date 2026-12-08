import { useEffect } from 'react'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { MaterialIcon } from '../icons/material/material-icon'
import { FilterChip } from '../material/filter-chip'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { getBatchUserInfo } from './action-creators'

/** The largest user id the server accepts (ids are 32-bit signed integers). */
const MAX_USER_ID = 2_147_483_647

/**
 * Parses a user id from a URL search param. Anything that isn't a positive integer the server would
 * accept as a user id is treated as absent.
 */
export function parseUserIdParam(value: string | null): SbUserId | undefined {
  if (!value || !/^[1-9]\d*$/.test(value)) {
    return undefined
  }
  const id = Number(value)
  return id <= MAX_USER_ID ? makeSbUserId(id) : undefined
}

/**
 * A selected chip naming the user a list is filtered to, which clears the filter when clicked. The
 * user's name is loaded if it isn't known yet (e.g. when the filter came from a link), showing their
 * id until it arrives.
 */
export function UserFilterChip({
  prefix,
  userId,
  onClear,
}: {
  prefix: string
  userId: SbUserId
  onClear: () => void
}) {
  const dispatch = useAppDispatch()
  const name = useAppSelector(s => s.users.byId.get(userId)?.name)

  useEffect(() => {
    dispatch(getBatchUserInfo(userId))
  }, [dispatch, userId])

  return (
    <FilterChip
      label={`${prefix}: ${name ?? `#${userId}`}`}
      selected={true}
      icon={<MaterialIcon icon='close' size={18} />}
      onClick={onClear}
    />
  )
}
