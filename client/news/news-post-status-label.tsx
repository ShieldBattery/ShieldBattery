import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { labelMedium } from '../styles/typography'
import { PostStatus } from './news-post-status'

export const DraftLabel = styled.div`
  ${labelMedium};
  padding: 2px 12px;

  flex-shrink: 0;

  border: 1px solid var(--theme-amber);
  border-radius: 12px;
  color: var(--theme-amber);
  text-align: center;
  white-space: nowrap;
`

/** Shows a pill for posts that aren't published yet, and nothing for published ones. */
export function NewsPostStatusLabel({ status }: { status: PostStatus }) {
  const { t } = useTranslation()

  switch (status.kind) {
    case 'draft':
      return <DraftLabel>{t('news.draft', 'Draft')}</DraftLabel>
    case 'scheduled':
      return <DraftLabel>{t('news.scheduled', 'Scheduled')}</DraftLabel>
    case 'published':
      return null
    default:
      return status satisfies never
  }
}
