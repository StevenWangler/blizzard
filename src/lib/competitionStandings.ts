import { readOutcomeProbability, type SnowDayOutcome } from '@/services/outcomes'
import { forecastFreshness } from '@/lib/forecastPresentation'

export function matchupResult(match: { blizzardError: number; rhsError: number; actual: boolean }) {
  const winner = match.blizzardError === match.rhsError ? 'Tie' : match.blizzardError < match.rhsError ? 'Blizzard wins' : 'RHS wins'
  return winner + (match.actual ? ' · Snow day' : ' · School open')
}

export function competitionStandings(outcomes: SnowDayOutcome[], now = new Date()) {
  const paired = outcomes.flatMap(row => {
    if (row.noSchoolScheduled) return []
    const calls = row.competitionSubmission ?? row
    const modelProbability = readOutcomeProbability(calls.modelProbability)
    const rhsPrediction = readOutcomeProbability(calls.rhsPrediction)
    return modelProbability === null || rhsPrediction === null ? [] : [{ ...row, modelProbability, rhsPrediction }]
  }).sort((a, b) => a.date.localeCompare(b.date))

  const headToHead = paired.flatMap(row => {
    if (typeof row.actualSnowDay !== 'boolean') return []
    const target = row.actualSnowDay ? 100 : 0
    return [{ date: row.date, actual: row.actualSnowDay, lockedAt: row.competitionSubmission?.lockedAt,
      blizzardPrediction: row.modelProbability, rhsPrediction: row.rhsPrediction,
      blizzardError: Math.abs(target - row.modelProbability), rhsError: Math.abs(target - row.rhsPrediction) }]
  })
  const wins = { blizzard: 0, rhs: 0, ties: 0 }
  for (const match of headToHead) {
    if (match.blizzardError < match.rhsError) wins.blizzard++
    else if (match.rhsError < match.blizzardError) wins.rhs++
    else wins.ties++
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Detroit' }).format(now)
  // A submitted matchup stays in front through its school day, even after the next forecast arrives.
  const latestPair = paired[paired.length - 1]
  const submitted = latestPair?.date >= today ? latestPair : undefined
  const awaiting = submitted ? undefined : outcomes.filter(row =>
    row.date > today && !row.noSchoolScheduled && row.actualSnowDay === null &&
    !row.competitionSubmission && row.rhsPrediction == null &&
    readOutcomeProbability(row.modelProbability) !== null &&
    forecastFreshness(row.predictionTimestamp ?? undefined, row.date, now) === 'current'
  ).sort((a, b) => b.date.localeCompare(a.date))[0]
  const current = submitted ?? awaiting
  return { paired, headToHead, wins, current }
}
