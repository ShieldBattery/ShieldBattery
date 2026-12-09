import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { Redis } from '../redis/redis'
import { UserSocketsManager } from '../websockets/socket-groups'
import { DeletedSessionRegistry } from './deleted-sessions'
import { SessionTerminator } from './session-terminator'

const USER_A = makeSbUserId(1)
const USER_B = makeSbUserId(2)

describe('session/session-terminator/SessionTerminator', () => {
  const sessions = new Map<string, string[]>()
  const sMembers = vi.fn(async (key: string) => sessions.get(key) ?? [])
  const pipelineDel = vi.fn()
  const execAsPipeline = vi.fn()
  const del = vi.fn()
  const withCommandOptions = vi.fn()
  const register = vi.fn()
  const closeAll = vi.fn()
  const sockets = new Map<number, { closeAll: typeof closeAll }>()
  let terminator: SessionTerminator

  beforeEach(() => {
    vi.clearAllMocks()
    sessions.clear()
    sessions.set(`user-sessions:${USER_A}`, ['a1', 'a2'])
    sessions.set(`user-sessions:${USER_B}`, ['b1'])
    sockets.clear()
    sockets.set(USER_A, { closeAll })
    sockets.set(USER_B, { closeAll })
    execAsPipeline.mockResolvedValue([])
    del.mockResolvedValue(0)
    const client = {
      sMembers,
      del,
      multi: () => ({ del: pipelineDel, execAsPipeline }),
    }
    withCommandOptions.mockReturnValue(client)
    terminator = new SessionTerminator(
      { client: { ...client, withCommandOptions } } as unknown as Redis,
      { getById: (id: number) => sockets.get(id) } as unknown as UserSocketsManager,
      { register } as unknown as DeletedSessionRegistry,
    )
  })

  test('deletes every session and session index of each user, then closes their sockets', async () => {
    await terminator.terminateAllSessions([USER_A, USER_B])

    const expectedKeys = [
      `sessions:${USER_A}:a1`,
      `sessions:${USER_A}:a2`,
      `user-sessions:${USER_A}`,
      `sessions:${USER_B}:b1`,
      `user-sessions:${USER_B}`,
    ]
    expect(pipelineDel.mock.calls.map(call => call[0])).toEqual(expectedKeys)
    expect(execAsPipeline).toHaveBeenCalledOnce()
    expect(register.mock.calls.map(call => call[0])).toEqual([
      `sessions:${USER_A}:a1`,
      `sessions:${USER_A}:a2`,
      `sessions:${USER_B}:b1`,
    ])
    expect(closeAll).toHaveBeenCalledTimes(2)
    expect(withCommandOptions).not.toHaveBeenCalled()
  })

  test('handles users that have no sessions or sockets', async () => {
    sockets.delete(USER_B)
    await terminator.terminateAllSessions([makeSbUserId(3), USER_B])

    expect(pipelineDel.mock.calls.map(call => call[0])).toEqual([
      'user-sessions:3',
      `sessions:${USER_B}:b1`,
      `user-sessions:${USER_B}`,
    ])
    expect(closeAll).not.toHaveBeenCalled()
  })

  test('with a signal, deletes all the keys in a single cancelable command', async () => {
    const controller = new AbortController()
    await terminator.terminateAllSessions([USER_B], { signal: controller.signal })

    expect(withCommandOptions).toHaveBeenCalledWith({ abortSignal: controller.signal })
    expect(del).toHaveBeenCalledExactlyOnceWith([
      `sessions:${USER_B}:b1`,
      `user-sessions:${USER_B}`,
    ])
    expect(execAsPipeline).not.toHaveBeenCalled()
    expect(closeAll).toHaveBeenCalledOnce()
  })

  test('an abort during deletion leaves sockets open', async () => {
    const controller = new AbortController()
    del.mockImplementationOnce(async () => {
      controller.abort(new Error('Cleanup deadline'))
      return 2
    })

    await expect(
      terminator.terminateAllSessions([USER_B], { signal: controller.signal }),
    ).rejects.toThrow('Cleanup deadline')
    expect(closeAll).not.toHaveBeenCalled()
  })
})
