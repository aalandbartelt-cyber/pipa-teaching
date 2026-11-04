const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createCloud, loadCloudFunction } = require('./helpers-cloud')
const { createLifecycle } = require('../cloudfunctions/api/lifecycle')
const DAY = 86400000
const NOW = Date.now()
const reviewed = new Date(NOW - 61 * DAY)
const stale = new Date(NOW - 80 * 3600000)
const student = { _id: 'student-a', role: 'student', name: '甲', status: 'active' }
const teacher = { _id: 'teacher-a', role: 'teacher', name: '老师', status: 'active' }
const fileID = 'cloud://memory.bucket/checkins/student-a/a.mp4'
const withCleanEnabled = fn => async () => {
  process.env.CLEANUP_ENABLED = 'true'
  try { return await fn() } finally { delete process.env.CLEANUP_ENABLED }
}

test('清理删除失败释放点评锁，作业可继续被点评', withCleanEnabled(async () => {
  const h = createCloud({ users: [student], submissions: [{ _id: 's1', studentId: 'student-a', status: 'read', reviewedAt: reviewed, fileID, textComment: '评语' }] }, { openid: '', source: 'wx_trigger' })
  const r = await createLifecycle({ db: h.db, cloud: h.cloud }).cleanup({ dryRun: false, now: NOW, triggerType: 'Timer', triggerName: 'lifecycleCleanup' })
  assert.equal(r.data.retry, 1)
  const row = h.rows('submissions')[0]
  assert.equal(row.videoCleanupToken, undefined)
  assert.equal(row.videoStatus, undefined)
  assert.equal(row.status, 'read')
  assert.equal(row.fileID, fileID)
  assert.equal(row.textComment, '评语')
}))

test('未执行删除的上传清理同样恢复状态，不阻塞重新附加', withCleanEnabled(async () => {
  const id = createHash('sha256').update(fileID).digest('hex')
  const h = createCloud({ users: [student], uploads: [{ _id: id, fileID, ownerId: 'student-a', prefix: 'checkins', status: 'pending', createdAt: stale }] }, { openid: '', source: 'wx_trigger' })
  const r = await createLifecycle({ db: h.db, cloud: h.cloud }).cleanup({ dryRun: false, now: NOW, triggerType: 'Timer', triggerName: 'lifecycleCleanup' })
  assert.equal(r.data.retry, 1)
  assert.equal(h.rows('uploads')[0].status, 'pending')
}))

test('清理未开启或非可信来源只做预演，不删文件', async () => {
  const h = createCloud({ users: [student], submissions: [{ _id: 's1', studentId: 'student-a', status: 'read', reviewedAt: reviewed, fileID }] }, { openid: '' })
  const lifecycle = createLifecycle({ db: h.db, cloud: h.cloud })
  const preview = await lifecycle.cleanup({ dryRun: true, now: NOW })
  assert.equal(preview.data.candidates, 1)
  const blocked = await lifecycle.cleanup({ dryRun: false, now: NOW, triggerType: 'Timer', triggerName: 'lifecycleCleanup' })
  assert.equal(blocked.code, 'CLEANUP_DISABLED')
  assert.equal(h.calls.filter(c => c.kind === 'deleteFile').length, 0)
})

test('上传意图先生成可回收登记，重复请求复用同一路径', async () => {
  const h = createCloud({ users: [student] })
  const main = loadCloudFunction('api', h, { CLOUD_STORAGE_BUCKET: 'bucket-a' }).main
  const first = await main({ action: 'createUploadIntent', prefix: 'checkins', ext: '.mp4', requestId: 'request-1' })
  assert.equal(first.ok, true)
  assert.match(first.data.fileID, /^cloud:\/\/memory\.bucket-a\/checkins\/student-a\/[0-9a-f]{64}\.mp4$/)
  assert.match(first.data.cloudPath, /^checkins\/student-a\/[0-9a-f]{64}\.mp4$/)
  assert.equal(h.rows('uploads').length, 1)
  assert.equal(h.rows('uploads')[0].status, 'pending')
  const again = await main({ action: 'createUploadIntent', prefix: 'checkins', ext: '.mp4', requestId: 'request-1' })
  assert.equal(again.data.fileID, first.data.fileID)
  assert.equal(h.rows('uploads').length, 1)
  const registered = await main({ action: 'registerUpload', prefix: 'checkins', fileID: first.data.fileID })
  assert.equal(registered.ok, true)
})

