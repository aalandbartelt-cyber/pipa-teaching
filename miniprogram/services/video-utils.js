const COVER_MAP = { '轮指': 'cover-1', '扫弦': 'cover-2', '推拉': 'cover-3', '吟猱': 'cover-4', '泛音': 'cover-5', '弹挑': 'cover-6' }
const DAY_MS = 86400000

function sessionKey(session) {
  return session ? JSON.stringify([session.role, session.userId, session.openid || session._openid || '']) : ''
}

function dateDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const time = Date.parse(value + 'T00:00:00Z')
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) return null
  return time / DAY_MS
}

function groupVideos(videos) {
  const groups = new Map()
  videos.forEach(video => {
    const date = dateDay(video.date) === null ? '未注明日期' : video.date
    if (!groups.has(date)) groups.set(date, [])
    groups.get(date).push(video)
  })
  return [...groups.keys()].sort((a, b) => {
    if (a === b) return 0
    if (a === '未注明日期') return 1
    if (b === '未注明日期') return -1
    return a > b ? -1 : 1
  }).map(date => ({ date, videos: groups.get(date) }))
}

function filterVideos(videos, chip, today) {
  if (chip === '全部') return videos
  if (chip === '近7天') {
    const end = dateDay(today)
    return videos.filter(video => {
      const day = dateDay(video.date)
      return end !== null && day !== null && day >= end - 6 && day <= end
    })
  }
  if (chip.startsWith('《') && chip.endsWith('》')) return videos.filter(video => video.track === chip.slice(1, -1))
  return videos.filter(video => video.technique === chip)
}

function videoChips(techniques, tracks, videos) {
  const unique = values => [...new Set(values.filter(value => typeof value === 'string' && value.trim()))]
  return unique(['全部', ...unique(techniques.concat(videos.map(video => video.technique))),
    ...unique(tracks.concat(videos.map(video => video.track))).map(track => '《' + track + '》'), '近7天'])
}

function coverClass(technique) { return COVER_MAP[technique] || 'cover-1' }

function requestId(sequence) {
  return 'video-' + Date.now().toString(36) + '-' + sequence + '-' + Math.random().toString(36).slice(2, 12)
}

function durationText(seconds) {
  return Math.floor(seconds / 60) + "'" + String(seconds % 60).padStart(2, '0') + '"'
}

module.exports = { sessionKey, dateDay, groupVideos, filterVideos, videoChips, coverClass, requestId, durationText }
