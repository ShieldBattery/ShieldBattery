import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useMutation, useQuery } from 'urql'
import { Link } from 'wouter'
import { urlForMap, urlForMapCompare } from '../../common/map-url'
import { filterColorCodes, makeMapFamilyId, SbMapId } from '../../common/maps'
import { graphql } from '../gql'
import { TransInterpolation } from '../i18n/i18next'
import { MaterialIcon } from '../icons/material/material-icon'
import { OutlinedButton } from '../material/button'
import { Card } from '../material/card'
import { push } from '../navigation/routing'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { bodyMedium } from '../styles/typography'
import { useIsSeparateMap } from './known-map-saves'
import { urlForMapFile } from './map-family-files'
import { MapFileImage } from './map-image'
import { errorCode } from './map-owner-actions'
import { publishErrorText, publishEvidenceText, publishGenericErrorText } from './map-publish'
import {
  SuggestionImage,
  SuggestionMeta,
  SuggestionRow,
  SuggestionText,
} from './map-suggestion-parts'

const MapVersionSuggestionQuery = graphql(/* GraphQL */ `
  query MapVersionSuggestion($fileId: SbMapId!) {
    mapVersionSuggestion(fileId: $fileId) {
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
  }
`)

const MapVersionSuggestionLinkMutation = graphql(/* GraphQL */ `
  mutation MapVersionSuggestionLink($fileId: SbMapId!, $familyId: UUID!) {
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

/**
 * Requests results without suspending: the page is shown without a suggestion until there is one.
 * Module-level so the query sees the same context every render.
 */
const NO_SUSPENSE_CONTEXT = { suspense: false }

const SuggestionCard = styled(Card)`
  padding: 8px 16px 8px 12px;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;

  & > ${SuggestionRow} {
    width: auto;
    /* The button moves under the text where there's too little room for both */
    flex: 1 1 320px;
  }
`

const Title = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface);
  overflow-wrap: anywhere;
`

/**
 * Suggests adding a file that the viewer uploaded to another of their maps, if it looks like a new
 * version of that map. Only for an unlisted file that's the only one of its map and that the viewer
 * was the first to upload, and not for one they kept out of a map before uploading it.
 */
export function MapVersionSuggestion({ fileId }: { fileId: SbMapId }) {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()
  const isSeparate = useIsSeparateMap(fileId)
  // Never from the cache, which could suggest a map that the file was taken out of since
  const [{ data, fetching }] = useQuery({
    query: MapVersionSuggestionQuery,
    variables: { fileId },
    pause: isSeparate,
    requestPolicy: 'network-only',
    context: NO_SUSPENSE_CONTEXT,
  })
  const [, link] = useMutation(MapVersionSuggestionLinkMutation)
  const [adding, setAdding] = useState(false)

  const suggestion = isSeparate || fetching ? undefined : data?.mapVersionSuggestion
  if (!suggestion) {
    return null
  }

  const { family, file } = suggestion
  const mapName = filterColorCodes(family.name)
  const onAdd = () => {
    setAdding(true)
    link({ fileId, familyId: family.id })
      .then(result => {
        setAdding(false)
        if (result.error || !result.data) {
          snackbarController.showSnackbar(
            publishErrorText(result.error ? errorCode(result.error) : undefined, t),
          )
          return
        }
        push(urlForMapFile(result.data.mapFileLink.family, fileId))
        snackbarController.showSnackbar(
          t('maps.publish.linked', 'Added to {{mapName}}', { mapName }),
        )
      })
      .catch(() => {
        setAdding(false)
        snackbarController.showSnackbar(publishGenericErrorText(t))
      })
  }

  return (
    <SuggestionCard>
      <SuggestionRow>
        <SuggestionImage>
          <MapFileImage file={file.file} name={mapName} size={64} forceAspectRatio={1} />
        </SuggestionImage>
        <SuggestionText>
          <Title>
            <Trans t={t} i18nKey='maps.page.versionSuggestion'>
              Looks like a new version of{' '}
              <Link href={urlForMap(makeMapFamilyId(family.id), family.name)}>
                {{ mapName } as TransInterpolation}
              </Link>
            </Trans>
          </Title>
          <SuggestionMeta>
            {publishEvidenceText(suggestion, t)}
            {' · '}
            <Link href={urlForMapCompare(file.id, fileId)}>
              {t('maps.files.compare', 'Compare')}
            </Link>
          </SuggestionMeta>
        </SuggestionText>
      </SuggestionRow>
      <OutlinedButton
        label={t('maps.page.addToSuggestedMap', 'Add to that map')}
        iconStart={<MaterialIcon icon='merge' />}
        disabled={adding}
        onClick={onAdd}
      />
    </SuggestionCard>
  )
}
