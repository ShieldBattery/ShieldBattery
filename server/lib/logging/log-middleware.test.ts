import { IncomingMessage, ServerResponse } from 'http'
import { describe, expect, test } from 'vitest'
import { getRequestLogLevel } from './log-middleware'

function levelFor(method: string, url: string, statusCode: number, err?: Error) {
  return getRequestLogLevel(
    { method, url } as IncomingMessage,
    { statusCode } as ServerResponse,
    err,
  )
}

describe('logging/log-middleware/getRequestLogLevel', () => {
  test('logs ordinary requests', () => {
    expect(levelFor('GET', '/api/1/users/1', 200)).toBe('info')
    expect(levelFor('POST', '/api/1/matchmaking/find', 204)).toBe('info')
  })

  test('skips successful loads of a current map pool', () => {
    expect(levelFor('GET', '/api/1/matchmaking-map-pools/1v1/current', 200)).toBe('silent')
    expect(levelFor('GET', '/api/1/matchmaking-map-pools/2v2/current?cache=1', 200)).toBe('silent')
  })

  test('skips successful game event deliveries', () => {
    expect(levelFor('POST', '/webhooks/netcode-v2/game-events', 204)).toBe('silent')
  })

  test('skips what a client loads as it starts up', () => {
    expect(levelFor('GET', '/config', 200)).toBe('silent')
    expect(levelFor('GET', '/api/1/chat/joined-channels', 200)).toBe('silent')
    expect(levelFor('GET', '/api/1/matchmaking/seasons', 200)).toBe('silent')
    expect(levelFor('GET', '/api/1/whispers/sessions', 200)).toBe('silent')
  })

  test('skips successful batch lookups', () => {
    expect(levelFor('GET', '/api/1/maps/batch-info?m=abc&m=def', 200)).toBe('silent')
    expect(levelFor('GET', '/api/1/users/batch-info?u=1&u=2', 200)).toBe('silent')
  })

  test('skips successful idle and read reports', () => {
    expect(levelFor('PUT', '/api/1/availability/client-idle', 204)).toBe('silent')
    expect(levelFor('POST', '/api/1/chat/1/mark-read', 204)).toBe('silent')
    expect(levelFor('POST', '/api/1/whispers/27/mark-read', 204)).toBe('silent')
  })

  test('logs routine requests that fail', () => {
    expect(levelFor('PUT', '/api/1/availability/client-idle', 429)).toBe('info')
    expect(levelFor('GET', '/api/1/users/batch-info?u=1', 500)).toBe('info')
    expect(levelFor('GET', '/api/1/matchmaking-map-pools/1v1/current', 404)).toBe('info')
    expect(levelFor('POST', '/webhooks/netcode-v2/game-events', 401)).toBe('info')
    expect(levelFor('POST', '/webhooks/netcode-v2/game-events', 500)).toBe('info')
    expect(
      levelFor('POST', '/webhooks/netcode-v2/game-events', 200, new Error('stream closed')),
    ).toBe('info')
  })

  test('logs other requests to the same resources', () => {
    expect(levelFor('GET', '/api/1/matchmaking-map-pools/1v1', 200)).toBe('info')
    expect(levelFor('POST', '/api/1/matchmaking-map-pools/1v1', 200)).toBe('info')
    expect(levelFor('GET', '/webhooks/netcode-v2/game-events', 200)).toBe('info')
    expect(levelFor('POST', '/api/1/matchmaking/seasons', 200)).toBe('info')
    expect(levelFor('GET', '/api/1/matchmaking/seasons/12', 200)).toBe('info')
    expect(levelFor('GET', '/api/1/chat/batch-info?c=1', 200)).toBe('info')
    expect(levelFor('GET', '/api/1/chat/1/messages2', 200)).toBe('info')
    expect(levelFor('POST', '/api/1/chat/1/messages', 200)).toBe('info')
    expect(levelFor('GET', '/api/1/users/27/relationships', 200)).toBe('info')
    expect(levelFor('GET', '/config/other', 200)).toBe('info')
  })
})
