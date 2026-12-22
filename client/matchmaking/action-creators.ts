import { Immutable } from 'immer'
import { ReadonlyDeep } from 'type-fest'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { getErrorStack } from '../../common/errors'
import { GetGameResponse } from '../../common/games/games'
import { TypedIpcRenderer } from '../../common/ipc'
import {
  AcceptMatchRequest,
  ALL_MATCHMAKING_TYPES,
  DraftChatMessageRequest,
  DraftLockPickRequest,
  DraftProvisionalPickRequest,
  FindMatchRequest,
  GetMatchmakingBanStatusResponse,
  GetMatchmakingSeasonsResponse,
  GetPreferencesResponse,
  MatchmakingPreferencesDraft,
  MatchmakingServiceErrorCode,
  MatchmakingType,
  PartialMatchmakingPreferences,
  SimulateMatchPopRequest,
} from '../../common/matchmaking'
import { GetMatchmakingMapPoolResponse } from '../../common/matchmaking/matchmaking-map-pools'
import { RaceChar } from '../../common/races'
import { apiUrl, urlPath } from '../../common/urls'
import { SbUserId } from '../../common/users/sb-user-id'
import { closeDialog, openDialog, openSimpleDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { ThunkAction } from '../dispatch-registry'
import { resolveDesiredRegion } from '../game-server-regions/region-resolution'
import i18n from '../i18n/i18next'
import { jotaiStore } from '../jotai-store'
import logger from '../logging/logger'
import { push } from '../navigation/routing'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { clientId } from '../network/client-id'
import { encodeBodyAsParams, fetchJson } from '../network/fetch'
import { FetchError, isFetchError } from '../network/fetch-errors'
import { externalShowSnackbar } from '../snackbars/snackbar-controller-registry'
import { DURATION_LONG } from '../snackbars/snackbar-durations'
import {
  draftGenerationAtom,
  draftStateAtom,
  updateLockedPickAtom,
  updateProvisionalPickAtom,
} from './draft-atoms'
import {
  clearMatchmakingState,
  FindMatchSelection,
  findMatchSelectionAtom,
  hasAcceptedAtom,
} from './matchmaking-atoms'
import { setPostGameViewerStanding } from './post-game-atoms'
import { orderMatchmakingTypes, planMatchmakingQueue } from './preference-validation'

const ipcRenderer = new TypedIpcRenderer()

type Dispatch = Parameters<ThunkAction>[0]
type GetState = Parameters<ThunkAction>[1]

// A draft can contain an unset race. Keep saves for each user/mode in edit order so a map-only
// save cannot clear a race selected while that save is still in flight.
const pendingPreferenceSaves = new Map<string, Promise<GetPreferencesResponse>>()
let nextPreferenceRequestId = 0

/** Sends a find-match request for `preferences`, rejecting with the server's error if it fails. */
async function requestFindMatch(
  preferences: ReadonlyArray<ReadonlyDeep<MatchmakingPreferencesDraft>>,
  dispatch: Dispatch,
  getState: GetState,
): Promise<void> {
  const [identifiers, desiredRegion, clientPubkey] = await Promise.all([
    (async () => (await ipcRenderer.invoke('securityGetClientIds')) ?? [])(),
    resolveDesiredRegion(),
    // Generate this session's netcode v2 keypair in the app and submit the public half; the
    // private half stays in the app until the launched game adopts it. Undefined outside
    // Electron (like every invoke here), where matchmaking can't be reached anyway.
    ipcRenderer.invoke('activeGameGenNetcodeV2SessionKeys'),
  ])

  const body: FindMatchRequest = {
    clientId,
    preferences: preferences as any,
    identifiers,
    region: desiredRegion?.region,
    // `rttMs` is nullable on `DesiredRegion` (a manual pick can be unmeasured); the wire format
    // only distinguishes "present" from "absent", so a null rtt is sent the same as no rtt. The
    // region itself is still sent: it places the player's relay, which needs no rtt.
    rttMs: desiredRegion?.rttMs ?? undefined,
    regionManual: desiredRegion?.manual,
    clientPubkey,
  }

  await fetchJson<void>(apiUrl`matchmaking/find`, {
    method: 'POST',
    body: JSON.stringify(body),
  })

  // Load the current map pools in the store so we can download all of the maps in them as soon as
  // the player queues.
  for (const pref of preferences) {
    loadCurrentMapPool(pref.matchmakingType, dispatch, getState).catch(swallowNonBuiltins)
  }
}

/** Shows the error UI for a failed find-match request. */
function showFindMatchError(err: unknown, dispatch: Dispatch) {
  let message = i18n.t('matchmaking.findMatch.errors.somethingWentWrong', 'Something went wrong :(')

  if (isFetchError(err) && err.code) {
    switch (err.code) {
      case MatchmakingServiceErrorCode.UserBanned:
        dispatch(openDialog({ type: DialogType.MatchmakingBanned }))
        return
      case MatchmakingServiceErrorCode.MatchmakingDisabled:
        message = i18n.t(
          'matchmaking.findMatch.errors.matchmakingDisabled',
          'Matchmaking is currently disabled',
        )
        break
      case MatchmakingServiceErrorCode.GameplayConflict:
        message = i18n.t(
          'matchmaking.findMatch.errors.alreadyInGame',
          'You are already in a game, searching for a match, or in a custom lobby',
        )
        break
      case MatchmakingServiceErrorCode.UserOffline:
        message = i18n.t(
          'matchmaking.findMatch.errors.userOffline',
          'Your connection to the server was interrupted, please reconnect and try again.',
        )
        break
      case MatchmakingServiceErrorCode.InvalidMaps:
        message = i18n.t(
          'matchmaking.findMatch.errors.invalidMaps',
          'You must select at least one map in the settings for each chosen matchmaking type.',
        )
        break
      case MatchmakingServiceErrorCode.UnsupportedMachine:
        message = i18n.t(
          'matchmaking.findMatch.errors.unsupportedMachine',
          "Ranked play isn't supported on this computer. Try playing from a different computer.",
        )
        break
      case MatchmakingServiceErrorCode.EmailVerificationRequired:
        // The verification dialog explains the requirement itself and lets the player fix it.
        dispatch(
          openDialog({
            type: DialogType.EmailVerification,
            initData: { requiredForMatchmaking: true },
          }),
        )
        return
      case MatchmakingServiceErrorCode.MapPoolChanged:
        // Only reaches here once the player has already been shown the changed pool, so there is
        // nothing more specific to tell them.
        break
      default:
        logger.error(
          `Unhandled error code while queueing for matchmaking as a solo player: ${err.code}`,
        )
        break
    }
  } else {
    logger.error(`Error while queuing for matchmaking as a solo player: ${getErrorStack(err)}`)
  }
  dispatch(
    openSimpleDialog(
      i18n.t('matchmaking.findMatch.errors.dialogTitle', 'Error searching for a match'),
      message,
      true,
    ),
  )
}

/**
 * Starts a matchmaking search with exactly `preferences`, showing an error dialog if the server
 * refuses it. Most callers want `queueForMatchmaking`, which first checks whether the player has to
 * review any settings.
 */
export function findMatch(
  preferences: ReadonlyArray<ReadonlyDeep<MatchmakingPreferencesDraft>>,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async (dispatch, getState) => {
    try {
      await requestFindMatch(preferences, dispatch, getState)
    } catch (err) {
      showFindMatchError(err, dispatch)
      throw err
    }
  })
}

