import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nwsRockfordWeather } from '../lib/nws-weather.mjs'
import { weatherPrompt, morningWeather } from '../lib/forecast-run.mjs'
import { nextSchoolTarget } from '../lib/forecast-integrity.mjs'

const target = '2026-11-30'
const updated = '2026-11-26T16:00:00Z'
const now = Date.parse(updated)
function transport(hours = 24, updateTime = updated, pointPeriods = [], observations = []) {
  return async url => {
    if (url.startsWith('https://aviationweather.gov/')) return Response.json(observations)
    if (url.includes('/alerts/')) return Response.json({ features: [] })
    if (url.endsWith('/forecast')) return Response.json({ properties: { updateTime, periods: pointPeriods } })
    const periods = Array.from({ length: hours }, (_, h) => ({
      startTime: target + 'T' + String(h).padStart(2, '0') + ':00:00-05:00',
      temperatureUnit: 'F', temperature: 30, shortForecast: 'Cloudy', windSpeed: '5 to 10 mph'
    }))
    return Response.json({ properties: { updateTime, periods } })
  }
}

test('fresh airport trends retain timing, weather intensity, units and station identity', async () => {
  const seconds = now / 1000
  const latest = { icaoId: 'K8D4', obsTime: seconds - 60, temp: -5, wspd: 0, visib: '10+' }
  const reports = [
    latest, { ...latest, icaoId: 'KGRR', visib: 2, wxString: 'SN' },
    { ...latest, obsTime: seconds - 3600, wspd: 10, visib: 0.5, wxString: '+SN BR' },
    { ...latest, obsTime: seconds - 4 * 3600 }, { ...latest, obsTime: seconds + 60 },
    { ...latest, obsTime: seconds - 30, receiptTime: new Date(now + 1000).toISOString() },
    { ...latest, icaoId: 'KXYZ' }, null
  ]
  const data = await nwsRockfordWeather(target, transport(24, updated, [], reports), now)
  const { observations } = JSON.parse(weatherPrompt(data, target, 4).split('\n')[1])
  assert.deepEqual(observations.series.map(s => s.id), ['K8D4', 'KGRR'])
  assert.deepEqual(observations.series[0].samples, [
    { observedAt: '2026-11-26T15:00:00.000Z', temp_f: 23, wind_mph: 12, visibility_miles: 0.5, weatherCode: '+SN BR' },
    { observedAt: '2026-11-26T15:59:00.000Z', temp_f: 23, wind_mph: 0, visibility_miles: '10+', weatherCode: null }
  ])
  assert.equal(observations.series[1].samples[0].weatherCode, 'SN')
  assert.equal(morningWeather(data, target).minVisibilityMiles, null)
})

test('unavailable or stale stations never prevent a forecast or imply clear conditions', async () => {
  const hourly = transport()
  const stale = { icaoId: 'K8D4', obsTime: now / 1000 - 91 * 60, visib: '10+' }
  for (const response of [new Response(null, { status: 504 }), Response.json([stale]), Response.json({})]) {
    const data = await nwsRockfordWeather(target, url => url.includes('/metar?') ? response : hourly(url), now)
    assert.equal(data.observations, undefined)
    assert.doesNotMatch(weatherPrompt(data, target, 4), /observations/)
  }
})

test('Rockford point totals keep their local periods and qualifiers separate from advisory amounts', async () => {
  const overnight = {
    startTime: '2026-11-29T18:00:00-05:00', endTime: '2026-11-30T06:00:00-05:00',
    detailedForecast: 'New snow accumulation of less than one inch possible.'
  }
  const daytime = {
    startTime: overnight.endTime, endTime: '2026-11-30T18:00:00-05:00',
    detailedForecast: 'New snow accumulation of 1 to 2 inches possible after noon.'
  }
  const periods = [
    { startTime: '2026-11-28T06:00:00-05:00', endTime: '2026-11-28T18:00:00-05:00', detailedForecast: 'Earlier snow' },
    overnight, daytime,
    { startTime: daytime.endTime, endTime: '2026-12-01T06:00:00-05:00', detailedForecast: 'Later snow' }
  ]
  const data = await nwsRockfordWeather(target, transport(24, updated, periods), now)
  data.alerts.alert.push({ desc: 'Regional total of 1 to 3 inches.' })
  const evidence = JSON.parse(weatherPrompt(data, target, 4).split('\n')[1])
  assert.deepEqual(evidence.pointForecast.periods, [overnight, daytime])
  assert.equal(evidence.pointForecast.updatedAt, updated)
  assert.equal(evidence.pointForecast.url, data.source.forecast.replace('/hourly', ''))
  assert.equal(evidence.alerts[0].desc, 'Regional total of 1 to 3 inches.')
  assert.equal(morningWeather(data, target).snowInches, null)
})

