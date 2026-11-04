// 纯函数工具：日期、连续打卡、周口径、CSV。不依赖 wx-server-sdk，可单测。

// 北京时间日期串 YYYY-MM-DD
function bjDate(ts = Date.now()) {
  return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

function addDays(dateStr, n) {
  const t = new Date(dateStr + 'T00:00:00Z')
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}

// 连续打卡天数：今天或昨天为起点往前数
function calcStreak(dates, today) {
  const set = new Set(dates)
  let d = set.has(today) ? today : addDays(today, -1)
  let n = 0
  while (set.has(d)) {
    n++
    d = addDays(d, -1)
  }
  return n
}

// 自然周周一（周一为一周起点）
function weekStart(today) {
  const dow = new Date(today + 'T00:00:00Z').getUTCDay()
  return addDays(today, -((dow + 6) % 7))
}

// CSV 单元格转义
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v)
  if (typeof v !== 'number' && (/^[\u0000-\u0020]*[=+\-@]/.test(s) || /^[\u0000-\u001f\u007f]/.test(s))) s = "'" + s
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}

// 任务打卡统计 CSV（带 BOM，Excel 直接打开不乱码）
function buildTaskCsv(task, rows) {
  const header = ['学生', '提交日期', '是否迟交', '时长(秒)', '星级', '备注', '文字评语', '批改状态']
  const lines = [header.map(csvCell).join(',')]
  rows.forEach(r => {
    lines.push([
      r.studentName,
      r.date,
      r.late ? '迟交' : '按时',
      r.durationSec || 0,
      r.rating || 0,
      r.note || '',
      r.textComment || '',
      r.status === 'read' ? '已点评' : '待点评'
    ].map(csvCell).join(','))
  })
  return '\ufeff' + lines.join('\r\n')
}

module.exports = { bjDate, addDays, calcStreak, weekStart, csvCell, buildTaskCsv }
