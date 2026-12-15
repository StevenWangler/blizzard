import { readResponseJson } from './bounded-response.mjs'

// Rockford 49341, NWS Grand Rapids. The hourly feed has no snowfall totals or pavement observations.
const pointUrl = 'https://api.weather.gov/gridpoints/GRR/44,54/forecast'
const hourlyUrl = pointUrl + '/hourly'
const alertsUrl = 'https://api.weather.gov/alerts/active?point=43.1152,-85.5136'
const stationUrl = 'https://aviationweather.gov/api/data/metar?ids=K8D4,KGRR&format=json&hours=6'
const stations = { K8D4: 'Sparta / Paul C. Miller Airport', KGRR: 'Grand Rapids / Gerald R. Ford Airport' }

// Preserve each station's trend separately. METAR observation times are Unix seconds.
function stationObservations(reports, now) {
  if (!Array.isArray(reports)) throw new Error('Invalid METAR response')
  const series = []
  for (const [id, name] of Object.entries(stations)) {
    const samples = new Map()
    for (const report of reports) {
      if (report?.icaoId !== id || !Number.isInteger(report.obsTime)) continue
      const observed = report.obsTime * 1000
      if (observed > now || now - observed > 3 * 3600000) continue
      if (report.receiptTime != null && !(Date.parse(report.receiptTime) <= now)) continue
      const { temp, visib, wspd, wxString } = report
      const temp_f = Number.isFinite(temp) && temp >= -80 && temp <= 60 ? Math.round(temp * 1.8 + 32) : null
      const visibility_miles = visib === '10+' || (Number.isFinite(visib) && visib >= 0 && visib <= 100) ? visib : null
      const wind_mph = Number.isFinite(wspd) && wspd >= 0 && wspd <= 200 ? Math.round(wspd * 1.15078) : null
      const weatherCode = typeof wxString === 'string' && /^[A-Z+ -]{2,40}$/.test(wxString) ? wxString : null
      if (temp_f === null && visibility_miles === null && wind_mph === null && !weatherCode) continue
      samples.set(observed, { observedAt: new Date(observed).toISOString(), temp_f, visibility_miles, wind_mph, weatherCode })
    }
    const times = [...samples.keys()].sort((a, b) => a - b)
    if (!times.length || now - times.at(-1) > 90 * 60000) continue
    series.push({ id, name, samples: times.slice(-12).map(time => samples.get(time)) })
  }
  if (!series.length) throw new Error('No fresh station reports')
  return { url: stationUrl, series }
}

function fresh(updateTime, now) {
  const age = now - Date.parse(updateTime)
  return Number.isFinite(age) && age >= -900000 && age <= 86400000
}

// Keep NWS ranges and qualifiers attached to their whole local forecast periods.
// A daytime total can include snow falling well after the buses run.
function rockfordPointForecast({ properties }, targetDate, now) {
  if (!fresh(properties.updateTime, now)) throw new Error('Stale NWS point forecast')
  const previousDate = new Date(Date.parse(targetDate + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10)
  const localTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d-0[45]:00$/
  const periods = []
  for (const { startTime, endTime, detailedForecast } of properties.periods) {
    if (!localTime.test(startTime) || !localTime.test(endTime)) continue
    const start = Date.parse(startTime)
    const end = Date.parse(endTime)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end <= now) continue
    if (startTime < previousDate || startTime >= targetDate + 'T09:00') continue
    if (typeof detailedForecast !== 'string' || !detailedForecast.trim() || detailedForecast.length > 2000) continue
    periods.push({ startTime, endTime, detailedForecast })
  }
  if (!periods.length || periods.length > 14) throw new Error('Unexpected NWS point forecast coverage')
  return { url: pointUrl, updatedAt: properties.updateTime, periods }
}

export async function nwsRockfordWeather(targetDate, transport = fetch, now = Date.now()) {
  async function get(url, accept = 'application/geo+json') {
    const response = await transport(url, {
      headers: { 'User-Agent': 'Blizzard forecast (https://www.blizzardbot.ai)', Accept: accept },
      signal: AbortSignal.timeout(15000)
    })
    if (!response.ok) throw new Error('National Weather Service returned HTTP ' + response.status)
    return readResponseJson(response)
  }
  const [forecast, alerts, pointForecast, observations] = await Promise.all([
    get(hourlyUrl), get(alertsUrl),
    get(pointUrl)
      .then(data => rockfordPointForecast(data, targetDate, now))
      .catch(() => {
        console.warn('Rockford point forecast unavailable. Using hourly weather and alerts.')
        return undefined
      }),
    get(stationUrl, 'application/json')
      .then(data => stationObservations(data, now))
      .catch(() => {
        console.warn('Nearby observations unavailable. Continuing without station evidence.')
        return undefined
      })
  ])
  const { updateTime, periods } = forecast.properties
  if (!fresh(updateTime, now)) throw new Error('NWS hourly forecast is stale')
  const days = new Map()
  for (const period of periods) {
    // NWS timestamps for this grid carry the district UTC offset. Keep the local hours intact.
    if (!/^\d{4}-\d\d-\d\dT\d\d:00:00-0[45]:00$/.test(period.startTime)) throw new Error('Unexpected NWS district hour')
    const date = period.startTime.slice(0, 10)
    if (date > targetDate) break
    if (period.temperatureUnit !== 'F' || !Number.isFinite(period.temperature)) throw new Error('NWS temperature unavailable')
    const speed = /^(\d+(?:\.\d+)?) mph$/.exec(period.windSpeed)
    const hour = { time: period.startTime.slice(0,16).replace('T',' '), temp_f: period.temperature,
      condition: { text: period.shortForecast }, wind: period.windSpeed, wind_dir: period.windDirection,
      precipitation_probability_pct: period.probabilityOfPrecipitation?.value }
    if (speed) hour.wind_mph = Number(speed[1])
    if (!days.has(date)) days.set(date, [])
    days.get(date).push(hour)
  }
  const hours = new Set(days.get(targetDate)?.map(h => h.time))
  if (hours.size !== 24) throw new Error('NWS target-day coverage incomplete')
  const forecastday = [...days].map(([date,hour]) => {
    const temps = hour.map(h => h.temp_f)
    return { date, hour, day: { mintemp_f: Math.min(...temps), maxtemp_f: Math.max(...temps) } }
  })
  return { location: { name: 'Rockford', region: 'Michigan', tz_id: 'America/Detroit' },
    source: { forecast: hourlyUrl, updatedAt: updateTime }, forecast: { forecastday }, pointForecast, observations,
    alerts: { alert: alerts.features.map(({ properties: a }) => ({ event: a.event, headline: a.headline,
      severity: a.severity, areas: a.areaDesc, effective: a.effective, expires: a.expires, desc: a.description })) } }
}