/** How a `queueForMatchmaking` attempt ended. */
export type QueueForMatchmakingResult =
  /** The search started. */
  | 'queued'
  /** The find-match settings dialog was opened for the settings the player has to review. */
  | 'reviewing'
  /** Some requested type's settings haven't loaded yet, so nothing was done. */
  | 'settingsLoading'

/**
 * Queues for `types` with the player's stored preferences, unless some of those types need the
 * player's attention first (settings that can't be searched with, or a map pool that changed since
 * they last saw it), in which case the find-match settings dialog is opened for them instead and
 * the search starts from there.
 */
export function queueForMatchmaking(
  types: Iterable<MatchmakingType>,
  spec: RequestHandlingSpec<QueueForMatchmakingResult>,
): ThunkAction {
  const queueTypes = orderMatchmakingTypes(types)
  return abortableThunk(spec, async (dispatch, getState) => {
    let reloadedPools = false
    while (true) {
      const { matchmakingPreferences, mapPools } = getState()
      const plan = planMatchmakingQueue(queueTypes, {
        preferencesByType: matchmakingPreferences.byType,
        mapPoolsByType: mapPools.byType,
        mapPoolChangesByType: mapPools.changesByType,
      })

      switch (plan.kind) {
        case 'loading':
          return 'settingsLoading'
        case 'review':
          dispatch(
            openDialog({
              type: DialogType.FindMatchSettings,
              initData: { reviewTypes: plan.reviewTypes, queueTypes },
            }),
          )
          return 'reviewing'
        case 'queue':
          try {
            await requestFindMatch(plan.preferences, dispatch, getState)
            return 'queued'
          } catch (err) {
            // The server knows of a pool change this client hasn't loaded yet (e.g. it stayed open
            // across a pool rotation). Load the current pools and plan again, which will then ask
            // the player to review the changes.
            if (
              !reloadedPools &&
              isFetchError(err) &&
              err.code === MatchmakingServiceErrorCode.MapPoolChanged
            ) {
              reloadedPools = true
              await Promise.all(
                queueTypes.map(type => loadCurrentMapPool(type, dispatch, getState)),
              )
              continue
            }

            showFindMatchError(err, dispatch)
            throw err
          }
        default:
          return plan satisfies never
      }
    }
  })
}

