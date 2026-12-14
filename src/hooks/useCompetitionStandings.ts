import { useEffect, useMemo, useState } from 'react'
import { fetchOutcomeLedger, type SnowDayOutcome } from '@/services/outcomes'
import { competitionStandings } from '@/lib/competitionStandings'

export function useCompetitionStandings(enabled: boolean) {
  const [outcomes, setOutcomes] = useState<SnowDayOutcome[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let active = true
    let fetching = false
    async function refresh() {
      if (fetching || document.hidden) return
      fetching = true
      try {
        const rows = await fetchOutcomeLedger({ bustCache: true })
        if (active) {
          setOutcomes(rows)
          setStatus('ready')
        }
      } catch {
        if (active) setStatus('error')
      } finally {
        fetching = false
      }
    }
    setStatus('loading')
    void refresh()
    const timer = window.setInterval(refresh, 60_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [enabled, attempt])
  const standings = useMemo(() => competitionStandings(outcomes), [outcomes])
  return { ...standings, outcomes, status, retry: () => setAttempt(value => value + 1) }
}
export type CompetitionStandings = ReturnType<typeof useCompetitionStandings>
