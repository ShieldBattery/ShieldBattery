import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { USERNAME_MAXLENGTH } from '../../common/constants'
import { SbUser } from '../../common/users/sb-user'
import { UserErrorCode } from '../../common/users/user-network'
import { ConnectedAvatar } from '../avatars/avatar'
import { MenuItem } from '../material/menu/item'
import { getMenuItemId, MenuList } from '../material/menu/menu'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { TextField } from '../material/text-field'
import { MAX_TYPEAHEAD_ROWS } from '../messaging/typeahead'
import { isFetchError } from '../network/fetch-errors'
import { useMultiplexRef } from '../react/refs'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { findUserByName } from './action-creators'
import { useUserNameSearch } from './user-name-search'

const SuggestionList = styled(MenuList)<{ $minWidth: number }>`
  --sb-menu-min-width: ${props => props.$minWidth}px;

  // Capped at MAX_TYPEAHEAD_ROWS rows, so it never needs to scroll.
  max-height: none;
`

const SuggestionAvatar = styled(ConnectedAvatar)`
  width: 24px;
  height: 24px;
`

/**
 * Holds a dense `UsernameField` in a row of filter controls. Fixed to the height of a dense control
 * so a one-line error under the field overflows below it instead of changing the height of the
 * whole row of controls.
 */
export const DenseUsernameFieldSlot = styled.div`
  flex: 0 0 200px;
  height: 40px;
`

export interface UsernameFieldProps {
  /** The field's label. */
  label: string
  /** Called with the user once one is picked from the suggestions or looked up by exact name. */
  onPick: (user: SbUser) => void
  dense?: boolean
  /** Applied to the field's root element, for sizing it. */
  className?: string
  /** Leave the signed-in user out of the suggestions. Defaults to false. */
  excludeSelf?: boolean
}

/**
 * A text field for naming a user. Matching users are suggested as the name is typed; Enter picks
 * the highlighted suggestion, or, with none showing, looks up the typed name exactly. The field
 * clears after a pick.
 */
export function UsernameField({
  label,
  onPick,
  dense,
  className,
  excludeSelf = false,
}: UsernameFieldProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const listId = useId()
  const selfId = useAppSelector(s => s.auth.self?.user.id)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [lookingUp, setLookingUp] = useState(false)
  const [error, setError] = useState<string>()
  const [fieldWidth, setFieldWidth] = useState(0)
  const abortRef = useRef<AbortController>(undefined)
  const fieldRef = useRef<HTMLDivElement | null>(null)
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition<HTMLDivElement>(
    'left',
    'bottom',
  )
  const containerRef = useMultiplexRef(anchorRef, fieldRef)
  const [listOpen, openList, closeList] = usePopoverController({ refreshAnchorPos })

  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  const found = useUserNameSearch(query)
  const suggestions = (excludeSelf ? found.filter(u => u.id !== selfId) : found).slice(
    0,
    MAX_TYPEAHEAD_ROWS,
  )
  const clampedActiveIndex = Math.min(activeIndex, Math.max(suggestions.length - 1, 0))
  const listShowing = listOpen && suggestions.length > 0

  const open = (event: React.SyntheticEvent) => {
    setFieldWidth(fieldRef.current?.offsetWidth ?? 0)
    openList(event)
  }

  const pick = (user: SbUser) => {
    closeList()
    setQuery('')
    setActiveIndex(0)
    onPick(user)
  }

  // Nothing is suggested for what's typed (the search may not have caught up, say), so the name is
  // looked up as typed.
  const lookUp = () => {
    const name = query.trim()
    if (!name || lookingUp) {
      return
    }

    abortRef.current?.abort()
    const abortController = new AbortController()
    abortRef.current = abortController

    dispatch(
      findUserByName(name, {
        signal: abortController.signal,
        onStart: () => {
          setLookingUp(true)
          setError(undefined)
        },
        onSuccess: user => {
          setLookingUp(false)
          pick(user)
        },
        onError: err => {
          setLookingUp(false)
          setError(
            isFetchError(err) && err.code === UserErrorCode.NotFound
              ? t('users.usernameField.notFound', 'No such player')
              : t('users.usernameField.lookupFailed', 'Lookup failed'),
          )
        },
      }),
    )
  }

  return (
    <>
      <TextField
        className={className}
        containerRef={containerRef}
        value={query}
        label={label}
        dense={dense}
        floatingLabel={true}
        disabled={lookingUp}
        allowErrors={!!error}
        errorText={error}
        maxLength={USERNAME_MAXLENGTH}
        inputProps={{
          autoCapitalize: 'off',
          autoComplete: 'off',
          autoCorrect: 'off',
          spellCheck: false,
          'aria-autocomplete': 'list',
          'aria-controls': listShowing ? listId : undefined,
          'aria-activedescendant': listShowing
            ? getMenuItemId(listId, clampedActiveIndex)
            : undefined,
          onClick: event => {
            // Keeps a click in the field from counting as one outside the suggestions, which would
            // dismiss a list that is already open.
            event.stopPropagation()
            open(event)
          },
        }}
        onChange={event => {
          setQuery(event.target.value)
          setActiveIndex(0)
          setError(undefined)
          open(event)
        }}
        // The suggestions belong to the focused field
        onBlur={closeList}
        onEnterKeyDown={() => {
          const active = listShowing ? suggestions[clampedActiveIndex] : undefined
          if (active) {
            pick(active)
          } else {
            lookUp()
          }
        }}
      />

      {/* Pressing a row doesn't take focus from the field, so the blur that closes the list
          doesn't land before the row's click. */}
      {listShowing ? (
        <Popover
          open={listOpen}
          onDismiss={closeList}
          anchorX={anchorX ?? 0}
          anchorY={(anchorY ?? 0) + 4}
          originX='left'
          originY='top'
          // Keep the focus in the field so the user can keep typing.
          focusOnMount={false}>
          <div onMouseDown={event => event.preventDefault()}>
            <SuggestionList
              id={listId}
              role='listbox'
              dense={true}
              virtualFocus={true}
              $minWidth={fieldWidth}
              activeIndex={clampedActiveIndex}
              onActiveIndexChange={setActiveIndex}>
              {suggestions.map(user => (
                <MenuItem
                  key={user.id}
                  text={user.name}
                  icon={<SuggestionAvatar userId={user.id} showAvailability={true} />}
                  onClick={() => pick(user)}
                />
              ))}
            </SuggestionList>
          </div>
        </Popover>
      ) : null}
    </>
  )
}
