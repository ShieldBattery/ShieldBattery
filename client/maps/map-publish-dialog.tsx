import * as React from 'react'
import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { CombinedError, useMutation, useQuery } from 'urql'
import { Link } from 'wouter'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { urlForMapCompare } from '../../common/map-url'
import { filterColorCodes, SbMapId } from '../../common/maps'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { useHasAnyPermission } from '../admin/admin-permissions'
import { useSelfUser } from '../auth/auth-utils'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { FragmentType, graphql, useFragment } from '../gql'
import {
  MapKind,
  MapPublish_FileFragmentFragment,
  MapPublish_SuggestionFragmentFragment,
  MapPublishAnswerKind,
  MapPublishBlockedReason,
} from '../gql/graphql'
import { TransInterpolation } from '../i18n/i18next'
import { LoadErrorRow } from '../lists/load-error-row'
import { TextButton } from '../material/button'
import { CheckBox } from '../material/check-box'
import { Dialog } from '../material/dialog'
import { EllipsizedText } from '../material/ellipsized-text'
import { RadioButton, RadioGroup } from '../material/radio'
import { SelectOption } from '../material/select/option'
import { Select } from '../material/select/select'
import { push, replace } from '../navigation/routing'
import { LoadingDotsArea } from '../progress/dots'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import {
  bodyLarge,
  bodyMedium,
  bodySmall,
  labelMedium,
  singleLine,
  titleSmall,
} from '../styles/typography'
import { mergedMessage, publishedInMapMessage } from './map-add-file'
import { urlForMapFile } from './map-family-files'
import { MapFileImage } from './map-image'
import { MakeRecommendedCheckBox, useMakeRecommended } from './map-make-recommended'
import { pickOrOnlyChoice } from './map-owner'
import { claimErrorText, errorCode, ownerErrorText, useClaimMapOwner } from './map-owner-actions'
import { publishBlockedReasonText, publishErrorText, publishEvidenceText } from './map-publish'
import { MapTagNames, publishTagsToSend, useMapTagList } from './map-tags'
import { MapTagToggleChips } from './map-tags-dialog'

/** A map suggested as the one a file is a version of, and how alike their files are. */
export const MapPublish_SuggestionFragment = graphql(/* GraphQL */ `
  fragment MapPublish_SuggestionFragment on MapPublishSuggestion {
    id
    similarity
    triggerSimilarity
    sameResources
    family {
      id
      name
    }
    file {
      id
      file {
        id
        ...MapFileImage_FileFragment
      }
    }
  }
`)

/** The file being published or linked. */
export const MapPublish_FileFragment = graphql(/* GraphQL */ `
  fragment MapPublish_FileFragment on SbMap {
    id
    name
    kind
    family {
      id
      name
      current {
        id
      }
      tags {
        id
      }
    }
    file {
      id
      ...MapFileImage_FileFragment
    }
  }
`)

/** What publishing a file would do. */
export const MapPublish_PreviewFragment = graphql(/* GraphQL */ `
  fragment MapPublish_PreviewFragment on MapPublishPreview {
    id
    blockedReason
    needsReview
    canClaim
    existingMap {
      id
      name
      listed
      owner {
        id
      }
    }
    suggestions {
      id
      ...MapPublish_SuggestionFragment
    }
  }
`)

const MapPublishPreviewQuery = graphql(/* GraphQL */ `
  query MapPublishPreview($fileId: SbMapId!) {
    mapPublishPreview(fileId: $fileId) {
      id
      ...MapPublish_PreviewFragment
    }
    # What the views of the file show about its listing, so they all catch up to it once the
    # preview loads
    map(id: $fileId) {
      id
      listed
      publishedAt
      staffPick
      publisher {
        id
        name
      }
      ...MapPublish_FileFragment
    }
  }
`)

const MapLinkSuggestionsQuery = graphql(/* GraphQL */ `
  query MapLinkSuggestions($fileId: SbMapId!) {
    mapLinkSuggestions(fileId: $fileId) {
      id
      ...MapPublish_SuggestionFragment
    }
    map(id: $fileId) {
      id
      ...MapPublish_FileFragment
    }
  }
`)

const PublishMutation = graphql(/* GraphQL */ `
  mutation MapPublish($fileId: SbMapId!, $answer: MapPublishAnswerInput!, $tags: [String!]) {
    mapPublish(fileId: $fileId, answer: $answer, tags: $tags) {
      id
      heldForReview
      file {
        id
        listed
        publishedAt
        publisher {
          id
          name
        }
        family {
          id
          name
        }
      }
      family {
        id
        name
        current {
          id
        }
      }
    }
  }
`)

