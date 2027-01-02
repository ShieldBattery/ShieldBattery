import { describe, expect, test, vi } from 'vitest'
import { makeSbMapId } from '../common/maps'
import { ListedMap, listMaps, QueryGraphql } from './measure-mining'

function map(n: number, kind: ListedMap['kind'] = 'MELEE'): ListedMap {
  return { id: makeSbMapId(`map${n}`), name: `Map ${n}`, kind }
}

describe('tools/measure-mining/listMaps', () => {
  /** Answers with the ladder pools first, then with a page of popular maps for each query. */
  function answering(pools: ListedMap[][], pages: ListedMap[][]) {
    return vi.fn<QueryGraphql>(async (query, { after }) => {
      if (query.includes('LADDER')) {
        return { mapCollections: { nodes: pools.map(nodes => ({ maps: { nodes } })) } }
      }
      const page = Number(after ?? 0)
      return {
        maps: {
          pageInfo: { hasNextPage: page + 1 < pages.length, endCursor: String(page + 1) },
          nodes: pages[page],
        },
      }
    })
  }

  test('lists the ladder maps first, and each map once', async () => {
    const query = answering(
      [
        [map(1), map(2)],
        [map(2), map(3)],
      ],
      [[map(4), map(1)], [map(5)]],
    )
    await expect(listMaps(query, 100)).resolves.toEqual([map(1), map(2), map(3), map(4), map(5)])
  })

  test('asks for no more than it needs', async () => {
    const query = answering([[map(1)]], [[map(2), map(3)], [map(4)]])
    await expect(listMaps(query, 2)).resolves.toEqual([map(1), map(2)])
    expect(query).toHaveBeenCalledTimes(2)

    query.mockClear()
    await expect(listMaps(query, 1)).resolves.toEqual([map(1)])
    expect(query).toHaveBeenCalledOnce()
  })

  test('skips UMS maps', async () => {
    const query = answering([[map(1, 'UMS'), map(2)]], [[map(3)]])
    await expect(listMaps(query, 2)).resolves.toEqual([map(2), map(3)])
  })
})
