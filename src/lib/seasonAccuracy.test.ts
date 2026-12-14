import { expect, it } from 'vitest'
import type { SnowDayOutcome } from '@/services/outcomes'
import { accuracyReport, schoolYearStart } from './seasonAccuracy'

function row(date: string, changes: Partial<SnowDayOutcome> = {}): SnowDayOutcome {
  return { date, modelProbability: 2, actualSnowDay: false, recordedAt: '', recordedBy: 'test', ...changes }
}

it('counts each forecast once and scores only eligible completed days in the school year', () => {
  const rows = [
    row('2026-02-02'), row('2026-12-09'), row('2026-12-10', { modelProbability: 50 }),
    row('2026-12-11', { actualSnowDay: true, competitionSubmission: {
      modelProbability: 90, rhsPrediction: 5, forecastTimestamp: '', lockedAt: '', revision: '',
    } }),
    row('2026-12-14', { actualSnowDay: null }), row('2026-12-21', { noSchoolScheduled: true }),
    row('2026-12-03', { modelProbability: null }), row('2026-12-02', { source: 'seed' }),
  ]
  const report = accuracyReport(rows, { date: '2026-12-14', modelPrediction: 2 }, 2026)
  expect(report.pendingRecords).toEqual([{ date: '2026-12-14', modelPrediction: 2 }])
  expect(report.stats).toMatchObject({ totalRecords: 3, openDays: 2, snowDays: 1, directionalAccuracy: 67, avgBrierScore: 0.087 })
  expect(report.falseAlarms).toBe(1)
  expect(report.closuresCaught).toBe(1)
  expect(accuracyReport(rows, null, null).stats.totalRecords).toBe(4)
})

it('keeps a new summary pending before its ledger row appears and respects the district year boundary', () => {
  const summary = { date: '2026-12-14', modelPrediction: 0 }
  expect(accuracyReport([], summary, 2026).pendingRecords).toEqual([summary])
  expect(accuracyReport([], summary, 2025).pendingRecords).toEqual([])
  expect(schoolYearStart(new Date('2027-07-01T03:59:59Z'))).toBe(2026)
  expect(schoolYearStart(new Date('2027-07-01T04:00:00Z'))).toBe(2027)
})
