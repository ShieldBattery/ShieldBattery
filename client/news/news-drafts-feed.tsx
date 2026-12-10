import { ResultOf } from '@graphql-typed-document-node/core'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useQuery } from 'urql'
import { useSelfPermissions } from '../auth/auth-utils'
import { graphql } from '../gql'
import { HomeSection, HomeSectionTitle } from '../home/home-section'
import { useFormat } from '../i18n/locale-formats'
import { useButtonState } from '../material/button'
import { EllipsizedText } from '../material/ellipsized-text'
import { LinkButton } from '../material/link-button'
import { Ripple } from '../material/ripple'
import { useNow } from '../react/date-hooks'
import { titleMedium, titleSmall } from '../styles/typography'
import { newsDateFormat } from './news-image'
import { getPostStatus, PostStatus } from './news-post-status'
import { NewsPostStatusLabel } from './news-post-status-label'
import { useLocalizedNewsPost } from './news-post-translations'
import { urlForNewsPost } from './news-url'

const NewsDraftsFeedQuery = graphql(/* GraphQL */ `
  query NewsDraftsFeed {
    newsPosts(includeUnpublished: true, first: 10) {
      edges {
        node {
          id
          title
          translations {
            language
            title
          }
          publishedAt
        }
      }
    }
  }
`)

type DraftsFeedPost = ResultOf<typeof NewsDraftsFeedQuery>['newsPosts']['edges'][number]['node']

const EntriesList = styled.div`
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr) max-content;

  align-items: center;
  column-gap: 16px;
`

export function NewsDraftsFeed() {
  const { t } = useTranslation()
  const perms = useSelfPermissions()
  const canManage = !!perms?.manageNews
  const now = useNow(60_000)
  const [{ data }] = useQuery({
    query: NewsDraftsFeedQuery,
    pause: !canManage,
    requestPolicy: 'cache-and-network',
  })

  if (!canManage) {
    return null
  }

  const entries = (data?.newsPosts.edges ?? [])
    .map(e => ({ post: e.node, status: getPostStatus(e.node.publishedAt, now) }))
    .filter(entry => entry.status.kind !== 'published')
  if (entries.length === 0) {
    return null
  }

  return (
    <HomeSection data-testid='news-drafts-feed'>
      <HomeSectionTitle>
        {t('news.draftsAndScheduledTitle', 'Drafts and scheduled')}
      </HomeSectionTitle>
      <EntriesList>
        {entries.map(({ post, status }) => (
          <DraftsFeedEntry key={post.id} post={post} status={status} />
        ))}
      </EntriesList>
    </HomeSection>
  )
}

const EntryRoot = styled(LinkButton)`
  position: relative;

  margin-inline: -8px;
  padding-block: 4px;
  padding-inline: 8px;

  display: grid;
  grid-template-columns: subgrid;
  grid-column: span 3;

  align-items: center;
  border-radius: 4px;
`

const EntryTitle = styled(EllipsizedText)`
  ${titleMedium};
  min-width: 0;
`

const EntryDate = styled.div`
  ${titleSmall};

  color: var(--theme-on-surface-variant);
  text-align: right;
`

function DraftsFeedEntry({ post, status }: { post: DraftsFeedPost; status: PostStatus }) {
  const [buttonProps, rippleRef] = useButtonState({})
  const newsDateFormatter = useFormat(newsDateFormat)
  const { title } = useLocalizedNewsPost(post)

  return (
    <EntryRoot {...buttonProps} href={urlForNewsPost(post.id, post.title)}>
      <NewsPostStatusLabel status={status} />
      <EntryTitle text={title} />
      <EntryDate>
        {status.kind === 'scheduled' ? newsDateFormatter.format(status.date) : ''}
      </EntryDate>
      <Ripple ref={rippleRef} />
    </EntryRoot>
  )
}
