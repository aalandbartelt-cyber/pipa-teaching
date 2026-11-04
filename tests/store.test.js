const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
function fixture(handler = async data => {
  if (data.action === 'createUploadIntent') return { ok: true, data: { id: 'intent', cloudPath: data.prefix + '/' + 'student-a' + '/x', fileID: 'cloud://memory.bucket/' + data.prefix + '/student-a/x' } }
  return { ok: true, data: [] }
}) {
  const storage = new Map([['pipa_session', { role: 'student', userId: 'student-a', name: '甲' }]])
  const calls = [], uploaded = []
  const wx = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key),
    cloud: {
      async callFunction({ name, data }) { calls.push({ name, ...data }); return { result: await handler(data, name) } },
      uploadFile(options) { uploaded.push(options.cloudPath); options.success({ fileID: 'cloud://memory.bucket/' + options.cloudPath }); return { onProgressUpdate(fn) { fn({ progress: 70 }) } } },
      async getTempFileURL({ fileList }) { return { fileList: fileList.map(fileID => ({ fileID, status: 0, tempFileURL: 'https://signed.invalid/' + fileID.split('/').pop() })) } },
      deleteFile() { throw new Error('客户端不应直接删除云文件') }, database() { throw new Error('读取必须走受保护云函数') }
    }
  }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/services/store.js'), 'utf8'), { module, exports: module.exports, wx, Date, console, require, setTimeout, clearTimeout })
  return { store: module.exports, storage, calls, uploaded, wx }
}
test('缓存提供30秒有效副本且不被页面修改污染', async () => {
  const f = fixture(async () => ({ ok: true, data: { score: 10 } }))
  await f.store.homeSummary()
  assert.equal(f.store.getCached('home').score, 10)
  const value = f.store.getCached('home'); value.score = 99
  assert.equal(f.store.getCached('home').score, 10)
  await f.store.homeSummary()
  assert.equal(f.calls.length, 1)
})
test('缓存过期后无旧值并重新请求', async () => {
  const realNow = Date.now; let now = 1000; Date.now = () => now
  try {
    const f = fixture(async () => ({ ok: true, data: { score: 10 } }))
    await f.store.homeSummary(); now += 30001
    assert.equal(f.store.getCached('home'), null)
    await f.store.homeSummary(); assert.equal(f.calls.length, 2)
  } finally { Date.now = realNow }
})
test('同会话并发刷新去重，写操作成功使缓存失效', async () => {
  const f = fixture(async data => ({ ok: true, data: data.action === 'homeSummary' ? { score: 10 } : {} }))
  await Promise.all([f.store.homeSummary({ force: true }), f.store.homeSummary({ force: true })])
  assert.equal(f.calls.length, 1)
  await f.store.addTask({ title: '任务' }); assert.equal(f.store.getCached('home'), null)
})
test('切换会话不能使用旧缓存或迟到响应', async () => {
  let finish
  const f = fixture(() => new Promise(resolve => { finish = resolve }))
  const pending = f.store.homeSummary({ force: true })
  f.store.setSession({ role: 'student', userId: 'student-b', name: '乙' })
  finish({ ok: true, data: { score: 100 } })
  await assert.rejects(pending, e => e.code === 'SESSION_CHANGED')
  assert.equal(f.store.getCached('home'), null)
})
test('保留云函数业务错误code和安全提示', async () => {
  const f = fixture(async () => ({ ok: false, code: 'CONTENT_CHECK_UNAVAILABLE', msg: '检测暂不可用' }))
  await assert.rejects(f.store.addTask({}), e => e.code === 'CONTENT_CHECK_UNAVAILABLE' && e.message === '检测暂不可用')
})
test('上传使用本人路径并先创建服务端意图再登记，语音兼容旧传参', async () => {
  const f = fixture(async data => ({ ok: true, data: { id: 'registered', cloudPath: data.prefix + '/student-a/x', fileID: 'cloud://memory.bucket/' + data.prefix + '/student-a/x' } }))
  const fileID = await f.store.uploadFile('/tmp/record.mp3', 'voices/student-a', null, 'voice-request-1')
  assert.match(fileID, /\/voices\/student-a\//)
  assert.equal(f.calls[0].action, 'createUploadIntent')
  assert.equal(f.calls[0].prefix, 'voices')
  assert.equal(f.calls[0].ext, '.mp3')
  assert.equal(f.calls[1].action, 'registerUpload')
  assert.equal(f.calls[1].fileID, fileID)
  assert.match(String(f.uploaded[0]), /^voices\/student-a\//)
})
test('登记失败后重试复用云文件与意图，不制造重复孤儿文件', async () => {
  let attempts = 0
  const f = fixture(async data => {
    if (data.action === 'registerUpload' && ++attempts === 1) return { ok: false, code: 'INTERNAL', msg: '登记失败' }
    if (data.action === 'createUploadIntent') return { ok: true, data: { id: 'intent', cloudPath: 'checkins/student-a/x', fileID: 'cloud://memory.bucket/checkins/student-a/x' } }
    return { ok: true, data: {} }
  })
  await assert.rejects(f.store.uploadFile('/tmp/one.mp4', 'checkins', null, 'checkin-1'))
  const fileID = await f.store.uploadFile('/tmp/one.mp4', 'checkins', null, 'checkin-1')
  assert.equal(fileID, 'cloud://memory.bucket/checkins/student-a/x')
  assert.equal(f.uploaded.length, 1)
  assert.equal(f.calls.filter(c => c.action === 'createUploadIntent').length, 1)
  assert.equal(f.calls.filter(c => c.action === 'registerUpload').length, 2)
})
test('不允许未登录和异人前缀上传', async () => {
  const f = fixture()
  await assert.rejects(f.store.uploadFile('/tmp/a.mp4', 'videos/student-b'))
  f.store.clearSession(); await assert.rejects(f.store.uploadFile('/tmp/a.mp4', 'checkins'))
  assert.equal(f.uploaded.length, 0)
})
test('云文件回收通过服务端受保护接口而非客户端删除', async () => {
  const f = fixture(async () => ({ ok: true, data: { skipped: true, reason: 'referenced' } }))
  const r = await f.store.deleteFile('cloud://memory.bucket/checkins/student-a/a.mp4')
  assert.equal(f.calls[0].action, 'deleteUploadedFile'); assert.equal(r.skipped, true)
})
test('作业读取解析语音视频地址，id兼容已有映射', async () => {
  const f = fixture(async data => ({ ok: true, data: data.action === 'mySubmissions' ? [{ _id: 'sub', fileID: 'cloud://a/v.mp4', voiceFileID: 'cloud://a/v.mp3' }] : { id: 'task', title: '任务' } }))
  const rows = await f.store.listSubmissions()
  assert.equal(rows[0].id, 'sub'); assert.ok(rows[0].voiceFileIDUrl); assert.ok(rows[0].fileIDUrl)
  const t = await f.store.getTask('task'); assert.equal(t.id, 'task'); assert.equal(f.calls.at(-1).action, 'task')
})
test('导出与注销接口已封装并仅完成删除才视成功', async () => {
  const f = fixture(async data => ({ ok: true, data: data.action === 'exportTaskCsv' ? { csv: '\ufeff学生', title: '任务', count: 1 } : { deleted: true } }))
  assert.equal((await f.store.exportTaskCsv('task')).count, 1)
  await assert.rejects(f.store.deleteAccount({ confirm: false }))
  assert.equal((await f.store.deleteAccount({ confirm: true })).deleted, true)
})
test('前端日期与服务端北京时间一致', () => {
  const f = fixture()
  assert.equal(f.store.today(Date.parse('2026-10-12T16:30:00Z')), '2026-10-13')
})
test('任务按起止日期判断进行中，已交条数按 taskId 汇总', async () => {
  const f = fixture(async data => ({
    ok: true,
    data: data.action === 'mySubmissions' ? [{ _id: 's1', taskId: 't1' }, { _id: 's2', taskId: 't1' }, { _id: 's3' }] : []
  }))
  assert.equal(f.store.isTaskCurrent({ start: '2026-10-01', deadline: '2026-10-31' }, '2026-10-13'), true)
  assert.equal(f.store.isTaskCurrent({ deadline: '2026-10-12' }, '2026-10-13'), false)
  assert.equal(f.store.isTaskCurrent({ start: '2026-10-14' }, '2026-10-13'), false)
  assert.equal(f.store.isTaskCurrent({}, '2026-10-13'), true)
  assert.equal(f.store.isTaskCurrent(null, '2026-10-13'), false)
  const counts = await f.store.taskSubmitCounts()
  assert.deepEqual(JSON.parse(JSON.stringify(counts)), { t1: 2 })
})
test('任务附件解析为可访问地址，上传支持 tasks 前缀', async () => {
  const f = fixture(async data => {
    if (data.action === 'taskList') return { ok: true, data: [{ _id: 'task-1', images: ['cloud://memory.bucket/tasks/student-a/i.jpg'], videoFileID: 'cloud://memory.bucket/tasks/student-a/v.mp4', videoIds: ['v1'] }] }
    if (data.action === 'createUploadIntent') return { ok: true, data: { id: 'i', cloudPath: data.prefix + '/student-a/x', fileID: 'cloud://memory.bucket/' + data.prefix + '/student-a/x' } }
    return { ok: true, data: {} }
  })
  const rows = await f.store.listTasks()
  assert.equal(rows[0].id, 'task-1')
  assert.equal(rows[0].imageUrls.length, 1)
  assert.ok(rows[0].imageUrls[0])
  assert.ok(rows[0].videoFileIDUrl)
  const fileID = await f.store.uploadFile('/tmp/photo.jpg', 'tasks', null, 'task-image-1')
  assert.match(fileID, /\/tasks\/student-a\//)
  assert.equal(f.calls.filter(c => c.action === 'createUploadIntent').length, 1)
  await assert.rejects(f.store.uploadFile('/tmp/photo.jpg', 'covers', null, 'c1'))
})
