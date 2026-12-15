import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { competitionStandings } from '@/lib/competitionStandings'
import type { SnowDayOutcome } from '@/services/outcomes'
import { CompetitionScoreboard } from './CompetitionScoreboard'
import { CompetitionView } from './CompetitionView'

const now = new Date('2026-12-15T01:00:00Z') // Monday evening in Rockford
const waiting: SnowDayOutcome = {
  date: '2026-12-15', modelProbability: 30, actualSnowDay: null,
  predictionTimestamp: '2026-12-14T23:00:00Z', recordedAt: now.toISOString(), recordedBy: 'system',
}
const locked = {
  ...waiting, competitionSubmission: { modelProbability: 20, rhsPrediction: 0,
    lockedAt: now.toISOString(), forecastTimestamp: waiting.predictionTimestamp!, revision: 'test' },
}

function render(outcomes: SnowDayOutcome[], compact = false) {
  const standings = { ...competitionStandings(outcomes, now), outcomes, retry: () => {}, status: 'ready' as const }
  return renderToStaticMarkup(createElement(CompetitionScoreboard, { standings, compact }))
}

it.each([false, true])('leads with the dated waiting state, then the frozen percentages (compact %s)', compact => {
  const html = render([waiting], compact)
  expect(html).toMatch(/Tuesday, Dec 15, 2026.*Awaiting RHS pick.*All-time standings/s)
  expect(html).not.toContain('30%')
  const submitted = render([locked], compact)
  expect(submitted).toMatch(/Picks locked.*20%.*0%.*All-time standings/s)
  expect(submitted).not.toContain('Awaiting RHS pick')
  expect(submitted).not.toContain('30%')
})

it('dates each matchup with its year and scores the exact class percentage after school opens', () => {
  const result = { ...waiting, modelProbability: 21, rhsPrediction: 36.83, actualSnowDay: false }
  const outcomes = [result, { ...result, date: '2025-12-15', rhsPrediction: 10 }]
  const standings = { ...competitionStandings(outcomes, now), outcomes, retry: () => {}, status: 'ready' as const }
  expect(standings.wins).toEqual({ blizzard: 1, rhs: 1, ties: 0 })
  const html = renderToStaticMarkup(createElement(CompetitionView, { standings }))
  expect(html).toMatch(/Blizzard wins · School open.*21%.*36.83%/s)
  expect(html).toMatch(/Head-to-Head Matchups.*Tuesday, Dec 15, 2026.*36.83%.*Monday, Dec 15, 2025/s)
})

it('keeps a submitted pair ahead of the following forecast and scores the frozen calls', () => {
  const following = { ...waiting, date: '2026-12-16' }
  expect(render([following, locked])).toMatch(/Tuesday, Dec 15.*Picks locked/s)
  expect(render([{ ...locked, actualSnowDay: false }])).toMatch(/RHS wins · School open.*20%.*0%.*All-time standings/s)
})

it('excludes holidays, expired forecasts and previously completed unpaired dates', () => {
  expect(render([{ ...waiting, noSchoolScheduled: true }, { ...waiting, date: '2026-12-10' },
    { ...waiting, predictionTimestamp: '2026-12-11T16:00:00Z' }, { ...waiting, actualSnowDay: false }]))
    .not.toContain('Awaiting RHS pick')
})