const LinkMutation = graphql(/* GraphQL */ `
  mutation MapFileLink($fileId: SbMapId!, $familyId: UUID!) {
    mapFileLink(fileId: $fileId, familyId: $familyId) {
      id
      file {
        id
        family {
          id
          name
        }
      }
      family {
        id
        name
        current {
          id
        }
      }
      previousFamily {
        id
      }
    }
  }
`)

const OwnedMapsQuery = graphql(/* GraphQL */ `
  query MapPublishOwnedMaps($owner: SbUserId!) {
    maps(filter: { owner: $owner }, sort: NAME, first: 100) {
      edges {
        node {
          id
          family {
            id
            name
          }
        }
      }
    }
  }
`)

type Suggestion = MapPublish_SuggestionFragmentFragment

/** A listed map the current user owns, which they can add their files to. */
export interface OwnedMap {
  id: string
  name: string
}

/** The listed maps the current user owns, once they've loaded. */
function useOwnedMaps(): ReadonlyArray<OwnedMap> | undefined {
  const selfUser = useSelfUser()
  const [{ data }] = useQuery({
    query: OwnedMapsQuery,
    variables: { owner: selfUser?.id ?? makeSbUserId(0) },
    pause: !selfUser,
    requestPolicy: 'cache-and-network',
    context: NO_SUSPENSE_CONTEXT,
  })
  return data?.maps.edges.map(e => e.node.family)
}

/**
 * The maps the current user owns that a file could join: not the map it's in, and not one of the
 * suggested maps, which the suggestions already offer.
 */
function ownedChoicesFor(
  ownedMaps: ReadonlyArray<OwnedMap> | undefined,
  fileFamilyId: string,
  suggestions: ReadonlyArray<Suggestion>,
): OwnedMap[] {
  return (ownedMaps ?? []).filter(
    m => m.id !== fileFamilyId && !suggestions.some(s => s.family.id === m.id),
  )
}

/**
 * Requests results without suspending: the dialog renders its own loading state. Module-level so
 * the query sees the same context every render.
 */
const NO_SUSPENSE_CONTEXT = { suspense: false }

/** The radio value of the option saying the file isn't a version of any suggested map. */
const NONE_VALUE = 'none'

/** The radio value of the option adding the file to one of the current user's maps. */
const OWNED_VALUE = 'owned'

/** The longest map name the button joining a file to that map names it in. */
const MAX_JOIN_LABEL_NAME_LENGTH = 24

const StyledDialog = styled(Dialog)`
  max-width: 560px;
`

const Layout = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const ErrorText = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
`

const BodyText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface);
  overflow-wrap: anywhere;
`

const MutedText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const Pair = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 200px));
  justify-content: center;
  gap: 16px;
`

const PairSide = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 4px;
`

const PairImage = styled.div`
  width: 100%;
  aspect-ratio: 1;
  margin-bottom: 4px;
  overflow: hidden;

  border-radius: 6px;
  background-color: var(--theme-container-low);
`

const PairLabel = styled.div`
  ${labelMedium};
  ${singleLine};
  color: var(--theme-on-surface-variant);
`

const PairName = styled(EllipsizedText)`
  ${titleSmall};
  color: var(--theme-on-surface);
`

const TagsField = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const TagsLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const EvidenceLine = styled.div`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
  text-align: center;
`

/** Sits over the radio button's input, which otherwise takes every click on its row. */
const CompareLink = styled(Link)`
  position: relative;
  z-index: 1;
`

const SuggestionRow = styled.div`
  width: 100%;
  min-width: 0;
  padding-block: 4px;

  display: flex;
  align-items: center;
  gap: 12px;
`

const SuggestionImage = styled.div`
  width: 64px;
  height: 64px;
  flex-shrink: 0;
  overflow: hidden;

  border-radius: 4px;
  background-color: var(--theme-container-low);
`

const SuggestionText = styled.div`
  flex: 1 1 auto;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

const SuggestionName = styled(EllipsizedText)`
  ${titleSmall};
`

const SuggestionMeta = styled.div`
  ${bodySmall};
  ${singleLine};
  color: var(--theme-on-surface-variant);