test('缺少上传配置时明确失败，不猜测存储桶', async () => {
  const h = createCloud({ users: [student] })
  const main = loadCloudFunction('api', h).main
  const r = await main({ action: 'createUploadIntent', prefix: 'checkins', ext: '.mp4', requestId: 'r' })
  assert.equal(r.code, 'CONFIG_UNAVAILABLE')
  assert.equal(h.rows('uploads').length, 0)
})

test('学生只能对打卡创建上传意图，老师不能替学生打卡路径上传', async () => {
  const h = createCloud({ users: [student, teacher] }, { openid: 'teacher-a' })
  const main = loadCloudFunction('api', h, { CLOUD_STORAGE_BUCKET: 'bucket-a' }).main
  assert.equal((await main({ action: 'createUploadIntent', prefix: 'checkins', ext: '.mp4', requestId: 'r' })).code, 'FORBIDDEN')
  assert.equal((await main({ action: 'createUploadIntent', prefix: 'videos', ext: '.mp4', requestId: 'r' })).ok, true)
})

test('上传后未登记的文件也在清理范围内，不会永久残留', async () => {
  const h = createCloud({ users: [student] }, { now: stale })
  const main = loadCloudFunction('api', h, { CLOUD_STORAGE_BUCKET: 'bucket-a' }).main
  await main({ action: 'createUploadIntent', prefix: 'checkins', ext: '.mp4', requestId: 'request-2' })
  const r = await createLifecycle({ db: h.db, cloud: h.cloud }).cleanup({ dryRun: true, now: NOW })
  assert.ok(r.data.results.some(item => item.candidate && item.collection === 'uploads'))
})

test('注销未完成的用户不能重新登记，完成后可以', async () => {
  const jobId = createHash('sha256').update('account:student-a').digest('hex')
  const pending = createCloud({ users: [{ _id: 'student-a', role: '', name: '' }], deletionJobs: [{ _id: jobId, status: 'deleting', openid: 'secret' }] })
  const blocked = loadCloudFunction('auth', pending, { STUDENT_CODE: 'CLASS', TEACHER_CODE: 'TEACH' }).main
  assert.equal((await blocked({ action: 'setRole', role: 'student', name: '甲', code: 'CLASS' })).code, 'ACCOUNT_DELETING')
  assert.equal(pending.rows('users')[0].role, '')
  const done = createCloud({ users: [{ _id: 'student-a', role: '', name: '' }], deletionJobs: [{ _id: jobId, status: 'completed' }] })
  const allowed = loadCloudFunction('auth', done, { STUDENT_CODE: 'CLASS', TEACHER_CODE: 'TEACH' }).main
  assert.equal((await allowed({ action: 'setRole', role: 'student', name: '甲', code: 'CLASS' })).ok, true)
})

