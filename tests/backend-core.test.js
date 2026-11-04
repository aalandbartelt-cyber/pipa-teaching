const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { ROOT, createCloud, loadCloudFunction } = require('./helpers-cloud')
const { bjDate, addDays } = require('../cloudfunctions/api/utils')
const student = { _id: 'student-a', role: 'student', name: '甲', status: 'active' }
const teacher = { _id: 'teacher-a', role: 'teacher', name: '老师甲', status: 'active' }
const file = (prefix, owner = 'student-a', suffix = 'a.mp4') => `cloud://memory.bucket/${prefix}/${owner}/${suffix}`
const upload = (fileID, ownerId = 'student-a', extra = {}) => ({ _id: 'upload-' + fileID, fileID, ownerId, prefix: fileID.split('/')[3], status: 'pending', ...extra })
const task = { _id: 'task-a', title: '练习', start: addDays(bjDate(), -1), deadline: addDays(bjDate(), 2) }
function api(seed = {}, options = {}) {
  const h = createCloud({ users: [student, teacher], tasks: [task], ...seed }, options)
  return { h, main: loadCloudFunction('api', h).main }
}
function auth(seed = {}, options = {}, env = { STUDENT_CODE: 'CLASS', TEACHER_CODE: 'TEACH' }) {
  const h = createCloud(seed, options)
  return { h, main: loadCloudFunction('auth', h, env).main }
}
const submissionEvent = extra => ({ action: 'addSubmission', submission: { taskId: 'task-a', requestId: 'request-a', fileID: file('checkins'), durationSec: 30, note: '练习备注', ...extra } })
const videoEvent = extra => ({ action: 'addVideo', video: { requestId: 'request-v', title: '视频标题', technique: '技法', track: '曲目', durationSec: 90, fileID: file('videos', 'teacher-a'), ...extra } })

