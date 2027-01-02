import styled from 'styled-components'
import { bodySmall, singleLine } from '../styles/typography'

/** A map that a file may be a version of: its file's image next to its name and why it may be. */
export const SuggestionRow = styled.div`
  width: 100%;
  min-width: 0;
  padding-block: 4px;

  display: flex;
  align-items: center;
  gap: 12px;
`

export const SuggestionImage = styled.div`
  width: 64px;
  height: 64px;
  flex-shrink: 0;
  overflow: hidden;

  border-radius: 4px;
  background-color: var(--theme-container-low);
`

export const SuggestionText = styled.div`
  flex: 1 1 auto;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

export const SuggestionMeta = styled.div`
  ${bodySmall};
  ${singleLine};
  color: var(--theme-on-surface-variant);
`