/**
 * The modes searching again after a game queues for: the same set of modes as the user's most
 * recent search rather than just the mode that game happened to match into. That's the selection
 * the find-match screen shows for its mode checkboxes: the modes toggled this session if that
 * selection belongs to `selfId`, otherwise the server-persisted selection from the most recent
 * search. Disabled modes are dropped because the server rejects the entire request if any requested
 * mode is disabled, and `gameType` is searched if nothing else is left.
 */
export function getSearchAgainTypes({
  gameType,
  selfId,
  sessionSelection,
  isSelectedType,
  isEnabledType,
}: {
  gameType: MatchmakingType
  selfId: SbUserId | undefined
  sessionSelection: Readonly<FindMatchSelection> | undefined
  isSelectedType: (type: MatchmakingType) => boolean
  isEnabledType: (type: MatchmakingType) => boolean
}): MatchmakingType[] {
  const selectedTypes: Iterable<MatchmakingType> =
    sessionSelection && sessionSelection.userId === selfId
      ? sessionSelection.types
      : ALL_MATCHMAKING_TYPES.filter(isSelectedType)

  const types = Array.from(selectedTypes).filter(isEnabledType)
  return types.length ? orderMatchmakingTypes(types) : [gameType]
}

/**
 * Queues for matchmaking after a completed game of `gameType`, searching the modes
 * `getSearchAgainTypes` picks.
 */
export function searchAgainFromGame(gameType: MatchmakingType): ThunkAction {
  return (dispatch, getState) => {
    const {
      auth,
      matchmakingPreferences: { byType },
      matchmakingStatus,
    } = getState()

    const types = getSearchAgainTypes({
      gameType,
      selfId: auth.self?.user.id,
      sessionSelection: jotaiStore.get(findMatchSelectionAtom),
      isSelectedType: type => !!byType.get(type)?.selected,
      isEnabledType: type => !!matchmakingStatus.byType.get(type)?.enabled,
    })

    dispatch(
      queueForMatchmaking(types, {
        onSuccess: result => {
          if (result === 'settingsLoading') {
            externalShowSnackbar(
              i18n.t(
                'matchmaking.findMatch.errors.reviewSettings',
                'Choose a race and review the maps for each selected mode before searching.',
              ),
              DURATION_LONG,
            )
            push(urlPath`/play/matchmaking`)
          }
        },
        onError: () => {
          // NOTE(tec27): The error UI is shown inside the action creator
        },
      }),
    )
  }
}

/**
 * Fetches the record of the post-game screen's game, which fills in its result, the rating changes
 * and the user's league changes once the game has them.
 */
export function loadPostGameRecord(gameId: string, spec: RequestHandlingSpec): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const response = await fetchJson<GetGameResponse>(apiUrl`games/${gameId}`, {
      signal: spec.signal,
    })
    dispatch({ type: '@games/getGameRecord', payload: response })
    if (response.viewerStanding) {
      setPostGameViewerStanding(jotaiStore, gameId, response.viewerStanding)
    }
  })
}