`

/** Why a map is suggested, and a link comparing its file with the file being published. */
function Evidence({
  suggestion,
  fileId,
  close,
}: {
  suggestion: Suggestion
  fileId: SbMapId
  close: () => void
}) {
  const { t } = useTranslation()
  return (
    <>
      {publishEvidenceText(suggestion, t)}
      {' · '}
      <CompareLink href={urlForMapCompare(suggestion.file.id, fileId)} onClick={close}>
        {t('maps.files.compare', 'Compare')}
      </CompareLink>
    </>
  )
}

/** A suggested map as a row of a radio list: its file's image, its name and the evidence. */
function SuggestionOption({
  suggestion,
  fileId,
  close,
}: {
  suggestion: Suggestion
  fileId: SbMapId
  close: () => void
}) {
  const name = filterColorCodes(suggestion.family.name)
  return (
    <SuggestionRow>
      <SuggestionImage>
        <MapFileImage file={suggestion.file.file} name={name} size={64} forceAspectRatio={1} />
      </SuggestionImage>
      <SuggestionText>
        <SuggestionName text={name} />
        <SuggestionMeta>
          <Evidence suggestion={suggestion} fileId={fileId} close={close} />
        </SuggestionMeta>
      </SuggestionText>
    </SuggestionRow>
  )
}

/**
 * The suggested maps to pick from, by their map's id, plus (with `noneLabel`) an option saying
 * it's none of them.
 */
function SuggestionList({
  suggestions,
  fileId,
  value,
  noneLabel,
  ownedLabel,
  disabled,
  onChange,
  close,
}: {
  suggestions: ReadonlyArray<Suggestion>
  fileId: SbMapId
  value: string | undefined
  noneLabel?: string
  /** With this set, the list offers adding the file to one of the current user's maps. */
  ownedLabel?: string
  disabled: boolean
  onChange: (value: string) => void
  close: () => void
}) {
  return (
    <RadioGroup value={value} dense={true} onChange={e => onChange(e.target.value)}>
      {[
        ...suggestions.map(s => (
          <RadioButton
            key={s.family.id}
            value={s.family.id}
            label={<SuggestionOption suggestion={s} fileId={fileId} close={close} />}
            disabled={disabled}
          />
        )),
        ownedLabel ? (
          <RadioButton
            key={OWNED_VALUE}
            value={OWNED_VALUE}
            label={ownedLabel}
            disabled={disabled}
          />
        ) : null,
        noneLabel ? (
          <RadioButton key={NONE_VALUE} value={NONE_VALUE} label={noneLabel} disabled={disabled} />
        ) : null,
      ]}
    </RadioGroup>
  )
}

/** Picks which of the current user's maps a file joins. */
function OwnedMapSelect({
  ownedMaps,
  value,
  disabled,
  onChange,
}: {
  ownedMaps: ReadonlyArray<OwnedMap>
  value: string | undefined
  disabled: boolean
  onChange: (familyId: string) => void
}) {
  const { t } = useTranslation()
  return (
    <Select
      label={t('maps.publish.ownedMap', 'Your map')}
      value={value}
      dense={true}
      allowErrors={false}
      disabled={disabled}
      onChange={onChange}>
      {ownedMaps.map(m => (
        <SelectOption key={m.id} value={m.id} text={filterColorCodes(m.name)} />
      ))}
    </Select>
  )
}

/** The file being published next to the one suggested map's file. */
function SuggestionPair({
  file,
  suggestion,
  close,
}: {
  file: MapPublish_FileFragmentFragment
  suggestion: Suggestion
  close: () => void
}) {
  const { t } = useTranslation()
  const fileName = filterColorCodes(file.name)
  const mapName = filterColorCodes(suggestion.family.name)
  return (
    <>
      <Pair>
        <PairSide>
          <PairImage>
            <MapFileImage file={file.file} name={fileName} size={256} forceAspectRatio={1} />
          </PairImage>
          <PairLabel>{t('maps.publish.yourFile', 'Your upload')}</PairLabel>
          <PairName text={fileName} />
        </PairSide>
        <PairSide>
          <PairImage>
            <MapFileImage
              file={suggestion.file.file}
              name={mapName}
              size={256}
              forceAspectRatio={1}
            />
          </PairImage>
          <PairLabel>{t('maps.publish.inCatalog', 'Already published')}</PairLabel>
          <PairName text={mapName} />
        </PairSide>
      </Pair>
      <EvidenceLine>
        <Evidence suggestion={suggestion} fileId={file.id} close={close} />
      </EvidenceLine>
    </>
  )
}

/** How the publisher answers whether a file is a version of a suggested map. */
export interface PublishAnswer {
  kind: MapPublishAnswerKind
  /**
   * The suggested map the answer is about. For `KEEP`, the map the file is already in, if that has
   * listed files.
   */
  family?: { id: string; name: string }
}

/** What else happens when a file is published. */
export interface PublishOptions {
  /**
   * Whether the file becomes the recommended file of the map it's published in, which the current user
   * can pick.
   */
  makeRecommended: boolean
  /** Whether the current user becomes the maker of the file's map. */
  claim: boolean
  /** The tags to give the file's map, or null to leave them as they are. */
  tags: string[] | null
}

export interface PublishDialogContentsProps {
  /** What publishing the file would do. Unset while that's loading or if it failed to load. */
  preview?: FragmentType<typeof MapPublish_PreviewFragment>
  /** The file being published. Unset while it's loading or if it failed to load. */
  file?: FragmentType<typeof MapPublish_FileFragment>
  /** Whether loading the preview or file failed, rather than still being underway. */
  loadFailed?: boolean
  /** Tries loading the preview and file again. */
  onRetry?: () => void
  /** The listed maps the current user owns, which the file can join. */
  ownedMaps?: ReadonlyArray<OwnedMap>
  /** The server's list of map tags, once loaded. */
  tagList?: ReadonlyArray<{ id: string; kind: MapKind } & MapTagNames>
  /** Whether a publish is being sent. */
  sending: boolean
  /** Why the last publish failed, if it did. */
  errorMessage?: string
  onPublish: (answer: PublishAnswer, options: PublishOptions) => void
  onCancel: () => void
  close: () => void
}

/**
 * What the publish dialog shows for a file: a loading (or load failure) state until it knows what
 * publishing it would do, then why it can't be published, or the question of whether it's a
 * version of a map that's already listed. It's all one dialog, so that it stays mounted as the
 * state changes.
 */
export function PublishDialogContents({
  preview: previewRef,
  file: fileRef,
  loadFailed = false,
  onRetry = () => {},
  ownedMaps,
  tagList,
  sending,
  errorMessage,
  onPublish,
  onCancel,
  close,
}: PublishDialogContentsProps) {
  const { t } = useTranslation()
  const preview = useFragment(MapPublish_PreviewFragment, previewRef)
  const file = useFragment(MapPublish_FileFragment, fileRef)
  const suggestions = useFragment(MapPublish_SuggestionFragment, preview?.suggestions)
  const [chosen, setChosen] = useState<string>()
  const [ownedPick, setOwnedPick] = useState<string>()
  const [makeRecommended, setMakeRecommended] = useState(true)
  const [claim, setClaim] = useState(false)
  const [pickedTags, setPickedTags] = useState<string[]>()
  const selfUser = useSelfUser()
  const canManageMaps = useHasAnyPermission('manageMaps')

  const title = t('maps.publish.title', 'Publish map')
  if (!preview || !file || !suggestions) {
    return (
      <StyledDialog title={title} onCancel={onCancel} showCloseButton={true}>
        <LoadingBody failed={loadFailed} onRetry={onRetry} />
      </StyledDialog>
    )
  }

  const initialTags = file.family.tags.map(tag => tag.id)
  const selectedTags = pickedTags ?? initialTags
  const tagOptions = tagList?.filter(tag => tag.kind === file.kind) ?? []

  const fileName = filterColorCodes(file.name)
  const isOwned = (familyId: string | undefined) =>
    !!familyId && !!ownedMaps?.some(m => m.id === familyId)
  const ownedChoices = ownedChoicesFor(ownedMaps, file.family.id, suggestions)
  // A choice of a suggestion that's no longer offered (after the suggestions were reloaded) is no
  // choice at all
  const chosenValue =
    chosen === NONE_VALUE ||
    (chosen === OWNED_VALUE && ownedChoices.length > 0) ||
    suggestions.some(s => s.family.id === chosen)
      ? chosen
      : undefined
  const chosenSuggestion = suggestions.find(s => s.family.id === chosenValue)
  // A lone owned map starts out picked
  const ownedPickId = pickOrOnlyChoice(
    ownedChoices.map(m => m.id),
    ownedPick,
  )
  const chosenOwned =
    chosenValue === OWNED_VALUE ? ownedChoices.find(m => m.id === ownedPickId) : undefined

  const answerFor = (kind: MapPublishAnswerKind, suggestion?: Suggestion): PublishAnswer => ({
    kind,
    family: suggestion ? { id: suggestion.family.id, name: suggestion.family.name } : undefined,
  })
  // Whether the publisher picks where the file goes from a list, rather than with the buttons
  const choosesFromList =
    !preview.blockedReason &&
    !preview.existingMap &&
    (suggestions.length > 1 || ownedChoices.length > 0)
  // The published map the file is already in, unlike one whose first version is being published
  const listedMap = preview.existingMap?.listed ? preview.existingMap : undefined
  // Whether publishing makes the file the only listed file of its map, which can then get tags: none
  // of its map's other files is listed, and where a list picks the answer, the option chosen keeps
  // the file as a map of its own (with nothing chosen yet, or a map to join chosen, it doesn't). The
  // picked tags are kept while the row is hidden.
  const offersTags =
    !preview.blockedReason && !listedMap && (!choosesFromList || chosenValue === NONE_VALUE)
  // Not offered while the buttons ask whether the file is a version of someone's map: only one of
  // the answers would make the publisher its maker
  const offersClaim = preview.canClaim && (choosesFromList ? offersTags : !suggestions.length)
  // The only listed file of a map is its recommended one anyway
  const picksRecommended =
    !preview.blockedReason &&
    !!listedMap &&
    (canManageMaps || (!!selfUser && listedMap.owner?.id === selfUser.id))
  const publishAs = (answer: PublishAnswer) =>
    onPublish(answer, {
      makeRecommended:
        makeRecommended &&
        (picksRecommended ||
          (answer.kind === MapPublishAnswerKind.Join && isOwned(answer.family?.id))),
      claim: answer.kind === MapPublishAnswerKind.Keep && offersClaim && claim,
      tags: offersTags ? publishTagsToSend(answer.kind, initialTags, selectedTags) : null,
    })
  /** The map the file would join, which offers making it the recommended file if it's owned. */
  let joinTarget: string | undefined
  const button = (key: string, label: string, onClick: () => void, disabled = false) => (
    <TextButton key={key} label={label} disabled={sending || disabled} onClick={onClick} />
  )
  const cancelButton = button('cancel', t('common.actions.cancel', 'Cancel'), onCancel)
  const publishLabel = t('maps.publish.publish', 'Publish')
  const keepButton = button('publish', publishLabel, () =>
    publishAs(answerFor(MapPublishAnswerKind.Keep)),
  )

  let body: React.ReactNode
  let buttons: React.ReactNode[]
  if (preview.blockedReason) {
    body = <BodyText>{publishBlockedReasonText(preview.blockedReason, t)}</BodyText>
    buttons = [button('close', t('common.actions.close', 'Close'), onCancel)]
    if (preview.blockedReason === MapPublishBlockedReason.AlreadyListed) {
      buttons.push(
        button('view', t('maps.catalog.viewMap', 'View map'), () => {
          close()
          push(urlForMapFile(file.family, file.id))
        }),
      )
    }
  } else if (listedMap) {
    const mapName = filterColorCodes(listedMap.name)
    body = (
      <BodyText>
        <Trans t={t} i18nKey='maps.publish.existingMap'>
          This version is part of <strong>{{ mapName } as TransInterpolation}</strong> and will be
          published with it.
        </Trans>
      </BodyText>
    )
    buttons = [
      cancelButton,
      button('publish', publishLabel, () =>
        publishAs({ kind: MapPublishAnswerKind.Keep, family: listedMap }),
      ),
    ]
  } else if (preview.existingMap || (!suggestions.length && !ownedChoices.length)) {
    body = (
      <BodyText>
        <Trans t={t} i18nKey='maps.publish.ownPage'>
          <strong>{{ fileName } as TransInterpolation}</strong> will be published with its own map
          page.
        </Trans>
      </BodyText>
    )
    buttons = [cancelButton, keepButton]
  } else if (suggestions.length === 1 && !ownedChoices.length) {
    const suggestion = suggestions[0]
    const mapName = filterColorCodes(suggestion.family.name)
    joinTarget = suggestion.family.id
    body = (
      <>
        <BodyText>
          <Trans t={t} i18nKey='maps.publish.oneSuggestion'>
            This looks like a version of <strong>{{ mapName } as TransInterpolation}</strong>. Is
            it?
          </Trans>
        </BodyText>
        <SuggestionPair file={file} suggestion={suggestion} close={close} />
      </>
    )
    buttons = [
      button('unsure', t('maps.publish.notSure', 'Not sure'), () =>
        publishAs(answerFor(MapPublishAnswerKind.Unsure, suggestion)),
      ),
      button('keep', t('maps.publish.separateMap', "No, it's a separate map"), () =>
        publishAs(answerFor(MapPublishAnswerKind.Keep)),
      ),
      button(
        'join',
        [...mapName].length > MAX_JOIN_LABEL_NAME_LENGTH
          ? t('maps.publish.join', 'Yes, add it')
          : t('maps.publish.joinNamed', 'Yes, add it to {{mapName}}', { mapName }),
        () => publishAs(answerFor(MapPublishAnswerKind.Join, suggestion)),
      ),
    ]
  } else {
    joinTarget = chosenOwned?.id ?? chosenSuggestion?.family.id
    body = (
      <>
        <BodyText>
          {suggestions.length
            ? t('maps.publish.manySuggestions', 'Is this a version of one of these maps?')
            : t('maps.publish.whereToList', 'Where should this version be published?')}
        </BodyText>
        <SuggestionList
          suggestions={suggestions}
          fileId={file.id}
          value={chosenValue}
          noneLabel={
            suggestions.length
              ? t('maps.publish.noneOfThese', "None of these, it's a separate map")
              : t('maps.publish.ownPageOption', 'Publish as its own map')
          }
          ownedLabel={
            ownedChoices.length
              ? t('maps.publish.ownedOption', 'Add to one of your maps')
              : undefined
          }
          disabled={sending}
          onChange={setChosen}
          close={close}
        />
        {chosenValue === OWNED_VALUE ? (
          <OwnedMapSelect
            ownedMaps={ownedChoices}
            value={chosenOwned?.id}
            disabled={sending}
            onChange={setOwnedPick}
          />
        ) : null}
      </>
    )
    buttons = [cancelButton]
    if (suggestions.length) {
      buttons.push(
        button('unsure', t('maps.publish.notSure', 'Not sure'), () =>
          // Without a suggestion picked, staff check the likeliest one
          publishAs(answerFor(MapPublishAnswerKind.Unsure, chosenSuggestion ?? suggestions[0])),
        ),
      )
    }
    buttons.push(
      button(
        'publish',
        publishLabel,
        () => {
          if (chosenOwned) {
            publishAs({ kind: MapPublishAnswerKind.Join, family: chosenOwned })
          } else if (chosenSuggestion) {
            publishAs(answerFor(MapPublishAnswerKind.Join, chosenSuggestion))
          } else {
            publishAs(answerFor(MapPublishAnswerKind.Keep))
          }
        },
        !chosenValue || (chosenValue === OWNED_VALUE && !chosenOwned),
      ),
    )
  }

  return (
    <StyledDialog title={title} buttons={buttons} onCancel={onCancel} showCloseButton={true}>
      <Layout>
        {errorMessage ? <ErrorText>{errorMessage}</ErrorText> : null}
        {body}
        {picksRecommended || isOwned(joinTarget) ? (
          <MakeRecommendedCheckBox
            checked={makeRecommended}
            disabled={sending}
            onChange={setMakeRecommended}
          />
        ) : null}
        {offersClaim ? (
          <CheckBox
            label={t('maps.owner.claimMenuItem', 'I made this map')}
            checked={claim}
            disabled={sending}
            onChange={e => setClaim(e.target.checked)}
          />
        ) : null}
        {preview.needsReview && !preview.blockedReason ? (
          <MutedText>
            {t(
              'maps.publish.needsReview',
              "Staff will review this map's name and description before it's published.",
            )}
          </MutedText>
        ) : null}
        {offersTags && tagOptions.length ? (
          <TagsField>
            <TagsLabel>{t('maps.tags.filter', 'Tags')}</TagsLabel>
            <MapTagToggleChips
              options={tagOptions}
              selected={selectedTags}
              disabled={sending}
              onChange={setPickedTags}
            />
          </TagsField>
        ) : null}
      </Layout>
    </StyledDialog>
  )
}

/**
 * What a dialog's body shows while what it asks about is loading, or failed to load. It has no
 * dialog of its own: the dialog stays the same element across the states, so it isn't remounted
 * (and its entrance animation replayed) when the data arrives.
 */
function LoadingBody({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const { t } = useTranslation()
  return failed ? (
    <LoadErrorRow message={t('maps.page.loadError', "Couldn't load this map")} onRetry={onRetry} />
  ) : (
    <LoadingDotsArea />
  )
}

/**
 * Holds on to a value once `hold` is called, until `release` is. A dialog whose answer changes
 * what its own queries return stays on screen while it closes, and would otherwise show whatever
 * the queries say after the change (a map that's gone, a preview that now says it's already
 * listed). Holding keeps showing what the dialog showed when the answer was sent.
 */
function useHeld<T>(value: T): [shown: T, hold: () => void, release: () => void] {
  const [held, setHeld] = useState<{ value: T }>()
  return [held ? held.value : value, () => setHeld({ value }), () => setHeld(undefined)]
}

export interface MapPublishDialogProps extends CommonDialogProps {
  fileId: SbMapId
  /** The file the map's page currently shows, if the dialog was opened from a map's page. */
  selectedId?: SbMapId
}

/**
 * Publishes a file: lists it in the catalog, after asking whether it's a version of a map that's
 * already listed when it looks like one.
 */
export function MapPublishDialog({ fileId, selectedId, onCancel, close }: MapPublishDialogProps) {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()
  const [{ data: liveData, error: liveError }, refetch] = useQuery({
    query: MapPublishPreviewQuery,
    variables: { fileId },
    requestPolicy: 'network-only',
    context: NO_SUSPENSE_CONTEXT,
  })
  const liveOwnedMaps = useOwnedMaps()
  const liveTagList = useMapTagList()
  const [{ data, error, ownedMaps, tagList }, hold, release] = useHeld({
    data: liveData,
    error: liveError,
    ownedMaps: liveOwnedMaps,
    tagList: liveTagList,
  })
  const file = useFragment(MapPublish_FileFragment, data?.map)
  const [{ fetching: sending }, publish] = useMutation(PublishMutation)
  const makeFileRecommended = useMakeRecommended()
  const [claimOwner] = useClaimMapOwner()
  const [errorMessage, setErrorMessage] = useState<string>()

  const reload = () => refetch({ requestPolicy: 'network-only' })

  /** Says why the file's map, now published, didn't get the current user as its maker. */
  const claimAfterPublish = async (familyId: string): Promise<string | undefined> => {
    try {
      await claimOwner(familyId)
      return undefined
    } catch (err) {
      return err instanceof CombinedError ? claimErrorText(err, t) : ownerErrorText(t)
    }
  }

  const onPublish = (answer: PublishAnswer, { makeRecommended, claim, tags }: PublishOptions) => {
    // The file's map as it was when the answer was sent
    const sentFamilyId = file?.family.id
    setErrorMessage(undefined)
    hold()
    publish({ fileId, answer: { kind: answer.kind, familyId: answer.family?.id }, tags })
      .then(async result => {
        if (result.error || !result.data) {
          release()
          const code = result.error ? errorCode(result.error) : undefined
          setErrorMessage(publishErrorText(code, t, tags !== null))
          if (code === 'NOT_SUGGESTED') {
            reload()
          }
          return
        }

        const published = result.data.mapPublish
        const mapName = filterColorCodes(answer.family?.name ?? '')
        close()
        // The page showing the file follows it into the map it's in now. Its old URL no longer shows
        // the file, so it doesn't stay in the history.
        if (selectedId === fileId && published.family.id !== sentFamilyId) {
          replace(urlForMapFile(published.family, fileId))
        }

        let message: string
        if (published.heldForReview) {
          message = t(
            'maps.publish.heldForReview',
            'Sent to staff for review. It will be published once approved.',
          )
        } else if (answer.family && answer.kind !== MapPublishAnswerKind.Unsure) {
          const recommended = await makeFileRecommended(
            fileId,
            makeRecommended && published.file.listed && published.family.id === answer.family.id,
          )
          message = publishedInMapMessage({ mapName, recommended }, t)
        } else if (answer.kind === MapPublishAnswerKind.Unsure) {
          message = t(
            'maps.publish.publishedUnsure',
            "Published. Staff will check whether it's a version of {{mapName}}.",
            { mapName },
          )
        } else {
          const claimError = claim ? await claimAfterPublish(published.family.id) : undefined
          message = claimError ?? t('maps.publish.published', 'Published')
        }
        snackbarController.showSnackbar(message)
      })
      .catch(swallowNonBuiltins)
  }

  return (
    <PublishDialogContents
      preview={data?.mapPublishPreview ?? undefined}
      file={data?.map ?? undefined}
      loadFailed={!!error || !!data}
      onRetry={reload}
      ownedMaps={ownedMaps}
      tagList={tagList}
      sending={sending}
      errorMessage={errorMessage}
      onPublish={onPublish}
      onCancel={onCancel}
      close={close}
    />
  )
}

export interface MapFileLinkDialogProps extends CommonDialogProps {
  fileId: SbMapId
  /** The file the map's page currently shows, if the dialog was opened from a map's page. */
  selectedId?: SbMapId
}

/**
 * Adds a file its publisher listed as a map of its own to one of the maps it looks like a version
 * of.
 */
export function MapFileLinkDialog({ fileId, selectedId, onCancel, close }: MapFileLinkDialogProps) {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()
  const [{ data: liveData, error: liveError }, refetch] = useQuery({
    query: MapLinkSuggestionsQuery,
    variables: { fileId },
    requestPolicy: 'network-only',
    context: NO_SUSPENSE_CONTEXT,
  })
  const liveOwnedMaps = useOwnedMaps()
  const [{ data, error, ownedMaps }, hold, release] = useHeld({
    data: liveData,
    error: liveError,
    ownedMaps: liveOwnedMaps,
  })
  const suggestions = useFragment(MapPublish_SuggestionFragment, data?.mapLinkSuggestions)
  const linkedFile = useFragment(MapPublish_FileFragment, data?.map)
  const [{ fetching: sending }, link] = useMutation(LinkMutation)
  const makeFileRecommended = useMakeRecommended()
  const [chosen, setChosen] = useState<string>()
  const [ownedPick, setOwnedPick] = useState<string>()
  const [makeRecommended, setMakeRecommended] = useState(true)
  const [errorMessage, setErrorMessage] = useState<string>()

  const title = t('maps.publish.linkTitle', 'Merge into another map')
  const reload = () => refetch({ requestPolicy: 'network-only' })
  if (!suggestions || !data?.map || !linkedFile) {
    return (
      <StyledDialog title={title} onCancel={onCancel} showCloseButton={true}>
        <LoadingBody failed={!!error || !!data} onRetry={reload} />
      </StyledDialog>
    )
  }

  const ownedChoices = ownedChoicesFor(ownedMaps, linkedFile.family.id, suggestions)
  if (!suggestions.length && !ownedChoices.length) {
    return (
      <StyledDialog
        title={title}
        buttons={[
          <TextButton key='close' label={t('common.actions.close', 'Close')} onClick={onCancel} />,
        ]}
        onCancel={onCancel}
        showCloseButton={true}>
        <BodyText>
          {t(
            'maps.publish.noLinkSuggestions',
            'No similar maps found. If this belongs with another map, use Report a problem so staff can merge them.',
          )}
        </BodyText>
      </StyledDialog>
    )
  }

  // A choice of a suggestion that's no longer offered (after the suggestions were reloaded) is no
  // choice at all. A lone choice starts out chosen.
  let chosenValue: string | undefined
  if (chosen === OWNED_VALUE && ownedChoices.length) {
    chosenValue = OWNED_VALUE
  } else if (suggestions.some(s => s.family.id === chosen)) {
    chosenValue = chosen
  } else if (chosen === undefined && suggestions.length === 1 && !ownedChoices.length) {
    chosenValue = suggestions[0].family.id
  } else if (chosen === undefined && !suggestions.length) {
    chosenValue = OWNED_VALUE
  }
  // A lone owned map starts out picked
  const ownedPickId = pickOrOnlyChoice(
    ownedChoices.map(m => m.id),
    ownedPick,
  )
  const target: OwnedMap | undefined =
    chosenValue === OWNED_VALUE
      ? ownedChoices.find(m => m.id === ownedPickId)
      : suggestions.find(s => s.family.id === chosenValue)?.family
  const targetOwned = !!target && !!ownedMaps?.some(m => m.id === target.id)

  const onLink = () => {
    if (!target) {
      return
    }
    setErrorMessage(undefined)
    hold()
    link({ fileId, familyId: target.id })
      .then(async result => {
        if (result.error || !result.data) {
          release()
          const code = result.error ? errorCode(result.error) : undefined
          setErrorMessage(publishErrorText(code, t))
          if (code === 'NOT_SUGGESTED') {
            reload()
          }
          return
        }

        const moved = result.data.mapFileLink
        close()
        // The file's old URL no longer shows it, so it doesn't stay in the history
        if (selectedId === fileId) {
          replace(urlForMapFile(moved.family, fileId))
        }
        const recommended = await makeFileRecommended(fileId, targetOwned && makeRecommended)
        snackbarController.showSnackbar(mergedMessage({ mapName: target.name, recommended }, t))
      })
      .catch(swallowNonBuiltins)
  }

  const buttons = [
    <TextButton
      key='cancel'
      label={t('common.actions.cancel', 'Cancel')}
      disabled={sending}
      onClick={onCancel}
    />,
    <TextButton
      key='link'
      label={t('maps.publish.link', 'Merge')}
      disabled={sending || !target}
      onClick={onLink}
    />,
  ]

  return (
    <StyledDialog title={title} buttons={buttons} onCancel={onCancel} showCloseButton={true}>
      <Layout>
        {errorMessage ? <ErrorText>{errorMessage}</ErrorText> : null}
        <SuggestionList
          suggestions={suggestions}
          fileId={fileId}
          value={chosenValue}
          ownedLabel={
            ownedChoices.length
              ? t('maps.publish.mergeOwnedOption', 'Merge into one of your maps')
              : undefined
          }
          disabled={sending}
          onChange={setChosen}
          close={close}
        />
        {chosenValue === OWNED_VALUE ? (
          <OwnedMapSelect
            ownedMaps={ownedChoices}
            value={target?.id}
            disabled={sending}
            onChange={setOwnedPick}
          />
        ) : null}
        {targetOwned ? (
          <MakeRecommendedCheckBox
            checked={makeRecommended}
            disabled={sending}
            onChange={setMakeRecommended}
          />
        ) : null}
      </Layout>
    </StyledDialog>
  )
}

export interface MapFileUnlinkDialogProps extends CommonDialogProps {
  /** The name of the file to take out of its map. */
  fileName: string
  /** The name of the map it's in. */
  mapName: string
  /** Takes the file out of its map once the user confirms. */
  onConfirm: () => void
}

/** Confirms taking a file its publisher listed out of a map holding other files. */
export function MapFileUnlinkDialog({
  fileName: rawFileName,
  mapName: rawMapName,
  onConfirm,
  onCancel,
  close,
}: MapFileUnlinkDialogProps) {
  const { t } = useTranslation()
  const fileName = filterColorCodes(rawFileName)
  const mapName = filterColorCodes(rawMapName)

  const buttons = [
    <TextButton key='cancel' label={t('common.actions.cancel', 'Cancel')} onClick={onCancel} />,
    <TextButton
      key='confirm'
      label={t('common.actions.remove', 'Remove')}
      onClick={() => {
        close()
        onConfirm()
      }}
    />,
  ]

  return (
    <StyledDialog
      title={t('maps.publish.unlinkTitle', 'Remove from this map')}
      buttons={buttons}
      onCancel={onCancel}>
      <BodyText>
        <Trans t={t} i18nKey='maps.publish.unlinkText'>
          Remove <strong>{{ fileName } as TransInterpolation}</strong> from{' '}
          <strong>{{ mapName } as TransInterpolation}</strong>? It will become its own map.
        </Trans>
      </BodyText>
    </StyledDialog>
  )
}
