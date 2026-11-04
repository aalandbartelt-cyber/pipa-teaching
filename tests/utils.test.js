const test = require('node:test')
const assert = require('node:assert/strict')
const { bjDate, addDays, weekStart, calcStreak, csvCell, buildTaskCsv } = require('../cloudfunctions/api/utils')

test('北京时间跨日与自然周周一起算', () => {
  assert.equal(bjDate(Date.parse('2026-10-11T16:00:00Z')), '2026-10-12')
  assert.equal(bjDate(Date.parse('2026-10-11T15:59:59Z')), '2026-10-11')
  assert.equal(weekStart('2026-10-11'), '2026-10-05')
  assert.equal(weekStart('2026-10-12'), '2026-10-12')
  assert.equal(addDays('2024-02-28', 1), '2024-02-29')
  assert.equal(calcStreak(['2026-10-11', '2026-10-11', '2026-10-12'], '2026-10-13'), 2)
})
test('CSV 文本公式前缀及控制字符防注入，正常数值保持数值', () => {
  for (const s of ['=SUM(A1)', '+cmd', '-cmd', '@cmd', '\tcmd', '\rcmd', '\ncmd', '\u0000cmd', ' =cmd']) {
    assert.ok(csvCell(s).includes("'"), JSON.stringify(s))
  }
  assert.equal(csvCell(30), '30')
  assert.equal(csvCell(-2), '-2')
  assert.equal(csvCell(1.5), '1.5')
  assert.equal(csvCell('30'), '30')
})
test('CSV BOM、双引号、逗号、换行和备注列完整', () => {
  const csv = buildTaskCsv({}, [{ studentName: '张"甲,乙', note: '=备注\n第二行', durationSec: 30, rating: 5, textComment: '好\r\n继续' }])
  assert.equal(csv.charCodeAt(0), 0xfeff)
  assert.match(csv, /备注/)
  assert.match(csv, /"张""甲,乙"/)
  assert.match(csv, /"'=备注\n第二行"/)
  assert.match(csv, /"好\r\n继续"/)
  assert.match(csv, /,30,5,/)
})