test('missing, stale or malformed optional point data does not block a valid hourly forecast', async () => {
  const hourly = transport()
  for (const point of [
    () => new Response(null, { status: 503 }),
    () => Response.json({ properties: { updateTime: '2026-11-22T16:00:00Z', periods: [{
      startTime: '2026-11-29T18:00:00-05:00', endTime: '2026-11-30T06:00:00-05:00', detailedForecast: 'Heavy snow.'
    }] } }),
    () => Response.json({ properties: { updateTime: updated, periods: [null] } })
  ]) {
    const data = await nwsRockfordWeather(target, url => url.endsWith('/forecast') ? point() : hourly(url), now)
    assert.equal(data.pointForecast, undefined)
    assert.equal(data.forecast.forecastday[0].hour.length, 24)
    assert.doesNotMatch(weatherPrompt(data, target, 4), /pointForecast/)
  }
})

test('Rockford NWS uses local target hours and preserves missing wind speed and accumulation', async () => {
  const data = await nwsRockfordWeather(target, transport(), now)
  const [day] = data.forecast.forecastday
  assert.equal(day.date, target)
  assert.equal(day.hour.length, 24)
  assert.equal(day.hour[6].time, target + ' 06:00')
  assert.equal(day.hour[6].temp_f, 30)
  assert.equal(day.hour[6].wind_mph, undefined)
  assert.equal(day.day.totalsnow_cm, undefined)
  await assert.rejects(nwsRockfordWeather(target, transport(23), now), /coverage/)
  await assert.rejects(nwsRockfordWeather(target, transport(), now + 25 * 3600000), /stale/)
})

test('district Thanksgiving and winter breaks advance the next eligible target', () => {
  const date = start => nextSchoolTarget(new Date(start)).targetDate.toISOString().slice(0, 10)
  assert.equal(date('2026-11-26T19:00:00Z'), target)
  assert.equal(date('2026-12-18T18:00:00Z'), '2027-01-04')
})

test('Actions restores and fast-forwards only forecast data and refuses stale writes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'blizzard-data-remote-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const repo = join(dir, 'work')
  await mkdir(repo)
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim()
  const remote = join(dir, 'remote.git')
  git('init', '--bare', remote)
  git('init', '-b', 'main')
  git('config', 'user.name', 'Blizzard test')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'commit.gpgSign', 'false')
  git('remote', 'add', 'origin', remote)
  const data = join(repo, 'public/data')
  await mkdir(data, { recursive: true })
  for (const name of ['outcomes','summary','prediction']) {
    await writeFile(join(data, name + '.json'), name === 'outcomes' ? '[]' : '{}')
  }
  git('add', 'public')
  git('commit', '-m', 'Data baseline')
  const base = git('rev-parse', 'HEAD')
  git('push', 'origin', 'HEAD:refs/heads/blizzard-data')
  await writeFile(join(repo, 'source.txt'), 'reviewed main')
  git('add', 'source.txt')
  git('commit', '-m', 'Reviewed application')
  const main = git('rev-parse', 'HEAD')
  git('push', 'origin', 'main')

  const out = join(dir, 'outputs')
  const env = { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_OUTPUT: out,
    BLIZZARD_AUTOMATION_WRITES_APPROVED: 'true', RUNNER_TEMP: dir, DATA_BASE: base }
  const script = fileURLToPath(new URL('../commit-data.mjs', import.meta.url))
  const run = (...args) => execFileSync(process.execPath, [script, ...args], { cwd: repo, env, stdio: ['ignore','pipe','pipe'] })
  await writeFile(join(data, 'summary.json'), 'invalid')
  run('restore')
  assert.equal(await readFile(join(data, 'summary.json'), 'utf8'), '{}')
  run()
  assert.match(await readFile(out, 'utf8'), /updated=false/)
  await writeFile(join(data, 'summary.json'), '{"probability":2}')
  run()
  const tip = git('ls-remote', 'origin', 'refs/heads/blizzard-data').split(/\s+/)[0]
  assert.equal(git('rev-parse', tip + '^'), base)
  assert.equal(git('ls-tree', '-r', '--name-only', tip), 'public/data/outcomes.json\npublic/data/prediction.json\npublic/data/summary.json')
  assert.equal(git('ls-remote', 'origin', 'main').split(/\s+/)[0], main)
  assert.throws(() => run(), /Data advanced/)
})