export function cancelFindMatch(spec: RequestHandlingSpec<void>): ThunkAction {
  return abortableThunk(spec, async () => {
    try {
      await fetchJson<void>(apiUrl`matchmaking/find`, { method: 'DELETE', signal: spec.signal })
    } catch (err) {
      logger.error(`Error while cancelling matchmaking: ${getErrorStack(err)}`)
      if (isFetchError(err) && err.code === MatchmakingServiceErrorCode.NotInQueue) {
        clearMatchmakingState(jotaiStore)
      }

      throw err
    }
  })
}

export function acceptMatch(matchId: string, spec: RequestHandlingSpec<void>): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`matchmaking/accept`, {
      method: 'POST',
      body: encodeBodyAsParams<AcceptMatchRequest>({ matchId }),
      signal: spec.signal,
    })

    jotaiStore.set(hasAcceptedAtom, true)
  })
}

/** Development tool: finds the current search a match that nobody else accepts. */
export function simulateMatchPop(
  request: SimulateMatchPopRequest,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`matchmaking/simulate-pop`, {
      method: 'POST',
      body: encodeBodyAsParams<SimulateMatchPopRequest>(request),
      signal: spec.signal,
    })
  })
}

/** The in-flight load of each type's current map pool, which settles once the store has its result. */
const currentMapPoolLoads = new Map<MatchmakingType, Promise<void>>()

/**
 * Loads the current map pool for `type` into the store, unless a load is already in flight. The
 * returned promise settles (never rejecting: failures are recorded in the store) once the store
 * holds the result of the load, including one that was already in flight.
 */
function loadCurrentMapPool(
  type: MatchmakingType,
  dispatch: Dispatch,
  getState: GetState,
): Promise<void> {
  const inFlight = currentMapPoolLoads.get(type)
  if (inFlight) {
    return inFlight
  }
  if (getState().mapPools.isRequestingByType.get(type)) {
    return Promise.resolve()
  }

  dispatch({
    type: '@matchmaking/getCurrentMapPoolBegin',
    payload: { type },
  })

  const load = fetchJson<GetMatchmakingMapPoolResponse>(
    apiUrl`matchmaking-map-pools/${type}/current`,
  )
    .then(
      body => {
        dispatch({ type: '@matchmaking/getCurrentMapPool', payload: body, meta: { type } })

        // As a slight optimization, we download the whole map pool as soon as we get it. This
        // shouldn't be a prohibitively expensive operation, since our map store checks if a map
        // already exists before attempting to download it.
        for (const map of body.mapInfos) {
          ipcRenderer
            .invoke('mapStoreDownloadMap', map.hash, map.mapData.format, map.mapUrl!)
            ?.catch(err => {
              // This is already logged to our file by the map store, so we just log it to the
              // console for easy visibility during development
              console.error('Error downloading map: ' + err.stack)
            })
        }
      },
      (err: FetchError) => {
        dispatch({
          type: '@matchmaking/getCurrentMapPool',
          payload: err,
          error: true,
          meta: { type },
        })
      },
    )
    .catch(swallowNonBuiltins)
    .finally(() => {
      currentMapPoolLoads.delete(type)
    })
  currentMapPoolLoads.set(type, load)
  return load
}

export function getCurrentMapPool(type: MatchmakingType): ThunkAction {
  return (dispatch, getState) => {
    loadCurrentMapPool(type, dispatch, getState).catch(swallowNonBuiltins)
  }
}

