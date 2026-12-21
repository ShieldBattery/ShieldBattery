import { describe, expect, test, vi } from 'vitest'
import { findGpuTimeouts, groupDriverEvents } from './gpu-resets'
import { parseWindowsEvents } from './windows-event-log'

vi.mock('../logger', () => ({ default: { info: () => {}, warning: () => {} } }))
vi.mock('../wine', () => ({ isRunningUnderWine: async () => false }))

const EVENT_NS = "xmlns='http://schemas.microsoft.com/win/2004/08/events/event'"

function timeoutReport(code: string, dump: string, loggedAt = '2026-12-21T20:06:56.5064198Z') {
  return (
    `<Event ${EVENT_NS}><System><Provider Name='Windows Error Reporting' Guid='{0ead09bd}'/>` +
    `<EventID>1001</EventID><TimeCreated SystemTime='${loggedAt}'/></System><EventData>` +
    `<Data Name='Bucket'></Data><Data Name='EventName'>LiveKernelEvent</Data>` +
    `<Data Name='P1'>${code}</Data><Data Name='P2'>ffffa88b8e2bc010</Data>` +
    `<Data Name='AttachedFiles'>\r\n\\\\?\\C:\\WINDOWS\\LiveKernelReports\\${dump}\r\n` +
    `\\\\?\\C:\\WINDOWS\\SystemTemp\\WER-982523062-0.sysdata.xml</Data>` +
    `</EventData></Event>`
  )
}

function driverEvent(time: string, device: string, text: string) {
  return (
    `<Event ${EVENT_NS}><System><Provider Name='nvlddmkm'/>` +
    `<EventID Qualifiers='0'>153</EventID><TimeCreated SystemTime='${time}'/></System><EventData>` +
    `<Data>\\Device\\${device}</Data><Data>${text}</Data><Binary>0000</Binary></EventData></Event>`
  )
}

describe('findGpuTimeouts', () => {
  test('takes the time from the dump and counts retried reports once', () => {
    const xml = [
      timeoutReport('117', 'WATCHDOG\\WATCHDOG-20261002-2047.dmp'),
      timeoutReport('141', 'WATCHDOG\\WATCHDOG-20261217-2356.dmp'),
      timeoutReport('141', 'WATCHDOG\\WATCHDOG-20261217-2356.dmp', '2026-12-20T01:02:27.0000000Z'),
    ].join('')

    expect(findGpuTimeouts(parseWindowsEvents(xml))).toEqual([
      { code: '141', time: new Date(2026, 11, 17, 23, 56).toISOString() },
      { code: '117', time: new Date(2026, 9, 2, 20, 47).toISOString() },
    ])
  })

  test('skips kernel dumps of anything but the GPU, and reports without a dump', () => {
    const xml = [
      timeoutReport('144', 'USBXHCI\\USBXHCI-20261002-2047.dmp'),
      timeoutReport('141', 'nothing here'),
    ].join('')
    expect(findGpuTimeouts(parseWindowsEvents(xml))).toEqual([])
  })
})

describe('groupDriverEvents', () => {
  test('groups what differs only by time and device', () => {
    const xml = [
      driverEvent('2026-12-18T08:11:08.7410229Z', '000002b5', 'Error occurred on GPUID: 100'),
      driverEvent('2026-12-08T09:26:00.0000000Z', '00000150', 'Error occurred on GPUID: 100'),
      driverEvent('2026-12-03T03:47:00.0000000Z', '000002c0', 'Resetting TDR occurred'),
    ].join('')
    expect(groupDriverEvents(parseWindowsEvents(xml))).toEqual([
      {
        description: 'nvlddmkm 153 "Error occurred on GPUID: 100"',
        times: ['2026-12-18T08:11:08.7410229Z', '2026-12-08T09:26:00.0000000Z'],
      },
      {
        description: 'nvlddmkm 153 "Resetting TDR occurred"',
        times: ['2026-12-03T03:47:00.0000000Z'],
      },
    ])
  })
})
