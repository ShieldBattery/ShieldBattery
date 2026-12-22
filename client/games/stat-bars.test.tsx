import { render, screen, within } from '@testing-library/react'
import i18next from 'i18next'
import { LazyMotion } from 'motion/react'
import { initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { domMax } from '../motion-features'
import { getStatBarSplit, getStatSideFigure, StatBarRow, StatBars } from './stat-bars'

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

function row(
  label: string,
  values: Array<[number, number | null]>,
  combine: StatBarRow['combine'] = 'sum',
): StatBarRow {
  return { key: label, label, combine, values: new Map(values) }
}

function renderBars(rows: StatBarRow[], props: { revealPlayed?: boolean } = {}) {
  const onRevealPlayed = vi.fn()
  render(
    <LazyMotion features={domMax}>
      <StatBars
        variant='twoSided'
        sides={[
          [1, 2],
          [3, 4],
        ]}
        rows={rows}
        revealPlayed={props.revealPlayed ?? false}
        onRevealPlayed={onRevealPlayed}
      />
    </LazyMotion>,
  )
  return { onRevealPlayed }
}

describe('client/games/stat-bars/getStatSideFigure', () => {
  test('sums or averages the players with a value', () => {
    const values = row('APM', [
      [1, 100],
      [2, null],
      [3, 200],
    ])
    expect(getStatSideFigure(values, [1, 2, 3])).toEqual({ kind: 'value', value: 300, sum: 300 })
    expect(getStatSideFigure({ ...values, combine: 'average' }, [1, 2, 3])).toEqual({
      kind: 'value',
      value: 150,
      sum: 300,
    })
  })

  test('tells a side with no value apart from one whose numbers are not known yet', () => {
    const values = row('APM', [[1, null]])
    expect(getStatSideFigure(values, [1, 2])).toEqual({ kind: 'none' })
    expect(getStatSideFigure(values, [3, 4])).toEqual({ kind: 'pending' })
  })
})

describe('client/games/stat-bars/getStatBarSplit', () => {
  const SIDES = [
    [1, 2],
    [3, 4],
  ] as const

  test("splits by the sides' figures", () => {
    expect(
      getStatBarSplit(
        row('Units produced', [
          [1, 10],
          [2, 20],
          [3, 30],
        ]),
        SIDES,
      ),
    ).toBe(0.5)
    expect(getStatBarSplit(row('Units produced', [[1, 10]]), SIDES)).toBe(0.5)
  })

  test("splits by the sides' chances to win from their average ratings", () => {
    const mmr = {
      ...row('MMR', [
        [1, 1700],
        [3, 1500],
      ]),
      winChanceRatings: new Map([
        [1, 1650],
        [2, 1550],
        [3, 1500],
        [4, null],
      ]),
    }
    expect(getStatBarSplit(mmr, SIDES)).toBeCloseTo(0.64, 2)
  })

  test('splits down the middle when a side has no rating', () => {
    const mmr = { ...row('MMR', [[1, 1700]]), winChanceRatings: new Map([[1, 1700]]) }
    expect(getStatBarSplit(mmr, SIDES)).toBe(0.5)
  })
})

describe('client/games/stat-bars/StatBars', () => {
  test("sizes the first side's end of a win-chance bar by its chance to win", () => {
    renderBars([
      {
        ...row('MMR', [
          [1, 1720],
          [3, 1480],
        ]),
        winChanceRatings: new Map([
          [1, 1700],
          [3, 1500],
        ]),
      },
    ])
    const bar = screen.getByRole('img', { name: 'MMR: 1,720 to 1,480' })
    expect(parseFloat((bar.firstElementChild as HTMLElement).style.width)).toBeCloseTo(76, 0)
  })

  test("names each bar after its sides' figures, with a dash for a side without one", () => {
    renderBars([
      row('Units produced', [
        [1, 0],
        [2, 0],
        [3, 0],
        [4, 0],
      ]),
      row('APM', [
        [1, null],
        [3, 412],
      ]),
      row('Gas gathered', [[1, 1200]]),
    ])
    expect(screen.getByRole('img', { name: 'Units produced: 0 to 0' })).toBeTruthy()

    const apm = screen.getByRole('img', { name: 'APM: — to 412' })
    expect(within(apm).getByTestId('stat-bar-number-a').textContent).toBe('—')

    // A side whose numbers aren't known yet leaves its end of the bar empty
    const gas = screen.getByRole('img', { name: 'Gas gathered: 1,200 to —' })
    expect(within(gas).getByTestId('stat-bar-number-b').textContent).toBe('')
  })

  test('bars that already filled show filled straight away', () => {
    const { onRevealPlayed } = renderBars(
      [
        row('Units produced', [
          [1, 10],
          [3, 20],
        ]),
      ],
      { revealPlayed: true },
    )
    const number = screen.getByTestId('stat-bar-number-a')
    expect(number.style.opacity).toBe('1')
    expect(onRevealPlayed).toHaveBeenCalled()
  })

  test('bars that have not filled yet start out empty', () => {
    const { onRevealPlayed } = renderBars([
      row('Units produced', [
        [1, 10],
        [3, 20],
      ]),
    ])
    expect(screen.getByTestId('stat-bar-number-a').style.opacity).toBe('0')
    expect(onRevealPlayed).toHaveBeenCalled()
  })
})