test('长哈希主键的"文档不存在"按无注销任务处理，登记不被阻断（实机故障回归）', async () => {
  const hashId = 'c73337cc7475c8caeb28f' + 'a'.repeat(43)
  const h = createCloud({ users: [{ _id: 'student-a', role: '', name: '' }] }, { fail: async (kind, collection) => {
    if (collection === 'deletionJobs' && kind === 'doc.get') {
      throw Object.assign(new Error('document.get:fail document with _id ' + hashId + ' does not exist'), { errCode: -1 })
    }
  } })
  const main = loadCloudFunction('auth', h, { STUDENT_CODE: 'CLASS', TEACHER_CODE: 'TEACH' }).main
  const r = await main({ action: 'setRole', role: 'teacher', name: '李宁', code: 'TEACH' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(h.rows('users')[0].role, 'teacher')
  assert.equal(h.rows('logs').length, 0)
})

test('真正的读取故障仍然如实上报，不伪装成无注销任务', async () => {
  const h = createCloud({ users: [{ _id: 'student-a', role: '', name: '' }] }, { fail: async (kind, collection) => {
    if (collection === 'deletionJobs' && kind === 'doc.get') throw Object.assign(new Error('request timeout'), { errCode: -1 })
  } })
  const main = loadCloudFunction('auth', h, { STUDENT_CODE: 'CLASS', TEACHER_CODE: 'TEACH' }).main
  assert.equal((await main({ action: 'setRole', role: 'teacher', name: '李宁', code: 'TEACH' })).code, 'INTERNAL')
  assert.equal(h.rows('users')[0].role, '')
})

test('deletionJobs 缺失或主键直读失败都不阻断登录，真实故障如实上报并记录错误码与原因', async () => {
  const missing = createCloud({ users: [] }, { fail: async (kind, collection) => {
    if (collection === 'deletionJobs' && kind === 'doc.get') throw Object.assign(new Error('database collection not exists'), { errCode: -502005 })
  } })
  const login = loadCloudFunction('auth', missing, { STUDENT_CODE: 'CLASS' }).main
  const fresh = await login({ action: 'login' })
  assert.equal(fresh.ok, true)
  assert.equal(fresh.data.isNew, true)
  assert.equal(missing.rows('logs').length, 0)

  // 主键直读失败（如 -1 文档不存在）必须回退 _openid 查询而不是报 INTERNAL。
  const fallback = createCloud({ users: [] }, { fail: async (kind, collection) => {
    if (collection === 'users' && kind === 'doc.get') throw Object.assign(new Error('document not exists'), { errCode: -1 })
  } })
  const login2 = loadCloudFunction('auth', fallback, {}).main
  assert.equal((await login2({ action: 'login' })).data.isNew, true)

  // 真正的查询故障仍如实上报，并把错误码与 SDK 原因写进日志。
  const broken = createCloud({ users: [] }, { fail: async (kind, collection) => {
    if (collection === 'users' && kind === 'get') throw Object.assign(new Error('network down'), { errCode: -1 })
  } })
  const failing = loadCloudFunction('auth', broken, {}).main
  const r = await failing({ action: 'login' })
  assert.equal(r.code, 'INTERNAL')
  const log = broken.rows('logs')[0]
  assert.equal(log.detail, '-1')
  assert.equal(log.cause, 'network down')
})

test('任务附件：图片≤6、视频1条、关联技法视频≤9，均须已登记且在任务中引用保护', async () => {
  const img1 = 'cloud://memory.bucket/tasks/teacher-a/i1.jpg'
  const img2 = 'cloud://memory.bucket/tasks/teacher-a/i2.png'
  const vid = 'cloud://memory.bucket/tasks/teacher-a/v.mp4'
  const seed = { users: [teacher], videos: [{ _id: 'video-1', title: '轮指', technique: '轮指', track: '', date: '2026-10-13' }], uploads: [img1, img2, vid].map(fileID => ({ _id: createHash('sha256').update(fileID).digest('hex'), fileID, ownerId: 'teacher-a', prefix: 'tasks', status: 'pending' })) }
  const h = createCloud(seed, { openid: 'teacher-a' })
  const main = loadCloudFunction('api', h).main
  const base = { title: '练习', start: '2026-10-13', deadline: '2026-10-20' }
  const many = Array.from({ length: 7 }, (_, i) => 'cloud://memory.bucket/tasks/teacher-a/x' + i + '.jpg')
  assert.equal((await main({ action: 'addTask', task: { ...base, images: many } })).code, 'BAD_REQUEST')
  assert.equal((await main({ action: 'addTask', task: { ...base, images: ['cloud://memory.bucket/tasks/teacher-a/a.gif'] } })).code, 'BAD_REQUEST')
  assert.equal((await main({ action: 'addTask', task: { ...base, images: ['cloud://memory.bucket/tasks/teacher-a/nope.jpg'] } })).code, 'BAD_FILE')
  assert.equal((await main({ action: 'addTask', task: { ...base, videoIds: ['missing'] } })).code, 'BAD_REQUEST')
  assert.equal(h.rows('tasks').length, 0)

  const created = await main({ action: 'addTask', task: { ...base, images: [img1, img2], videoFileID: vid, videoIds: ['video-1'] } })
  assert.equal(created.ok, true)
  const task = h.rows('tasks')[0]
  assert.deepEqual(task.images, [img1, img2])
  assert.equal(task.videoFileID, vid)
  assert.deepEqual(task.videoIds, ['video-1'])
  assert.ok(h.rows('uploads').every(row => row.status === 'attached' && row.referenceCollection === 'tasks' && row.referenceId === created.id))

  // 任务引用的附件受清理保护，不会被当孤儿删除。
  assert.equal((await main({ action: 'deleteUploadedFile', fileID: img1 })).data.skipped, true)
  // 列表与单条读取注入关联视频摘要。
  const list = await main({ action: 'taskList' })
  assert.deepEqual(list.data[0].linkedVideos, [{ id: 'video-1', title: '轮指', technique: '轮指', track: '', date: '2026-10-13' }])
})

test('tasks 前缀上传仅老师可用', async () => {
  const studentSide = createCloud({ users: [student] }, { openid: 'student-a' })
  const studentMain = loadCloudFunction('api', studentSide, { CLOUD_STORAGE_BUCKET: 'bucket-a' }).main
  assert.equal((await studentMain({ action: 'createUploadIntent', prefix: 'tasks', ext: '.jpg', requestId: 'r1' })).code, 'FORBIDDEN')
  const teacherSide = createCloud({ users: [teacher] }, { openid: 'teacher-a' })
  const teacherMain = loadCloudFunction('api', teacherSide, { CLOUD_STORAGE_BUCKET: 'bucket-a' }).main
  assert.equal((await teacherMain({ action: 'createUploadIntent', prefix: 'tasks', ext: '.jpg', requestId: 'r1' })).ok, true)
})

test('排行榜对学生隐藏其他学生身份，仅本人可识别自己', async () => {
  const h = createCloud({ users: [student, { _id: 'student-b', role: 'student', name: '乙', status: 'active' }] })
  const rows = (await loadCloudFunction('api', h).main({ action: 'rank' })).data
  const other = rows.find(row => row.name === '乙')
  assert.equal(other.id.length, 64)
  assert.equal(other.isSelf, false)
  const self = rows.find(row => row.name === '甲')
  assert.equal(self.id, 'student-a')
  assert.equal(self.isSelf, true)
})

test('学生首页不因他人视频增长而失败，统计只含分发给自己的视频', async () => {
  const h = createCloud({ users: [student], videos: [
    { _id: 'v1', targetType: 'all', targetIds: [], watchedBy: [] },
    { _id: 'v2', targetType: 'part', targetIds: ['student-b'], watchedBy: [] },
    { _id: 'v3', targetType: 'part', targetIds: ['student-a'], watchedBy: [] }
  ] })
  const r = await loadCloudFunction('api', h).main({ action: 'homeSummary' })
  assert.equal(r.ok, true)
  assert.equal(r.data.unwatched, 2)
})

test('视频分发人数、日期与时长超限明确拒绝，合法参数写入', async () => {
  const videoFile = 'cloud://memory.bucket/videos/teacher-a/v.mp4'
  const h = createCloud({ users: [teacher], uploads: [{ _id: 'u1', fileID: videoFile, ownerId: 'teacher-a', prefix: 'videos', status: 'pending' }] }, { openid: 'teacher-a' })
  const main = loadCloudFunction('api', h).main
  const base = { requestId: 'v1', title: '标题', technique: '轮指', track: '', date: '2026-10-13', durationSec: 90, fileID: videoFile, targetType: 'all', targetIds: [] }
  assert.equal((await main({ action: 'addVideo', video: { ...base, targetIds: Array.from({ length: 101 }, (_, i) => 's' + i) } })).code, 'BAD_REQUEST')
  assert.equal((await main({ action: 'addVideo', video: { ...base, date: '10月13日' } })).code, 'BAD_REQUEST')
  assert.equal((await main({ action: 'addVideo', video: { ...base, durationSec: 0 } })).code, 'BAD_DURATION')
  assert.equal((await main({ action: 'addVideo', video: { ...base, durationSec: 400 } })).code, 'BAD_DURATION')
  assert.equal(h.rows('videos').length, 0)
  assert.equal((await main({ action: 'addVideo', video: base })).ok, true)
})
