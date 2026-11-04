const test = require('node:test')
const assert = require('node:assert/strict')
const { createCloud, loadCloudFunction } = require('./helpers-cloud')
const { bjDate, addDays, weekStart } = require('../cloudfunctions/api/utils')
const owner = { _id: 'student-a', name: '甲', role: 'student', status: 'active' }
function fixture(seed = {}, options = {}) {
  const h = createCloud({ users: [owner, { _id: 'teacher-a', name: '老师', role: 'teacher', status: 'active' }], tasks: [{ _id: 'task-a', start: addDays(bjDate(), -1), deadline: addDays(bjDate(), 1) }], ...seed }, options)
  return { h, main: loadCloudFunction('api', h).main }
}
test('完整上传登记→提交→重复提交→安全回收不会删除已关联视频', async () => {
  const { h, main } = fixture()
  const fileID = 'cloud://memory.bucket/checkins/student-a/a.mp4'
  assert.equal((await main({ action: 'registerUpload', prefix: 'checkins', fileID })).ok, true)
  const event = { action: 'addSubmission', submission: { fileID, taskId: 'task-a', durationSec: 30, requestId: 'a' } }
  const created = await main(event)
  assert.equal(created.ok, true); assert.equal(created.awardedPoints, 10)
  assert.equal((await main(event)).duplicated, true)
  const deletion = await main({ action: 'deleteUploadedFile', fileID })
  assert.equal(deletion.data.skipped, true)
  assert.equal(h.rows('submissions').length, 1)
  assert.equal(h.calls.filter(c => c.kind === 'deleteFile').length, 0)
})
test('注销缺少确认无写入，确认后注销中账号也可恢复', async () => {
  const { h, main } = fixture({ users: [{ ...owner, status: 'deleting' }] })
  const no = await main({ action: 'deleteAccount' }); assert.equal(no.code, 'CONFIRM_REQUIRED')
  assert.equal(h.rows('users').length, 1)
  const yes = await main({ action: 'deleteAccount', confirm: true })
  assert.equal(yes.ok, true); assert.equal(yes.data.deleted, true)
  assert.equal(h.rows('users').some(u => u._id === 'student-a'), false)
  assert.equal((await main({ action: 'deleteAccount', confirm: true })).ok, true)
})
test('学生自然周统计给出myWeekCount并去重', async () => {
  const today = bjDate(), monday = weekStart(today)
  const { main } = fixture({ submissions: [
    { _id: 'a', studentId: 'student-a', date: today },
    { _id: 'b', studentId: 'student-a', date: today },
    { _id: 'c', studentId: 'student-a', date: addDays(monday, -1) }
  ] })
  const r = await main({ action: 'studentStats' })
  assert.equal(r.data.myWeekCount, 1)
  assert.equal(r.data.score, 20)
})
test('清理已claim的作业拒绝同时点评，已清理的记录仍可更新文字点评', async () => {
  const { main, h } = fixture({ submissions: [{ _id: 'a', studentId: 'student-a', videoStatus: 'deleting', videoCleanupToken: 'claimed', textComment: '旧评语' }] }, { openid: 'teacher-a' })
  const event = { action: 'saveReview', id: 'a', rating: 5, textComment: '新评语', voiceAction: 'keep' }
  const r = await main(event)
  assert.equal(r.code, 'VIDEO_CLEANUP_BUSY')
  assert.equal(h.rows('submissions')[0].textComment, '旧评语')
  await h.db.collection('submissions').doc('a').update({ data: { videoStatus: 'deleted', videoCleanupToken: h.db.command.remove(), fileID: '' } })
  assert.equal((await main(event)).ok, true)
})
test('注册上传仅限自己环境且不允许角色错误目录', async () => {
  const { main } = fixture()
  assert.equal((await main({ action: 'registerUpload', prefix: 'checkins', fileID: 'cloud://other.bucket/checkins/student-a/a.mp4' })).ok, false)
  assert.equal((await main({ action: 'registerUpload', prefix: 'videos', fileID: 'cloud://memory.bucket/videos/student-a/a.mp4' })).code, 'FORBIDDEN')
})