export function updateMatchmakingPreferences<M extends MatchmakingType>(
  matchmakingType: M,
  prefs: Immutable<PartialMatchmakingPreferences & { matchmakingType: M }>,
): ThunkAction {
  return (dispatch, getState) => {
    const key = `${prefs.userId}:${matchmakingType}`
    const requestId = ++nextPreferenceRequestId
    dispatch({
      type: '@matchmaking/updatePreferencesBegin',
      payload: prefs,
      meta: { type: matchmakingType, requestId },
    })
    const body = JSON.stringify(prefs)
    const save = () =>
      fetchJson<GetPreferencesResponse>(apiUrl`matchmaking-preferences/${matchmakingType}`, {
        method: 'POST',
        body,
      })
    const previous = pendingPreferenceSaves.get(key)
    const promise = previous ? previous.catch(() => {}).then(save) : save()
    pendingPreferenceSaves.set(key, promise)

    const clearPendingSave = () => {
      if (pendingPreferenceSaves.get(key) === promise) pendingPreferenceSaves.delete(key)
    }

    dispatch({
      type: '@matchmaking/updatePreferences',
      payload: promise,
      meta: { type: matchmakingType, requestId },
    })

    promise
      .then(payload => {
        clearPendingSave()
        const {
          mapPools: { byType },
        } = getState()

        if (
          !byType.has(matchmakingType) ||
          byType.get(matchmakingType)!.id !== payload.currentMapPoolId
        ) {
          dispatch(getCurrentMapPool(matchmakingType))
        }
      })
      .catch(err => {
        clearPendingSave()
        swallowNonBuiltins(err)
      })
  }
}

export function getMatchmakingSeasons(
  spec: RequestHandlingSpec<GetMatchmakingSeasonsResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await fetchJson<GetMatchmakingSeasonsResponse>(apiUrl`matchmaking/seasons`)

    dispatch({
      type: '@matchmaking/getMatchmakingSeasons',
      payload: result,
    })

    return result
  })
}

export function getMatchmakingBanStatus(
  spec: RequestHandlingSpec<GetMatchmakingBanStatusResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    return await fetchJson<GetMatchmakingBanStatusResponse>(apiUrl`matchmaking/ban-status`)
  })
}

/** The match of the draft this client is in, which every draft request names. */
function currentDraftMatchId(): string {
  const matchId = jotaiStore.get(draftStateAtom)?.matchId
  if (!matchId) {
    throw new Error('No draft is in progress')
  }
  return matchId
}

export function changeDraftRace(
  { race }: { race: RaceChar },
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async (_dispatch, getState) => {
    const generation = jotaiStore.get(draftGenerationAtom)
    await fetchJson<void>(apiUrl`matchmaking/draft/provisional-pick`, {
      method: 'POST',
      body: encodeBodyAsParams<DraftProvisionalPickRequest>({
        matchId: currentDraftMatchId(),
        race,
      }),
    })

    // The server should immediately send an update as well, but just so there is no delay (to
    // avoid weirdness with optimistic updates), we immediately set it here as well
    const draftState = jotaiStore.get(draftStateAtom)
    if (!draftState || jotaiStore.get(draftGenerationAtom) !== generation) {
      return
    }

    const { auth } = getState()

    const index = draftState.ownTeam.players.findIndex(p => p.userId === auth.self?.user.id)
    if (index !== -1) {
      jotaiStore.set(updateProvisionalPickAtom, {
        teamId: draftState.myTeamIndex,
        index,
        race,
      })
    }
  })
}

export function lockInDraftRace(
  { race }: { race: RaceChar },
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async (_dispatch, getState) => {
    const generation = jotaiStore.get(draftGenerationAtom)
    await fetchJson<void>(apiUrl`matchmaking/draft/lock-pick`, {
      method: 'POST',
      body: encodeBodyAsParams<DraftLockPickRequest>({
        matchId: currentDraftMatchId(),
        race,
      }),
    })

    // The server should immediately send an update as well, but just so there is no delay (to
    // avoid weirdness with optimistic updates), we immediately set it here as well
    const draftState = jotaiStore.get(draftStateAtom)
    if (!draftState || jotaiStore.get(draftGenerationAtom) !== generation) {
      return
    }

    const { auth } = getState()

    const index = draftState.ownTeam.players.findIndex(p => p.userId === auth.self?.user.id)
    if (index !== -1) {
      jotaiStore.set(updateLockedPickAtom, {
        teamId: draftState.myTeamIndex,
        index,
        race,
      })
    }
  })
}

export function sendDraftChatMessage(
  { message }: { message: string },
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`matchmaking/draft/chat`, {
      method: 'POST',
      body: encodeBodyAsParams<DraftChatMessageRequest>({
        matchId: currentDraftMatchId(),
        message,
      }),
    })
  })
}

export function openAcceptMatchDialog() {
  return openDialog({ type: DialogType.AcceptMatch, keepOnTop: true })
}

export function closeAcceptMatchDialog() {
  return closeDialog(DialogType.AcceptMatch)
}
