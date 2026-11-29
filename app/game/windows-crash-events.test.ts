import { describe, expect, test } from 'vitest'
import { parseApplicationErrorEvents } from './windows-crash-events'

const EVENT_NS = "xmlns='http://schemas.microsoft.com/win/2004/08/events/event'"

function positionalEvent(appName: string, moduleName = 'KERNELBASE.dll'): string {
  const data = [
    appName,
    '2.0.0.0',
    '65f1a2b3',
    moduleName,
    '10.0.26100.1',
    'a1b2c3d4',
    'c0000005',
    '000000000012abcd',
    '1a2c',
    '01dc5e0f7a3b2c10',
    `C:\\Program Files (x86)\\StarCraft\\${appName}`,
    `C:\\Windows\\System32\\${moduleName}`,
    '6b1e9f20-1111-2222-3333-444455556666',
  ]
  return (
    `<Event ${EVENT_NS}><System><Provider Name='Application Error'/>` +
    `<EventID Qualifiers='0'>1000</EventID><Level>2</Level>` +
    `<TimeCreated SystemTime='2026-11-27T16:06:35.1234567Z'/><Channel>Application</Channel>` +
    `</System><EventData>${data.map(d => `<Data>${d}</Data>`).join('')}</EventData></Event>`
  )
}

const NAMED_FIELDS: Array<[string, string]> = [
  ['AppName', 'StarCraft.exe'],
  ['AppVersion', '2.0.0.0'],
  ['AppTimeStamp', '65f1a2b3'],
  ['ModuleName', 'overlay64.dll'],
  ['ModuleVersion', '1.0.0.0'],
  ['ModuleTimeStamp', '5d5d5d5d'],
  ['ExceptionCode', 'c0000005'],
  ['FaultingOffset', '0x0000000000001f00'],
  ['ProcessId', '0x2b4c'],
  ['AppStartTime', '0x1dc5e0f7a3b2c10'],
  ['AppPath', 'C:\\SC\\StarCraft.exe'],
  ['ModulePath', 'C:\\Tools\\overlay64.dll'],
]

function namedEvent(fields = NAMED_FIELDS): string {
  return (
    `<Event ${EVENT_NS}><System><Provider Name='Application Error'/>` +
    `<EventID Qualifiers='0'>1000</EventID>` +
    `<TimeCreated SystemTime='2026-11-27T17:00:00.5000000Z'/></System><EventData>` +
    fields.map(([name, value]) => `<Data Name='${name}'>${value}</Data>`).join('') +
    `</EventData></Event>`
  )
}

describe('parseApplicationErrorEvents', () => {
  test('reads an event with positional data', () => {
    expect(parseApplicationErrorEvents(positionalEvent('StarCraft.exe'), 'StarCraft.exe')).toEqual([
      {
        timeCreated: '2026-11-27T16:06:35.1234567Z',
        moduleName: 'KERNELBASE.dll',
        exceptionCode: 'c0000005',
        faultOffset: '000000000012abcd',
        modulePath: 'C:\\Windows\\System32\\KERNELBASE.dll',
        processId: '1a2c',
      },
    ])
  })

  test('reads an event with named data', () => {
    expect(parseApplicationErrorEvents(namedEvent(), 'StarCraft.exe')).toEqual([
      {
        timeCreated: '2026-11-27T17:00:00.5000000Z',
        moduleName: 'overlay64.dll',
        exceptionCode: 'c0000005',
        faultOffset: '0x0000000000001f00',
        modulePath: 'C:\\Tools\\overlay64.dll',
        processId: '0x2b4c',
      },
    ])
  })

  test('reads named data in any order', () => {
    const xml = namedEvent([...NAMED_FIELDS].reverse())
    expect(parseApplicationErrorEvents(xml, 'StarCraft.exe')[0]).toMatchObject({
      moduleName: 'overlay64.dll',
      faultOffset: '0x0000000000001f00',
    })
  })

  test('matches the executable name case-insensitively', () => {
    expect(
      parseApplicationErrorEvents(positionalEvent('STARCRAFT.EXE'), 'StarCraft.exe'),
    ).toHaveLength(1)
  })

  test('skips events for other executables', () => {
    expect(parseApplicationErrorEvents(positionalEvent('chrome.exe'), 'StarCraft.exe')).toEqual([])
  })

  test('skips events with another event ID', () => {
    const xml = positionalEvent('StarCraft.exe').replace('>1000<', '>1001<')
    expect(parseApplicationErrorEvents(xml, 'StarCraft.exe')).toEqual([])
  })

  test('reads several concatenated events in order', () => {
    const xml = [
      namedEvent(),
      positionalEvent('chrome.exe'),
      positionalEvent('StarCraft.exe', 'ntdll.dll'),
    ].join('\r\n')
    expect(parseApplicationErrorEvents(xml, 'StarCraft.exe').map(e => e.moduleName)).toEqual([
      'overlay64.dll',
      'ntdll.dll',
    ])
  })

  test('decodes XML entities in values', () => {
    const fields = NAMED_FIELDS.map(([name, value]): [string, string] =>
      name === 'ModulePath'
        ? [name, 'C:\\R&amp;D &lt;x&gt; &quot;a&quot; &apos;b&apos;\\overlay64.dll']
        : [name, value],
    )
    expect(parseApplicationErrorEvents(namedEvent(fields), 'StarCraft.exe')[0].modulePath).toBe(
      `C:\\R&D <x> "a" 'b'\\overlay64.dll`,
    )
  })

  test('ignores garbage without throwing', () => {
    for (const garbage of [
      '',
      'not xml at all',
      '<Event>',
      '<Event></Event>',
      '<Event><System><EventID>1000</EventID></System></Event>',
      '<Event><System><EventID>1000</EventID><TimeCreated SystemTime="x"/></System>' +
        '<EventData><Data>StarCraft.exe</Data></EventData></Event>',
      '<Event><EventData><Data Name="AppName"></Event>',
    ]) {
      expect(parseApplicationErrorEvents(garbage, 'StarCraft.exe')).toEqual([])
    }
  })

  test('still reads valid events that follow garbage', () => {
    const xml = `<Event><junk</Event>${namedEvent()}`
    expect(parseApplicationErrorEvents(xml, 'StarCraft.exe')).toHaveLength(1)
  })
})
