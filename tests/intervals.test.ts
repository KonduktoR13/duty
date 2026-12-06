import { describe, it, expect } from 'vitest'
import { daylightSavingCorrection, intervalTime, nextWork, workIntervals } from '../src/intervals'
import { analyzeMonth } from '../src/month-analysis'
import type { DayMark, MonthRecord } from '../src/types'
describe('current and upcoming work in Tallinn', () => {
  const marks: DayMark[] = [
    { date: '2026-09-07', kind: 'hours', raw: '24', hours: 24 },
    { date: '2026-09-10', kind: 'hours', raw: '8P', hours: 8 },
  ]
  it('keeps yesterday’s overnight shift until its end', () => {
    expect(nextWork(marks, new Date('2026-09-08T01:00:00Z'))).toMatchObject({
      active: true,
      intervals: [{ date: '2026-09-07' }],
    })
    expect(nextWork(marks, new Date('2026-09-08T05:00:00Z'))).toMatchObject({
      active: false,
      intervals: [{ date: '2026-09-10' }],
    })
  })
  it('does not show a completed daytime shift as upcoming', () => {
    expect(nextWork(marks, new Date('2026-09-10T15:00:00Z'))).toBeUndefined()
  })
  it('preserves fractional home-duty minutes and local end times across DST', () => {
    const result = workIntervals([
      { date: '2026-10-24', kind: 'hours', raw: '24', hours: 24 },
      { date: '2026-10-25', kind: 'home', raw: 'V8,25', hours: 8.25 },
    ])
    expect(result[0].end.dateTime).toBe('2026-10-25T08:00:00')
    expect(result[1].end.dateTime).toBe('2026-10-25T08:15:00')
  })
})

describe('daylight-saving correction', () => {
  const wallMinutes = (value: string) => Date.parse(value + 'Z') / 60000
  it('measures real elapsed time across Tallinn DST changes', () => {
    expect(daylightSavingCorrection(wallMinutes('2026-03-28T08:00:00'), wallMinutes('2026-03-29T08:00:00'))).toBe(-60)
    expect(daylightSavingCorrection(wallMinutes('2026-10-24T08:00:00'), wallMinutes('2026-10-25T08:00:00'))).toBe(60)
    expect(daylightSavingCorrection(wallMinutes('2026-09-07T08:00:00'), wallMinutes('2026-09-08T08:00:00'))).toBe(0)
  })
  it('counts 23 and 25 hour shifts in the month analysis', () => {
    const month = (id: string, date: string): MonthRecord => ({ id, fileName: 'x.pdf', importedAt: 1, hash: id, shifts: [], deltaNumber: 'D12', status: 'local',
      marks: [{ date, kind: 'hours', raw: '24', hours: 24 }], candidates: [{ number: 'D12', values: [], marks: [{ date, kind: 'hours', raw: '24', hours: 24 }], shifts: [], leaveDates: [], leaveCodes: {}, confidence: 'high' }], rosterComplete: true })
    const spring = analyzeMonth([month('2026-03', '2026-03-28')], '2026-03', 'D12')
    expect(spring.workHours).toBe(23)
    expect(spring.nightHours).toBe(7)
    expect(spring.calendarHours).toBe(23)
    const autumn = analyzeMonth([month('2026-10', '2026-10-24')], '2026-10', 'D12')
    expect(autumn.workHours).toBe(25)
    expect(autumn.nightHours).toBe(9)
  })
  it('shows an unknown end for an unconfirmed month-boundary shift', () => {
    const [item] = workIntervals([{ date: '2026-09-30', kind: 'hours', raw: '16', hours: 16 }])
    expect(intervalTime(item)).toBe('с 08:00 · окончание в графике следующего месяца')
  })
})
