import { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'
import { PublishEvidence, publishEvidenceText } from './map-publish'

/** Returns each string's default text with its `{{placeholders}}` filled in. */
const t = ((_key: string, defaultValue: string, options?: Record<string, unknown>) =>
  defaultValue.replace(/\{\{(\w+)\}\}/g, (_match, name: string) =>
    String(options?.[name] ?? ''),
  )) as unknown as TFunction

function evidence(overrides: Partial<PublishEvidence> = {}): PublishEvidence {
  return {
    similarity: 0.9,
    sameKind: true,
    triggerSimilarity: null,
    sameResources: false,
    ...overrides,
  }
}

describe('maps/map-publish/publishEvidenceText', () => {
  test('calls nearly identical terrain the same', () => {
    expect(publishEvidenceText(evidence({ similarity: 1 }), t)).toBe('Same terrain')
    expect(publishEvidenceText(evidence({ similarity: 0.995 }), t)).toBe('Same terrain')
  })

  test('rounds the terrain share down', () => {
    expect(publishEvidenceText(evidence({ similarity: 0.994 }), t)).toBe('99% matching terrain')
    expect(publishEvidenceText(evidence({ similarity: 0.876 }), t)).toBe('87% matching terrain')
  })

  test("isn't thrown off by floating point error", () => {
    expect(publishEvidenceText(evidence({ similarity: 0.29 }), t)).toBe('29% matching terrain')
  })

  test('adds same resources and a different game type', () => {
    expect(publishEvidenceText(evidence({ sameResources: true }), t)).toBe(
      '90% matching terrain · Same resources',
    )
    expect(publishEvidenceText(evidence({ sameKind: false }), t)).toBe(
      '90% matching terrain · Different map type',
    )
    expect(
      publishEvidenceText(evidence({ similarity: 1, sameResources: true, sameKind: false }), t),
    ).toBe('Same terrain · Same resources · Different map type')
  })

  test('mentions triggers only when they clearly match or differ', () => {
    expect(publishEvidenceText(evidence({ triggerSimilarity: 0.9 }), t)).toBe(
      '90% matching terrain · Same triggers',
    )
    expect(publishEvidenceText(evidence({ triggerSimilarity: 0.49 }), t)).toBe(
      '90% matching terrain · Different triggers',
    )
    expect(publishEvidenceText(evidence({ triggerSimilarity: 0.5 }), t)).toBe(
      '90% matching terrain',
    )
    expect(publishEvidenceText(evidence({ triggerSimilarity: 0.89 }), t)).toBe(
      '90% matching terrain',
    )
    expect(publishEvidenceText(evidence({ triggerSimilarity: 0 }), t)).toBe(
      '90% matching terrain · Different triggers',
    )
  })

  test('puts triggers last', () => {
    expect(
      publishEvidenceText(
        evidence({ similarity: 1, sameResources: true, triggerSimilarity: 1 }),
        t,
      ),
    ).toBe('Same terrain · Same resources · Same triggers')
  })
})
