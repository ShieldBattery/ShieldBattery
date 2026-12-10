import { Forbidden } from 'http-errors'
import Koa from 'koa'
import { expect, test, vi } from 'vitest'
import checkOrigin from './check-origin'

const CANONICAL_HOST = 'https://shieldbattery.net'

function run(method: string, origin?: string) {
  const ctx = {
    method,
    get: (name: string) => (name === 'Origin' && origin !== undefined ? origin : ''),
  } as unknown as Koa.Context
  const next = vi.fn().mockResolvedValue(undefined)
  const result = checkOrigin(CANONICAL_HOST)(ctx, next)
  return { result, next }
}

test.each(['GET', 'HEAD'])('%s without an origin is allowed', async method => {
  const { result, next } = run(method)

  await expect(result).resolves.toBeUndefined()
  expect(next).toHaveBeenCalledOnce()
})

test.each(['GET', 'HEAD'])('%s with a foreign origin is allowed', async method => {
  const { result, next } = run(method, 'https://evil.example')

  await expect(result).resolves.toBeUndefined()
  expect(next).toHaveBeenCalledOnce()
})

test.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])(
  '%s without an origin is rejected',
  async method => {
    const { result, next } = run(method)

    await expect(result).rejects.toBeInstanceOf(Forbidden)
    expect(next).not.toHaveBeenCalled()
  },
)

test('POST with a foreign origin is rejected', async () => {
  const { result, next } = run('POST', 'https://evil.example')

  await expect(result).rejects.toBeInstanceOf(Forbidden)
  expect(next).not.toHaveBeenCalled()
})

test.each([CANONICAL_HOST, 'shieldbattery://app'])(
  'POST with origin %s is allowed',
  async origin => {
    const { result, next } = run('POST', origin)

    await expect(result).resolves.toBeUndefined()
    expect(next).toHaveBeenCalledOnce()
  },
)