test('auth 缺失学生码配置不能用任意非空码注册', async () => {
  const { h, main } = auth({}, {}, {})
  assert.equal((await main({ action: 'setRole', role: 'student', name: '甲', code: 'anything' })).code, 'CONFIG_UNAVAILABLE')
  assert.equal(h.rows('users').length, 0)
})
test('auth 用旧随机 _id 更新旧用户且检测姓名', async () => {
  const { h, main } = auth({ users: [{ _id: 'legacy', _openid: 'student-a', role: '' }] })
  assert.equal((await main({ action: 'setRole', role: 'student', name: '甲', code: 'CLASS' })).ok, true)
  assert.equal(h.rows('users')[0].role, 'student')
  assert.equal(h.rows('users')[0]._id, 'legacy')
  assert.equal(h.calls.filter(c => c.kind === 'msgSecCheck')[0].detail.content, '甲')
})
for (const suggest of ['risky', 'review', 'unknown']) test(`auth 姓名检测 ${suggest} 不登记`, async () => {
  const { h, main } = auth({}, { suggest })
  assert.equal((await main({ action: 'setRole', role: 'student', name: '甲', code: 'CLASS' })).ok, false)
  assert.equal(h.rows('users').length, 0)
})
test('auth 检测异常日志 await 且日志失败不掩盖主错误或泄漏正文', async () => {
  let logFinished = false
  const { h, main } = auth({}, {
    security: () => { throw new Error('敏感姓名 cloud://private/file') },
    fail: async (kind, collection) => { if (kind === 'add' && collection === 'logs') { await new Promise(resolve => setTimeout(resolve, 5)); logFinished = true; throw new Error('日志不可用') } }
  })
  assert.equal((await main({ action: 'setRole', role: 'student', name: '敏感姓名', code: 'CLASS' })).code, 'CONTENT_CHECK_UNAVAILABLE')
  assert.equal(logFinished, true)
  assert.equal(h.rows('users').length, 0)
  const log = h.calls.find(c => c.collection === 'logs').detail
  assert.doesNotMatch(JSON.stringify(log), /敏感姓名|cloud:\/\//)
})
test('auth deleting 不能重新登记', async () => {
  const { main } = auth({ users: [{ _id: 'student-a', role: '', status: 'deleting' }] })
  assert.equal((await main({ action: 'setRole', role: 'student', name: '甲', code: 'CLASS' })).code, 'ACCOUNT_INACTIVE')
})
for (const user of [{ ...student, status: 'deleting' }, { ...student, status: 'disabled' }, { ...student, role: 'unknown' }]) test(`api 拒绝无效用户 ${user.status}/${user.role}`, async () => {
  const { main } = api({ users: [user] })
  assert.equal((await main({ action: 'homeSummary' })).ok, false)
})
test('api 兼容旧随机 _id 和未设置 status 的学生', async () => {
  const { main } = api({ users: [{ _id: 'legacy', _openid: 'student-a', role: 'student', name: '甲' }] })
  assert.equal((await main({ action: 'homeSummary' })).ok, true)
})
for (const suggest of ['risky', 'review']) test(`api 所有自由文本检测 ${suggest} 不写入`, async () => {
  const events = [
    [{ ...videoEvent(), action: 'addVideo' }, 'videos', 'teacher-a', upload(file('videos', 'teacher-a'), 'teacher-a')],
    [{ action: 'addTask', task: { title: '任务标题', requirement: '说明', deadline: task.deadline } }, 'tasks', 'teacher-a'],
    [submissionEvent(), 'submissions', 'student-a', upload(file('checkins'))],
    [{ action: 'saveReview', id: 'sub-a', rating: 4, textComment: '评语', voiceAction: 'keep' }, 'submissions', 'teacher-a']
  ]
  for (const [event, collection, openid, uploaded] of events) {
    const { h, main } = api({ submissions: [{ _id: 'sub-a', studentId: 'student-a', status: 'unread' }], uploads: uploaded ? [uploaded] : [] }, { openid, suggest })
    const before = h.rows(collection)
    assert.equal((await main(event)).ok, false, event.action)
    assert.deepEqual(h.rows(collection), before, event.action)
  }
})
test('api 视频/任务/备注/评语逐项检测，禁止仅检测合并或漏字段', async () => {
  const { h, main } = api({ uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
  assert.equal((await main(videoEvent())).ok, true)
  assert.equal((await main({ action: 'addTask', task: { title: '任务标题', requirement: '任务说明', deadline: task.deadline } })).ok, true)
  const contents = h.calls.filter(c => c.kind === 'msgSecCheck').map(c => c.detail.content)
  for (const content of ['视频标题', '技法', '曲目', '任务标题', '任务说明', '老师甲']) assert.ok(contents.includes(content), content)
})
test('api 检测异常暂缓写入并持久化脱敏日志', async () => {
  const { h, main } = api({}, { openid: 'teacher-a', security: () => { throw new Error('任务正文 cloud://private/file') } })
  const result = await main({ action: 'addTask', task: { title: '任务正文', deadline: task.deadline } })
  assert.equal(result.code, 'CONTENT_CHECK_UNAVAILABLE')
  assert.equal(h.rows('tasks').length, 1)
  assert.equal(h.rows('logs').length, 1)
  assert.doesNotMatch(JSON.stringify(h.rows('logs')), /任务正文|cloud:\/\//)
})
test('api 普通异常日志失败不掩盖主错误，返回前等待日志', async () => {
  let finished = false
  const { main } = api({}, { fail: async (kind, coll) => {
    if (kind === 'get' && coll === 'tasks') throw new Error('敏感正文 cloud://private/file')
    if (kind === 'add' && coll === 'logs') { await new Promise(r => setTimeout(r, 5)); finished = true; throw new Error('日志失败') }
  } })
  assert.equal((await main({ action: 'taskList' })).code, 'INTERNAL')
  assert.equal(finished, true)
})
const videos = [
  { _id: 'all', targetType: 'all', targetIds: ['student-b'], watchedBy: ['student-a', 'student-b'], likedBy: ['student-b'], teacherId: 'teacher-a' },
  { _id: 'mine', targetType: 'part', targetIds: ['student-a', 'student-b'], watchedBy: [], likedBy: [] },
  { _id: 'other', targetType: 'part', targetIds: ['student-b'], watchedBy: [], likedBy: [] }
]
test('videoList 服务端筛选并移除其他学生身份，保留数量及自己的标识', async () => {
  const { main } = api({ videos })
  const r = await main({ action: 'videoList' })
  assert.deepEqual(r.data.map(v => v.id).sort(), ['all', 'mine'])
  const all = r.data.find(v => v.id === 'all')
  assert.deepEqual(all.watchedBy, ['student-a'])
  assert.deepEqual(all.likedBy, [])
  assert.deepEqual(all.targetIds, [])
  assert.equal(all.watchCount, 2)
  assert.equal(all.likeCount, 1)
  assert.equal(all.targetCount, 1)
  assert.doesNotMatch(JSON.stringify(r), /student-b/)
})
test('videoTargets 学生仅获得自己，未分发视频拒绝访问', async () => {
  const { main } = api({ videos, users: [student, teacher, { _id: 'student-b', role: 'student', name: '乙' }] })
  const allowed = await main({ action: 'videoTargets', id: 'all' })
  assert.equal(allowed.ok, true)
  assert.doesNotMatch(JSON.stringify(allowed), /student-b|乙/)
  assert.equal((await main({ action: 'videoTargets', id: 'other' })).code, 'FORBIDDEN')
})
test('老师共享学生池及所有视频名单', async () => {
  const { main } = api({ videos, users: [student, teacher, { _id: 'student-b', role: 'student', name: '乙' }] }, { openid: 'teacher-a' })
  assert.equal((await main({ action: 'videoTargets', id: 'all' })).data.targets.length, 2)
  assert.equal((await main({ action: 'videoList' })).data.length, 3)
})
for (const action of ['markWatched', 'toggleVideoLike']) test(`${action} 拒绝未分发视频`, async () => {
  const { h, main } = api({ videos })
  assert.equal((await main({ action, id: 'other', liked: true })).code, 'FORBIDDEN')
  assert.deepEqual(h.rows('videos'), videos)
})
test('观看首次返回2分，重复观看0分且数组去重', async () => {
  const { h, main } = api({ videos })
  assert.equal((await main({ action: 'markWatched', id: 'mine' })).awardedPoints, 2)
  assert.equal((await main({ action: 'markWatched', id: 'mine' })).awardedPoints, 0)
  assert.deepEqual(h.rows('videos').find(v => v._id === 'mine').watchedBy, ['student-a'])
})
test('reader task 与 homeSummary/recent/myRecords/latestReview 映射 id', async () => {
  const today = bjDate()
  const { main } = api({ submissions: [{ _id: 'sub-a', studentId: 'student-a', date: today, taskId: 'task-a', status: 'read' }] })
  assert.equal((await main({ action: 'task', id: 'task-a' })).data.id, 'task-a')
  const summary = (await main({ action: 'homeSummary' })).data
  assert.equal(summary.task.id, 'task-a')
  assert.equal(summary.tasks[0].id, 'task-a')
  assert.equal(summary.taskCounts['task-a'], 1)
  assert.equal(summary.myRecords[0].id, 'sub-a')
  assert.equal(summary.latestReview.id, 'sub-a')
  // 首页「老师最新点评」滑块：已点评记录进入 reviews
  assert.equal(summary.reviews.length, 1)
  assert.equal(summary.reviews[0].id, 'sub-a')
})
test('教师 recent 映射 id、自然周去重人数，任务进度按条数', async () => {
  const rows = [1, 2].map(i => ({ _id: 'sub-' + i, studentId: 'student-a', date: bjDate(), taskId: 'task-a', status: 'unread', late: i === 2 }))
  const { main } = api({ submissions: rows }, { openid: 'teacher-a' })
  const result = (await main({ action: 'homeSummary' })).data
  assert.equal(result.recent[0].id, 'sub-1')
  assert.equal(result.submittedIds.length, 1)
  assert.equal(result.lateCount, 1)
  const mine = api({ submissions: rows })
  assert.equal((await mine.main({ action: 'homeSummary' })).data.taskCount, 2)
})
test('rank 日期去重10分，视频内重复观看身份不重复2分', async () => {
  const { main } = api({ submissions: [1, 2].map(i => ({ _id: 's' + i, studentId: 'student-a', date: bjDate() })), videos: [{ _id: 'v', watchedBy: ['student-a', 'student-a'] }] })
  assert.equal((await main({ action: 'rank' })).data.find(r => r.id === 'student-a').score, 12)
})
test('studentStats 遍历视频分页且 latestReview 映射 id', async () => {
  const { main } = api({ videos: Array.from({ length: 121 }, (_, i) => ({ _id: 'v' + i, watchedBy: ['student-a'] })), submissions: [{ _id: 's', studentId: 'student-a', date: bjDate(), status: 'read' }] })
  const result = (await main({ action: 'studentStats' })).data
  assert.equal(result.watchedVideos, 121)
  assert.equal(result.score, 252)
  assert.equal(result.latestReview.id, 's')
})
test('fetchAll 超过5000条明确返回错误，不悄悄截断', async () => {
  const { main } = api({ tasks: Array.from({ length: 5001 }, (_, i) => ({ _id: 't' + i })) })
  assert.equal((await main({ action: 'taskList' })).code, 'DATA_LIMIT_EXCEEDED')
})
test('CSV 老师端包含备注并防公式，学生不能导出', async () => {
  const { main } = api({ submissions: [{ _id: 's', taskId: 'task-a', studentName: '=BAD', note: '\tBAD', durationSec: 30, rating: 4 }] }, { openid: 'teacher-a' })
  const result = await main({ action: 'exportTaskCsv', taskId: 'task-a' })
  assert.equal(result.ok, true)
  assert.match(result.data.csv, /备注/)
  assert.match(result.data.csv, /'=BAD/)
  assert.match(result.data.csv, /'\tBAD/)
  assert.match(result.data.csv, /,30,4,/)
  const mine = api()
  assert.equal((await mine.main({ action: 'exportTaskCsv', taskId: 'task-a' })).code, 'FORBIDDEN')
})
for (const rating of [0, -1, 6, 1.5, 'bad', null]) test(`saveReview 拒绝非法星级 ${rating}`, async () => {
  const { h, main } = api({ submissions: [{ _id: 's', studentId: 'student-a', status: 'unread' }] }, { openid: 'teacher-a' })
  assert.equal((await main({ action: 'saveReview', id: 's', rating, textComment: '评语' })).code, 'BAD_REQUEST')
  assert.equal(h.rows('submissions')[0].status, 'unread')
})
test('saveReview keep 保留旧语音及归属，不要求新登记，并记录 reviewedBy', async () => {
  const old = file('voices', 'teacher-b', 'old.mp3')
  const { h, main } = api({ submissions: [{ _id: 's', studentId: 'student-a', voiceFileID: old, voiceDuration: 15, voiceOwnerId: 'teacher-b' }] }, { openid: 'teacher-a' })
  assert.equal((await main({ action: 'saveReview', id: 's', rating: 5, textComment: '评语', voiceAction: 'keep', voiceFileID: file('voices', 'teacher-a') })).ok, true)
  const row = h.rows('submissions')[0]
  assert.equal(row.reviewedBy, 'teacher-a')
  assert.equal(row.voiceOwnerId, 'teacher-b')
  assert.equal(row.voiceFileID, old)
})
for (const prefix of ['videos', 'checkins', 'voices']) {
  for (const defect of ['foreign', 'unregistered', 'wrong-owner', 'deleted', 'spoof-path', 'traversal']) test(`${prefix} 拒绝 ${defect} 上传`, async () => {
    const owner = prefix === 'checkins' ? 'student-a' : 'teacher-a'
    let id = file(prefix, owner)
    if (defect === 'foreign') id = file(prefix, 'other')
    if (defect === 'spoof-path') id = `cloud://memory.bucket/else/${prefix}/${owner}/a.mp4`
    if (defect === 'traversal') id = file(prefix, owner, '../a.mp4')
    const registered = defect === 'unregistered' ? [] : [upload(id, defect === 'wrong-owner' ? 'other' : owner, { status: defect === 'deleted' ? 'deleted' : 'pending' })]
    const { h, main } = api({ uploads: registered, submissions: [{ _id: 's', studentId: 'student-a', status: 'unread' }] }, { openid: owner })
    const event = prefix === 'videos' ? videoEvent({ fileID: id }) : prefix === 'checkins' ? submissionEvent({ fileID: id }) : { action: 'saveReview', id: 's', rating: 4, voiceAction: 'replace', voiceFileID: id, voiceDuration: 10 }
    assert.equal((await main(event)).code, 'BAD_FILE')
    assert.equal(h.calls.filter(c => c.kind === 'deleteFile').length, 0)
  })
}
test('成功附加视频/语音/作业标记 uploads 并绑定引用', async () => {
  for (const prefix of ['videos', 'checkins', 'voices']) {
    const owner = prefix === 'checkins' ? 'student-a' : 'teacher-a'
    const id = file(prefix, owner)
    const { h, main } = api({ uploads: [upload(id, owner)], submissions: [{ _id: 's', studentId: 'student-a' }] }, { openid: owner })
    const event = prefix === 'videos' ? videoEvent() : prefix === 'checkins' ? submissionEvent() : { action: 'saveReview', id: 's', rating: 5, textComment: '好', voiceAction: 'replace', voiceFileID: id, voiceDuration: 10 }
    const result = await main(event)
    assert.equal(result.ok, true, JSON.stringify(result))
    const registered = h.rows('uploads')[0]
    assert.equal(registered.status, 'attached')
    assert.equal(registered.referenceCollection, prefix === 'videos' ? 'videos' : 'submissions')
    assert.ok(h.rows(registered.referenceCollection).some(row => row._id === registered.referenceId))
    if (prefix === 'voices') assert.equal(h.rows('submissions')[0].voiceOwnerId, owner)
  }
})
for (const kind of ['video', 'submission']) test(`${kind} 并发 requestId 稳定文档去重，重复不删引用文件`, async () => {
  const isVideo = kind === 'video'
  const owner = isVideo ? 'teacher-a' : 'student-a'
  const id = file(isVideo ? 'videos' : 'checkins', owner)
  const { h, main } = api({ uploads: [upload(id, owner)] }, { openid: owner })
  const event = isVideo ? videoEvent() : submissionEvent()
  const results = await Promise.all([main(event), main(event)])
  assert.ok(results.every(r => r.ok), JSON.stringify(results))
  assert.equal(results.filter(r => r.duplicated).length, 1)
  const rows = h.rows(isVideo ? 'videos' : 'submissions')
  assert.equal(rows.length, 1)
  assert.match(rows[0]._id, /^[a-z]+_[a-f0-9]{64}$/)
  assert.equal(h.calls.filter(c => c.kind === 'deleteFile').length, 0)
  if (!isVideo) assert.deepEqual(results.map(r => r.awardedPoints).sort((a, b) => a - b), [0, 10])
})
test('同日不同 requestId 只首次10分', async () => {
  const second = file('checkins', 'student-a', 'b.mp4')
  const { h, main } = api({ uploads: [upload(file('checkins')), upload(second)] })
  const results = await Promise.all([main(submissionEvent()), main(submissionEvent({ fileID: second, requestId: 'request-b' }))])
  assert.ok(results.every(r => r.ok), JSON.stringify(results))
  assert.deepEqual(results.map(r => r.awardedPoints).sort((a, b) => a - b), [0, 10])
  assert.equal(h.rows('submissions').length, 2)
})
test('附加登记失败回滚业务记录，不删除云文件', async () => {
  const { h, main } = api({ uploads: [upload(file('checkins'))] }, { fail: (kind, coll) => { if (kind === 'doc.update' && coll === 'uploads') throw new Error('登记更新失败') } })
  assert.equal((await main(submissionEvent())).ok, false)
  assert.equal(h.rows('submissions').length, 0)
  assert.equal(h.rows('uploads')[0].status, 'pending')
  assert.equal(h.calls.filter(c => c.kind === 'deleteFile').length, 0)
})
test('打卡事务仅使用 SDK 支持的单文档接口且历史同日不再给分', async () => {
  const { h, main } = api({ uploads: [upload(file('checkins'))], submissions: [{ _id: 'legacy', studentId: 'student-a', date: bjDate() }] }, { strictTransactions: true })
  const result = await main(submissionEvent())
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.awardedPoints, 0)
  assert.equal(h.rows('submissions').length, 2)
})

test('每个持久化文本字段单独拒绝，未检测字段不能旁路', async () => {
  const cases = [
    ['video-title', '视频标题', videoEvent(), 'teacher-a', 'videos'],
    ['video-technique', '技法', videoEvent(), 'teacher-a', 'videos'],
    ['video-track', '曲目', videoEvent(), 'teacher-a', 'videos'],
    ['teacher-name', '老师甲', videoEvent(), 'teacher-a', 'videos'],
    ['task-title', '任务标题', { action: 'addTask', task: { title: '任务标题', requirement: '任务说明', deadline: task.deadline } }, 'teacher-a', 'tasks'],
    ['task-requirement', '任务说明', { action: 'addTask', task: { title: '任务标题', requirement: '任务说明', deadline: task.deadline } }, 'teacher-a', 'tasks'],
    ['student-name', '甲', submissionEvent(), 'student-a', 'submissions'],
    ['submission-note', '练习备注', submissionEvent(), 'student-a', 'submissions'],
    ['review-comment', '评语', { action: 'saveReview', id: 's', rating: 3, textComment: '评语' }, 'teacher-a', 'submissions']
  ]
  for (const [name, rejected, event, openid, collection] of cases) {
    const { h, main } = api({ uploads: [upload(file('checkins')), upload(file('videos', 'teacher-a'), 'teacher-a')], submissions: [{ _id: 's', status: 'unread' }] }, {
      openid, security: ({ content }) => ({ result: { suggest: content === rejected ? 'risky' : 'pass' } })
    })
    const before = h.rows(collection)
    assert.equal((await main(event)).code, 'CONTENT_REJECTED', name)
    assert.deepEqual(h.rows(collection), before, name)
  }
})
test('SDK 返回非零错误码即使包含 pass 也不能写入', async () => {
  const options = { security: () => ({ errCode: 87014, result: { suggest: 'pass' } }) }
  const a = auth({}, options)
  assert.equal((await a.main({ action: 'setRole', role: 'student', name: '甲', code: 'CLASS' })).ok, false)
  const b = api({}, { ...options, openid: 'teacher-a' })
  assert.equal((await b.main({ action: 'addTask', task: { title: '练习', deadline: task.deadline } })).ok, false)
})
test('auth 异常日志保留可定位的 SDK 原因，但绝不包含用户输入正文', async () => {
  const { h, main } = auth({}, { fail: kind => { if (kind === 'doc.get') throw new Error('数据库异常') } })
  assert.equal((await main({ action: 'login' })).ok, true)
  const log = h.rows('logs')[0]
  assert.equal(log.code, 'ACCOUNT_STATUS_UNKNOWN')
  assert.equal(log.cause, '数据库异常')
  assert.equal(h.rows('logs').length, 1)
  assert.doesNotMatch(JSON.stringify(log), /cloud:\/\//)
})
test('5000条边界完整成功并探测第5001条', async () => {
  const { main } = api({ tasks: Array.from({ length: 5000 }, (_, i) => ({ _id: 't' + i })) })
  const result = await main({ action: 'taskList' })
  assert.equal(result.ok, true)
  assert.equal(result.data.length, 5000)
})
test('旧语音无 ownerId 时 keep 从原路径补归属，删除只解绑不删云文件', async () => {
  const { h, main } = api({ submissions: [{ _id: 's', voiceFileID: file('voices', 'teacher-b'), voiceDuration: 5 }] }, { openid: 'teacher-a' })
  assert.equal((await main({ action: 'saveReview', id: 's', rating: 3, voiceAction: 'keep' })).ok, true)
  assert.equal(h.rows('submissions')[0].voiceOwnerId, 'teacher-b')
  assert.equal((await main({ action: 'saveReview', id: 's', rating: 3, voiceAction: 'delete' })).ok, true)
  assert.equal(h.rows('submissions')[0].voiceFileID, '')
  assert.equal(h.rows('submissions')[0].voiceOwnerId, '')
  assert.equal(h.calls.filter(c => c.kind === 'deleteFile').length, 0)
})
test('同一请求在文件占用检查期间完成提交，仍返回 duplicated', async () => {
  let entered = false
  let submit
  const { h, main } = api({ uploads: [upload(file('checkins'))] }, { fail: async (kind, coll, detail) => {
    if (!entered && kind === 'get' && coll === 'submissions' && detail.filters && detail.filters.some(f => f.fileID)) {
      entered = true
      const first = await submit()
      assert.equal(first.ok, true)
    }
  } })
  submit = () => main(submissionEvent())
  const result = await submit()
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.duplicated, true)
  assert.equal(result.awardedPoints, 0)
  assert.equal(h.rows('submissions').length, 1)
})
test('文本检测期间用户进入 deleting，事务禁止新写且不附加文件', async () => {
  let h
  const created = api({ uploads: [upload(file('checkins'))] }, { security: async () => {
    await h.db.collection('users').doc('student-a').update({ data: { status: 'deleting' } })
    return { result: { suggest: 'pass' } }
  } })
  h = created.h
  assert.equal((await created.main(submissionEvent())).code, 'ACCOUNT_INACTIVE')
  assert.equal(h.rows('submissions').length, 0)
  assert.equal(h.rows('uploads')[0].status, 'pending')
})
test('视频查询权限在数据库侧过滤，不读取其他分发视频', async () => {
  const { h, main } = api({ videos })
  await main({ action: 'videoList' })
  const query = h.calls.find(c => c.kind === 'get' && c.collection === 'videos')
  assert.ok(query.detail.filters && query.detail.filters.length)
})
test('SDK 异常不包含日志 action 外部正文', async () => {
  const { h, main } = api({}, { fail: kind => { if (kind === 'doc.get') throw new Error('数据库异常正文') } })
  await main({ action: '敏感正文 cloud://private/url' })
  assert.equal(h.rows('logs')[0].action, 'unknown')
  assert.doesNotMatch(JSON.stringify(h.rows('logs')), /敏感正文|cloud:\/\/|数据库异常/)
})
test('分配给其他记录的 attached 文件不能附加新记录', async () => {
  const { h, main } = api({ uploads: [upload(file('checkins'), 'student-a', { status: 'attached', referenceCollection: 'submissions', referenceId: 'other' })] })
  assert.equal((await main(submissionEvent())).code, 'DUP_FILE')
  assert.equal(h.rows('submissions').length, 0)
})
test('同 requestId 不同身份隔离，未携带 requestId 视频拒绝写入', async () => {
  const { h, main } = api({ uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
  assert.equal((await main(videoEvent({ requestId: undefined }))).code, 'BAD_REQUEST')
  const first = await main(videoEvent())
  h.options.openid = 'student-a'
  assert.equal((await main(videoEvent())).code, 'FORBIDDEN')
  assert.equal(h.rows('videos').length, 1)
  assert.equal(first.ok, true)
})
test('video 技法20字与曲目50字检测后完整保存，不默默截断', async () => {
  const technique = '技'.repeat(20)
  const track = '曲'.repeat(50)
  const { h, main } = api({ uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
  assert.equal((await main(videoEvent({ technique, track }))).ok, true)
  assert.equal(h.rows('videos')[0].technique, technique)
  assert.equal(h.rows('videos')[0].track, track)
  const contents = h.calls.filter(c => c.kind === 'msgSecCheck').map(c => c.detail.content)
  assert.ok(contents.includes(technique))
  assert.ok(contents.includes(track))
})
test('api 未知继承属性 action 不能作为 reader 执行', async () => {
  const { main } = api()
  for (const action of ['constructor', 'toString', '__proto__']) assert.equal((await main({ action })).code, 'UNKNOWN_ACTION')
})
test('持久化的日期/时长也须检测，不能把自由正文藏进元数据', async () => {
  const cases = [
    [videoEvent({ date: '日期正文', duration: '时长正文' }), 'teacher-a', 'videos'],
    [{ action: 'addTask', task: { title: '练习', start: '2026-10-01', deadline: '截止正文' } }, 'teacher-a', 'tasks'],
    [submissionEvent({ duration: '时长正文' }), 'student-a', 'submissions']
  ]
  for (const [event, openid, collection] of cases) {
    const { h, main } = api({ uploads: [upload(file('checkins')), upload(file('videos', 'teacher-a'), 'teacher-a')] }, {
      openid, security: ({ content }) => ({ result: { suggest: content.includes('正文') ? 'risky' : 'pass' } })
    })
    const before = h.rows(collection)
    assert.equal((await main(event)).code, 'CONTENT_REJECTED')
    assert.deepEqual(h.rows(collection), before)
  }
})
test('auth SDK 文档不存在抛异常仍可登记新用户', async () => {
  const { h, main } = auth({}, { fail: (kind, coll) => {
    if (kind === 'doc.get' && coll === 'users') throw Object.assign(new Error('document does not exist'), { code: 'DOCUMENT_NOT_FOUND' })
  } })
  const result = await main({ action: 'setRole', role: 'student', name: '甲', code: 'CLASS' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(h.rows('users').length, 1)
})
const digest = value => require('node:crypto').createHash('sha256').update(value).digest('hex')
const deletionJob = extra => ({ _id: digest('account:student-a'), openid: 'student-a', role: 'student', identityIds: ['student-a'], userIds: ['student-a'], status: 'deleting', ...extra })

test('注销 completed 持久化失败且用户已删除，auth 不允许登记换角色并可登录恢复', async () => {
  const h = createCloud({ users: [student] }, { fail: (kind, coll, detail) => {
    if (kind === 'doc.set' && coll === 'deletionJobs' && detail.data.status === 'completed') throw new Error('完成状态保存失败')
  } })
  const deleted = await loadCloudFunction('api', h).main({ action: 'deleteAccount', confirm: true })
  assert.equal(deleted.code, 'DELETE_RETRY')
  assert.equal(h.rows('users').length, 0)
  assert.notEqual(h.rows('deletionJobs')[0].status, 'completed')
  const main = loadCloudFunction('auth', h, { STUDENT_CODE: 'CLASS', TEACHER_CODE: 'TEACH' }).main
  assert.equal((await main({ action: 'setRole', role: 'teacher', name: '新老师', code: 'TEACH' })).code, 'ACCOUNT_DELETING')
  assert.equal(h.rows('users').length, 0)
  const login = await main({ action: 'login' })
  assert.equal(login.ok, true)
  assert.equal(login.data.isNew, false)
  assert.equal(login.data.user.role, 'student')
  assert.equal(login.data.user.status, 'deleting')
})
for (const status of ['deleting', 'retry', 'pending']) test(`auth ${status} 注销任务禁止登记，active 用户登录仍显示 deleting`, async () => {
  const { main } = auth({ users: [student], deletionJobs: [deletionJob({ status })] })
  assert.equal((await main({ action: 'setRole', role: 'teacher', name: '老师', code: 'TEACH' })).code, 'ACCOUNT_DELETING')
  const login = await main({ action: 'login' })
  assert.equal(login.data.user.status, 'deleting')
  assert.equal(login.data.user.role, 'student')
  assert.doesNotMatch(JSON.stringify(login), /workerToken|identityIds|userIds/)
})
test('auth 检测姓名期间新建注销任务，setRole 事务必须读取并拦截', async () => {
  let h
  const created = auth({}, { security: async () => {
    await h.db.collection('deletionJobs').add({ data: deletionJob() })
    return { result: { suggest: 'pass' } }
  } })
  h = created.h
  assert.equal((await created.main({ action: 'setRole', role: 'teacher', name: '老师', code: 'TEACH' })).code, 'ACCOUNT_DELETING')
  assert.equal(h.rows('users').length, 0)
})
test('auth completed 注销后可重新登记，历史删除任务不伪装正在删除', async () => {
  const { main } = auth({ deletionJobs: [deletionJob({ status: 'completed' })] })
  assert.equal((await main({ action: 'login' })).data.isNew, true)
  assert.equal((await main({ action: 'setRole', role: 'teacher', name: '老师', code: 'TEACH' })).ok, true)
})
test('auth 注销任务读取失败不能当成不存在而登记', async () => {
  const { h, main } = auth({}, { fail: (kind, coll) => { if (kind === 'doc.get' && coll === 'deletionJobs') throw new Error('数据库不可用') } })
  assert.equal((await main({ action: 'setRole', role: 'student', name: '甲', code: 'CLASS' })).code, 'INTERNAL')
  assert.equal(h.rows('users').length, 0)
})
test('学生首页数据库先按分发过滤，不受其他学生5001条视频影响', async () => {
  const others = Array.from({ length: 5001 }, (_, i) => ({ _id: 'other-' + i, targetType: 'part', targetIds: ['student-b'] }))
  const mine = { _id: 'mine-v', targetType: 'part', targetIds: ['student-a'], watchedBy: ['student-a'] }
  const { h, main } = api({ videos: [...others, mine, { _id: 'all-v', targetType: 'all' }] })
  const result = await main({ action: 'homeSummary' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.data.score, 2)
  assert.equal(result.data.unwatched, 1)
  const queries = h.calls.filter(c => c.kind === 'get' && c.collection === 'videos')
  assert.ok(queries.length)
  assert.ok(queries.every(c => c.detail.filters && c.detail.filters.length))
  assert.equal((await main({ action: 'rank' })).code, 'DATA_LIMIT_EXCEEDED')
})
test('学生 rank 隐藏别人真实 OPENID，hash 稳定，自己 id 不变，老师保留真实身份', async () => {
  const seed = { users: [student, teacher, { _id: 'legacy-b', _openid: 'real-openid-b', role: 'student', name: '乙' }] }
  const mine = api(seed)
  const first = (await mine.main({ action: 'rank' })).data
  const second = (await mine.main({ action: 'rank' })).data
  assert.deepEqual(first, second)
  assert.equal(first.find(r => r.name === '乙').id, digest('rank:real-openid-b'))
  assert.equal(first.find(r => r.name === '甲').id, 'student-a')
  assert.equal(first.find(r => r.name === '甲').isSelf, true)
  assert.equal(first.find(r => r.name === '乙').isSelf, false)
  assert.doesNotMatch(JSON.stringify(first), /real-openid-b|legacy-b/)
  const teachers = api(seed, { openid: 'teacher-a' })
  assert.equal((await teachers.main({ action: 'rank' })).data.find(r => r.name === '乙').id, 'real-openid-b')
})
test('addVideo 分发超过100个原始id拒绝，不静默截断或去重绕过', async () => {
  for (const ids of [Array.from({ length: 101 }, (_, i) => 's' + i), Array(101).fill('student-a')]) {
    const { h, main } = api({ uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
    assert.equal((await main(videoEvent({ targetType: 'part', targetIds: ids }))).code, 'BAD_REQUEST')
    assert.equal(h.rows('videos').length, 0)
    assert.equal(h.rows('uploads')[0].status, 'pending')
  }
})
for (const target of ['missing', 'teacher-a', 'disabled', 'deleting', '', 3]) test(`addVideo 非真实活动学生分发目标 ${target} 拒绝`, async () => {
  const { h, main } = api({ users: [student, teacher, { _id: 'disabled', role: 'student', status: 'disabled' }, { _id: 'deleting', role: 'student', status: 'deleting' }], uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
  assert.equal((await main(videoEvent({ targetType: 'part', targetIds: [target] }))).code, 'BAD_REQUEST')
  assert.equal(h.rows('videos').length, 0)
})
test('addVideo 共享旧学生身份池，事务内拒绝检测后已注销目标', async () => {
  const seed = { users: [student, teacher, { _id: 'legacy-b', _openid: 'student-b', role: 'student', name: '乙' }], uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }
  const allowed = api(seed, { openid: 'teacher-a' })
  assert.equal((await allowed.main(videoEvent({ targetType: 'part', targetIds: ['student-b'] }))).ok, true)
  let h
  const denied = api(seed, { openid: 'teacher-a', security: async () => {
    await h.db.collection('users').doc('legacy-b').update({ data: { status: 'deleting' } })
    return { result: { suggest: 'pass' } }
  } })
  h = denied.h
  assert.equal((await denied.main(videoEvent({ targetType: 'part', targetIds: ['student-b'] }))).code, 'BAD_REQUEST')
  assert.equal(h.rows('videos').length, 0)
})
for (const invalid of ['2026-02-30', '2026-13-01', '2026-2-01', '日期正文', '2026-10-13T00:00:00Z', '']) test(`addVideo 日期格式或真实日期 ${invalid} 拒绝`, async () => {
  const { h, main } = api({ uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
  assert.equal((await main(videoEvent({ date: invalid }))).code, 'BAD_REQUEST')
  assert.equal(h.rows('videos').length, 0)
})
test('addTask 起止日期必须为真实 YYYY-MM-DD', async () => {
  for (const fields of [{ start: '2026-02-30', deadline: '2026-10-30' }, { start: '2026-10-01', deadline: '2026-10-32' }]) {
    const { main } = api({}, { openid: 'teacher-a' })
    assert.equal((await main({ action: 'addTask', task: { title: '练习', ...fields } })).code, 'BAD_REQUEST')
  }
})
for (const fields of [{ technique: '技'.repeat(21) }, { track: '曲'.repeat(51) }]) test('addVideo 超限技法或曲目拒绝，不截断', async () => {
  const { h, main } = api({ uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
  assert.equal((await main(videoEvent(fields))).code, 'BAD_REQUEST')
  assert.equal(h.rows('videos').length, 0)
})
for (const durationSec of [-1, 301, Infinity, NaN, 'bad']) test(`addVideo 非法时长 ${durationSec} 拒绝`, async () => {
  const { h, main } = api({ uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
  assert.equal((await main(videoEvent({ durationSec }))).code, 'BAD_DURATION')
  assert.equal(h.rows('videos').length, 0)
})
for (const durationSec of [301, 600]) test(`作业时长 ${durationSec} 超过5分钟拒绝`, async () => {
  const { h, main } = api({ uploads: [upload(file('checkins'))] })
  assert.equal((await main(submissionEvent({ durationSec }))).code, 'BAD_DURATION')
  assert.equal(h.rows('submissions').length, 0)
})
test('视频1/300秒与作业15/300秒边界可写入，缺省或0秒视频拒绝', async () => {
  for (const durationSec of [1, 300]) {
    const { main } = api({ uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
    assert.equal((await main(videoEvent({ durationSec }))).ok, true)
  }
  for (const durationSec of [undefined, 0]) {
    const { main } = api({ uploads: [upload(file('videos', 'teacher-a'), 'teacher-a')] }, { openid: 'teacher-a' })
    assert.equal((await main(videoEvent({ durationSec }))).code, 'BAD_DURATION')
  }
  for (const durationSec of [15, 300]) {
    const { main } = api({ uploads: [upload(file('checkins'))] })
    assert.equal((await main(submissionEvent({ durationSec }))).ok, true)
  }
})
for (const prefix of ['videos', 'checkins', 'voices']) test(`${prefix} 当前路径owner正确但环境不符仍拒绝`, async () => {
  const openid = prefix === 'checkins' ? 'student-a' : 'teacher-a'
  const id = file(prefix, openid).replace('memory.bucket', 'foreign.bucket')
  const { h, main } = api({ uploads: [upload(id, openid)], submissions: [{ _id: 's', studentId: 'student-a' }] }, { openid })
  const event = prefix === 'videos' ? videoEvent({ fileID: id }) : prefix === 'checkins' ? submissionEvent({ fileID: id }) : { action: 'saveReview', id: 's', rating: 4, voiceAction: 'replace', voiceFileID: id, voiceDuration: 5 }
  assert.equal((await main(event)).code, 'BAD_FILE')
  assert.equal(h.rows('uploads')[0].status, 'pending')
})
test('上传登记 prefix 必须匹配实际文件类别', async () => {
  const { h, main } = api({ uploads: [upload(file('checkins'), 'student-a', { prefix: 'videos' })] })
  assert.equal((await main(submissionEvent())).code, 'BAD_FILE')
  assert.equal(h.rows('submissions').length, 0)
})
test('taskSubmissions/mySubmissions 返回视频删除状态但不泄露清理token', async () => {
  const videoDeletedAt = new Date('2026-10-13T04:00:00Z')
  const seed = { submissions: [{ _id: 's', taskId: 'task-a', studentId: 'student-a', fileID: '', videoStatus: 'deleted', videoDeletedAt, videoCleanupToken: 'secret-token' }] }
  for (const [openid, action, fields] of [['teacher-a', 'taskSubmissions', { taskId: 'task-a' }], ['student-a', 'mySubmissions', {}]]) {
    const { main } = api(seed, { openid })
    const result = await main({ action, ...fields })
    assert.equal(result.data[0].videoStatus, 'deleted')
    assert.deepEqual(result.data[0].videoDeletedAt, videoDeletedAt)
    assert.doesNotMatch(JSON.stringify(result), /secret-token|videoCleanupToken/)
  }
})
test('保留 saveReview 视频清理保护与 studentStats myWeekCount', async () => {
  const { h, main } = api({ submissions: [{ _id: 's', studentId: 'student-a', date: bjDate(), videoStatus: 'deleting', videoCleanupToken: 'token', status: 'unread' }] }, { openid: 'teacher-a' })
  assert.equal((await main({ action: 'saveReview', id: 's', rating: 3, textComment: '评语' })).code, 'VIDEO_CLEANUP_BUSY')
  assert.equal(h.rows('submissions')[0].status, 'unread')
  h.options.openid = 'student-a'
  assert.equal((await main({ action: 'studentStats' })).data.myWeekCount, 1)
})
test('createUploadIntent 与登记同样按角色前缀拒绝，不丢已有登记/删除路由', async () => {
  for (const [openid, prefix] of [['student-a', 'videos'], ['student-a', 'voices'], ['teacher-a', 'checkins']]) {
    const { main } = api({}, { openid })
    assert.equal((await main({ action: 'createUploadIntent', prefix, requestId: 'intent-a' })).code, 'FORBIDDEN')
  }
  const { main } = api()
  const registered = await main({ action: 'registerUpload', prefix: 'checkins', fileID: file('checkins') })
  assert.equal(registered.ok, true)
  const referenced = api({ submissions: [{ _id: 's', fileID: file('checkins') }] })
  assert.equal((await referenced.main({ action: 'registerUpload', prefix: 'checkins', fileID: file('checkins') })).ok, true)
  const deletion = await referenced.main({ action: 'deleteUploadedFile', fileID: file('checkins') })
  assert.equal(deletion.ok, true)
  assert.equal(deletion.data.reason, 'referenced')
})
test('createUploadIntent 缺失桶配置明确不可用，不能创建上传登记', async () => {
  const { h, main } = api()
  const result = await main({ action: 'createUploadIntent', prefix: 'checkins', requestId: 'intent-a', extension: 'mp4' })
  assert.equal(result.code, 'CONFIG_UNAVAILABLE')
  assert.equal(h.rows('uploads').length, 0)
})

test('api/auth 权限 config 声明 msgSecCheck', () => {
  for (const name of ['api', 'auth']) {
    const filename = path.join(ROOT, 'cloudfunctions', name, 'config.json')
    assert.equal(fs.existsSync(filename), true, name + ' 缺少权限配置')
    assert.ok(JSON.parse(fs.readFileSync(filename, 'utf8')).permissions.openapi.includes('security.msgSecCheck'))
  }
})
