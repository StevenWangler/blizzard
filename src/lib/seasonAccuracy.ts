import { buildOutcomeStats, readOutcomeProbability, type SnowDayOutcome } from '@/services/outcomes'

export function schoolYearStart(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'numeric', timeZone: 'America/Detroit' }).formatToParts(now)
  const number = (part: string) => Number(parts.find(item => item.type === part)?.value)
  return number('year') - (number('month') < 7 ? 1 : 0)
}

export function accuracyReport(ledger: SnowDayOutcome[], summary: { date: string; modelPrediction: number } | null, year: number | null) {
  const inPeriod = (date: string) => year === null || (date >= `${year}-07-01` && date < `${year + 1}-07-01`)
  const outcomes = ledger.flatMap(row => {
    if (!inPeriod(row.date) || row.noSchoolScheduled || row.source === 'seed') return []
    const probability = readOutcomeProbability(row.competitionSubmission?.modelProbability ?? row.modelProbability)
    return probability === null ? [] : [{ ...row, modelProbability: probability }]
  }).sort((a, b) => b.date.localeCompare(a.date))
  const pendingRecords = outcomes.filter(row => row.actualSnowDay == null)
    .map(row => ({ date: row.date, modelPrediction: row.modelProbability }))
  if (summary && inPeriod(summary.date) && !ledger.some(row => row.date === summary.date)) pendingRecords.unshift(summary)
  const scored = outcomes.filter(row => typeof row.actualSnowDay === 'boolean')
  const stats = buildOutcomeStats(scored)
  const falseAlarms = scored.filter(row => !row.actualSnowDay && row.modelProbability >= 50).length
  const closuresCaught = scored.filter(row => row.actualSnowDay && row.modelProbability >= 50).length
  return { outcomes, pendingRecords, stats, falseAlarms, closuresCaught }
}
