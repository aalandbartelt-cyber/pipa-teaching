const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const root = path.resolve(__dirname, '..')
const plain = value => JSON.parse(JSON.stringify(value))
const tick = () => new Promise(resolve => setImmediate(resolve))
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function event(value) { return { detail: { value }, currentTarget: { dataset: { id: value, type: value, chip: value } } } }
function loadPage(name, overrides = {}) {
  let definition
  const calls = { choose: [], upload: [], publish: [], deleted: [], toast: [], students: 0, list: [] }
  const store = {
    getSession: () => ({ role: 'teacher', userId: 't1', openid: 'open-t1' }),
    today: () => '2026-10-13', getTechniques: () => ['轮指'], getTracks: () => ['十面埋伏'],
    getCached: () => null,
    getStudents: async () => { calls.students++; return [{ id: 's1', name: '学生一' }] },
    listVideos: async options => { calls.list.push(options); return [] },
    chooseVideo: async count => { calls.choose.push(count); return [] },
    prepareVideo: async file => ({ path: file.tempFilePath, durationSec: file.duration || 10, bytes: file.size || 100 }),
    uploadFile: async (file, prefix, progress) => { calls.upload.push({ file, prefix }); progress(45); return 'cloud://' + file },
    addVideo: async video => { calls.publish.push(plain(video)); return { id: video.requestId } },
    deleteFile: async id => { calls.deleted.push(id) },
    ...overrides
  }
  const filename = path.join(root, 'miniprogram/pages', name, name + '.js')
  const realRequire = createRequire(filename)
  const wx = {
    showToast: data => calls.toast.push(data), showLoading() {}, hideLoading() {},
    navigateBack() {}, reLaunch() {}, navigateTo() {}
  }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: id => id.endsWith('/store.js') ? store : realRequire(id),
    Page: page => { definition = page }, wx, console: { error() {}, warn() {} },
    setTimeout: () => 0, clearTimeout() {}, Date, Math
  }, { filename })
  const page = { ...definition, data: plain(definition.data), setData(values, callback) {
    for (const [key, value] of Object.entries(values)) {
      const parts = key.split('.')
      let target = this.data
      for (const part of parts.slice(0, -1)) target = target[part] ||= {}
      target[parts.at(-1)] = value
    }
    if (callback) callback()
  } }
  return { page, store, calls }
}
function files(count) { return Array.from({ length: count }, (_, i) => ({ tempFilePath: 'f' + (i + 1) + '.mp4', duration: 10, size: 100 })) }
async function uploadPage(overrides = {}) {
  const fixture = loadPage('video-upload', overrides)
  await fixture.page.onLoad()
  return fixture
}

test('一次选择六条，选择上限为九且补选不超过剩余容量', async () => {
  const f = await uploadPage()
  f.store.chooseVideo = async count => { f.calls.choose.push(count); return files(count === 9 ? 6 : 3) }
  await f.page.chooseVideo()
  assert.equal(f.calls.choose[0], 9)
  assert.equal(f.page.data.queue.length, 6)
  await f.page.chooseVideo()
  assert.deepEqual(f.calls.choose, [9, 3])
  assert.equal(f.page.data.queue.length, 9)
  await f.page.chooseVideo()
  assert.equal(f.calls.choose.length, 2)
})

test('prepareVideo 单条失败可见且其余视频继续准备和发布', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(6), prepareVideo: async file => {
    if (file.tempFilePath === 'f2.mp4') throw new Error('视频超过限制')
    return { path: file.tempFilePath, durationSec: 10 }
  } })
  await f.page.chooseVideo()
  assert.equal(f.page.data.queue?.length, 6)
  assert.equal(f.page.data.queue[1].status, 'failed')
  assert.match(f.page.data.queue[1].error, /超过限制/)
  await f.page.submit()
  assert.equal(f.calls.publish.length, 5)
  assert.equal(f.page.data.submitting, false)
})

test('六条统一技法曲目日期指定分发，空标题用技法和序号且 requestId 各不相同', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(6) })
  await f.page.chooseVideo()
  f.page.onTrack(event(1))
  f.page.onDate(event('2026-10-12'))
  f.page.setTarget(event('part'))
  f.page.toggleStudent(event('s1'))
  await f.page.submit()
  assert.equal(f.calls.publish.length, 6)
  assert.equal(new Set(f.calls.publish.map(v => v.requestId)).size, 6)
  f.calls.publish.forEach((video, i) => {
    assert.ok(video.requestId)
    assert.equal(video.title, '轮指·' + (i + 1))
    assert.equal(video.technique, '轮指')
    assert.equal(video.track, '十面埋伏')
    assert.equal(video.date, '2026-10-12')
    assert.deepEqual(video.targetIds, ['s1'])
    assert.equal(video.targetType, 'part')
  })
  assert.ok(f.calls.upload.every(v => v.prefix === 'videos'))
  assert.ok(f.page.data.queue.every(v => v.status === 'success' && v.progress === 100))
})

test('发布网络模糊成功保持 fileID/requestId/payload，重试不重传也不重发成功条', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(6) })
  const attempts = []
  f.store.addVideo = async video => {
    attempts.push(plain(video))
    if (video.fileID === 'cloud://f2.mp4' && attempts.filter(v => v.fileID === video.fileID).length === 1) throw new Error('网络超时，结果未知')
  }
  await f.page.chooseVideo()
  f.page.onTitle(event('课堂分解'))
  await f.page.submit()
  assert.equal(attempts.length, 6)
  const failed = f.page.data.queue.find(v => v.status === 'failed')
  assert.ok(failed)
  assert.equal(failed.fileID, 'cloud://f2.mp4')
  assert.equal(failed.progress, 100)
  assert.match(failed.error, /超时/)
  assert.equal(f.page.data.title, '课堂分解')
  assert.deepEqual(f.calls.deleted, [])
  f.page.onTitle(event('新的标题'))
  await f.page.retryItem(event(failed.id))
  assert.equal(f.calls.upload.length, 6)
  assert.equal(attempts.length, 7)
  assert.deepEqual(attempts[6], attempts[1])
  await f.page.submit()
  assert.equal(attempts.length, 7)
})

test('上传失败重试保留输入和请求标识，重新上传仅失败条', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(2) })
  let fail = true
  f.store.uploadFile = async (file, prefix, progress) => {
    f.calls.upload.push({ file, prefix }); progress(37)
    if (file === 'f1.mp4' && fail) { fail = false; throw new Error('上传断网') }
    return 'cloud://' + file
  }
  await f.page.chooseVideo()
  await tick()
  const id = f.page.items[0].requestId
  assert.ok(id)
  // 选择后自动上传：第一条失败可见且进度保留，第二条已完成待发布。
  assert.equal(f.page.data.queue[0].status, 'failed')
  assert.equal(f.page.data.queue[0].progress, 37)
  assert.equal(f.page.data.queue[1].statusText, '待发布')
  f.page.onTitle(event('保留标题'))
  await f.page.submit()
  assert.equal(f.page.data.title, '保留标题')
  assert.equal(f.page.data.queue[0].requestId, id)
  assert.equal(f.page.data.queue[0].status, 'success')
  assert.deepEqual(f.calls.upload.map(v => v.file), ['f1.mp4', 'f2.mp4', 'f1.mp4'])
})

test('准备失败条支持独立重试和移除，移除不删除云文件', async () => {
  let fail = true
  const f = await uploadPage({ chooseVideo: async () => files(2), prepareVideo: async file => {
    if (file.tempFilePath === 'f1.mp4' && fail) throw new Error('准备失败')
    return { path: file.tempFilePath, durationSec: 10 }
  } })
  await f.page.chooseVideo()
  assert.equal(f.page.data.queue?.[0]?.status, 'failed')
  const first = f.page.data.queue[0]
  fail = false
  await f.page.retryItem(event(first.id))
  assert.equal(f.page.data.queue[0].status, 'success')
  f.page.removeItem(event(first.id))
  assert.equal(f.page.data.queue.length, 1)
  assert.deepEqual(f.calls.deleted, [])
})

test('进行中禁止修改批次输入、移除和并发提交，每条进度独立可见', async () => {
  const gate = deferred()
  const f = await uploadPage({ chooseVideo: async () => files(2), getTechniques: () => ['轮指', '扫弦'] })
  f.store.uploadFile = async (file, prefix, progress) => { f.calls.upload.push({ file, prefix }); progress(63); return gate.promise }
  await f.page.chooseVideo()
  const first = f.page.data.queue?.[0]
  assert.ok(first)
  const run = f.page.submit()
  await tick()
  assert.equal(f.page.data.queue[0].status, 'uploading')
  assert.equal(f.page.data.queue[0].progress, 63)
  // 选择后两条都会自动上传，各自进度独立可见。
  assert.equal(f.page.data.queue[1].status, 'uploading')
  assert.equal(f.page.data.queue[1].progress, 63)
  f.page.onTechnique(event(1)); f.page.onTrack(event(1)); f.page.onDate(event('2020-01-01'))
  f.page.onTitle(event('不应写入')); f.page.setTarget(event('part')); f.page.toggleStudent(event('s1'))
  f.page.removeItem(event(first.id)); await f.page.submit()
  assert.equal(f.page.data.techniqueIndex, 0)
  assert.equal(f.page.data.trackIndex, 0)
  assert.equal(f.page.data.date, '2026-10-13')
  assert.equal(f.page.data.title, '')
  assert.equal(f.page.data.targetType, 'all')
  assert.equal(f.page.data.queue.length, 2)
  gate.resolve('cloud://same')
  await run
  assert.equal(f.calls.upload.length, 2)
  assert.ok(f.calls.publish.every(v => v.technique === '轮指'))
})

test('自定义技法曲目按 20/50 长度保留并提交云端校验，不落本地标签存储', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(1) })
  await f.page.chooseVideo()
  f.page.onTechnique(event(f.page.data.techniques.length - 1))
  f.page.onTrack(event(f.page.data.tracks.length - 1))
  assert.equal(typeof f.page.onCustomTechnique, 'function')
  f.page.onCustomTechnique(event('自定义揉弦')); f.page.onCustomTrack(event('自编练习曲'))
  await f.page.submit()
  assert.equal(f.calls.publish[0].technique, '自定义揉弦')
  assert.equal(f.calls.publish[0].track, '自编练习曲')
  const markup = fs.readFileSync(path.join(root, 'miniprogram/pages/video-upload/video-upload.wxml'), 'utf8')
  assert.match(markup, /maxlength="20"/)
  assert.match(markup, /maxlength="50"/)
})

test('上传卸载后过期上传结果不能继续发布或写入新页面状态', async () => {
  const gate = deferred()
  const f = await uploadPage({ chooseVideo: async () => files(1), uploadFile: () => gate.promise })
  await f.page.chooseVideo()
  const run = f.page.submit()
  await tick()
  assert.equal(typeof f.page.onUnload, 'function')
  f.page.onUnload()
  const snapshot = plain(f.page.data)
  gate.resolve('cloud://late')
  await run
  assert.deepEqual(plain(f.page.data), snapshot)
  assert.equal(f.calls.publish.length, 0)
})

test('学生缓存先渲染、静默强制刷新，不调用学生池且接受服务端过滤的空 targetIds', async () => {
  const gate = deferred()
  const cached = [{ id: 'v1', technique: '自定义技法', track: '自编曲', date: '2026-10-13', targetType: 'part', targetIds: [], watchedBy: ['s1'], likedBy: ['s1'], targetCount: 5, watchCount: 3, likeCount: 4 }]
  const f = loadPage('videos', {
    getSession: () => ({ role: 'student', userId: 's1' }), getCached: key => { assert.equal(key, 'videos'); return cached },
    listVideos: options => { f.calls.list.push(plain(options)); return gate.promise }
  })
  const run = f.page.onShow()
  assert.equal(f.page.data.videos.length, 1)
  assert.equal(f.page.data.videos[0].watched, true)
  assert.equal(f.page.data.videos[0].watchText, '')
  assert.equal(f.page.data.videos[0].likeCount, 0)
  assert.ok(f.page.data.chips.includes('自定义技法'))
  assert.ok(f.page.data.chips.includes('《自编曲》'))
  assert.deepEqual(f.calls.list, [{ force: true }])
  gate.resolve(cached)
  await run
  assert.equal(f.calls.students, 0)
  assert.equal(f.page.data.videos.length, 1)
})

test('日期严格验证并降序分组，空和不存在日期归未注明日期', async () => {
  const all = ['2026-10-12', '', '2026-02-30', '2026-10-13', '2026-1-2', '2024-02-29', '2026-04-31', '2026-10-14'].map((date, i) => ({ id: 'v' + i, technique: '轮指', date, targetType: 'all' }))
  const f = loadPage('videos', { listVideos: async () => all })
  await f.page.onShow()
  assert.ok(Array.isArray(f.page.data.groups))
  assert.deepEqual(plain(f.page.data.groups.map(g => g.date)), ['2026-10-14', '2026-10-13', '2026-10-12', '2024-02-29', '未注明日期'])
  assert.equal(f.page.data.groups.at(-1).videos.length, 4)
})

test('近七天包含今天和前六天，排除未来、第七天前和无效日期；切换筛选不请求', async () => {
  const all = ['2026-10-13', '2026-10-07', '2026-10-06', '2026-10-14', '', '2026-02-30'].map((date, i) => ({ id: 'v' + i, technique: i % 2 ? '自定义' : '轮指', track: '自编曲', date, targetType: 'all' }))
  const f = loadPage('videos', { listVideos: async options => { f.calls.list.push(options); return all } })
  await f.page.onShow()
  f.page.pickChip(event('近7天'))
  assert.deepEqual(plain(f.page.data.videos.map(v => v.id)), ['v0', 'v1'])
  f.page.pickChip(event('自定义'))
  assert.equal(f.page.data.videos.length, 3)
  f.page.pickChip(event('《自编曲》'))
  assert.equal(f.page.data.videos.length, 6)
  assert.equal(f.calls.list.length, 1)
})

test('老师列表采用服务端人数，不以截断成员数组代替人数', async () => {
  const f = loadPage('videos', { listVideos: async () => [{ id: 'v1', technique: '轮指', targetType: 'part', targetIds: [], watchedBy: [], likedBy: [], targetCount: 12, watchCount: 8, likeCount: 7 }] })
  await f.page.onShow()
  assert.equal(f.page.data.videos[0].watchText, '8/12')
  assert.equal(f.page.data.videos[0].likeCount, 7)
  assert.equal(f.calls.students, 1)
})

test('同会话刷新失败保留旧数据并提示，不清空当前筛选', async () => {
  let fail = false
  const f = loadPage('videos', { listVideos: async () => {
    if (fail) throw new Error('网络失败')
    return [{ id: 'old', technique: '轮指', targetType: 'all' }]
  } })
  await f.page.onShow()
  f.page.pickChip(event('轮指'))
  fail = true
  await f.page.onShow()
  assert.equal(f.page.data.videos[0].id, 'old')
  assert.equal(f.page.data.activeChip, '轮指')
  assert.ok(f.calls.toast.length)
})

test('跨会话旧 Promise 成功和失败均不污染新用户，标签不跨用户遗留', async () => {
  const old = deferred(), fresh = deferred()
  let session = { role: 'teacher', userId: 't1' }
  const f = loadPage('videos', {
    getSession: () => session, getCached: () => session.userId === 't1' ? [{ id: 'old-cache', technique: '旧用户标签', targetType: 'all' }] : null,
    listVideos: () => session.userId === 't1' ? old.promise : fresh.promise
  })
  const first = f.page.onShow()
  session = { role: 'student', userId: 's2' }
  const second = f.page.onShow()
  assert.equal(f.page.data.videos.length, 0)
  assert.ok(!f.page.data.chips.includes('旧用户标签'))
  fresh.resolve([{ id: 'new', technique: '新标签', targetType: 'part', targetIds: [] }])
  await second
  old.resolve([{ id: 'old', technique: '旧标签', targetType: 'all' }])
  await first
  assert.equal(f.page.data.videos[0].id, 'new')
  assert.equal(f.page.data.role, 'student')
  assert.ok(!f.page.data.chips.includes('旧标签'))
})

test('未登录/隐藏/卸载时列表过期结果被丢弃，旧失败不弹 toast', async () => {
  const old = deferred()
  let session = { role: 'teacher', userId: 't1' }
  const f = loadPage('videos', { getSession: () => session, listVideos: () => old.promise })
  const run = f.page.onShow()
  session = null
  await f.page.onShow()
  old.reject(new Error('旧请求失败'))
  await run
  assert.equal(f.page.data.videos.length, 0)
  assert.equal(f.calls.toast.length, 0)
  assert.equal(typeof f.page.onHide, 'function')
  assert.equal(typeof f.page.onUnload, 'function')
})

test('上传完成后迟到进度回调不能回退已发布进度', async () => {
  let progress
  const f = await uploadPage({ chooseVideo: async () => files(1), uploadFile: async (_, prefix, callback) => {
    progress = callback
    callback(54)
    return 'cloud://done'
  } })
  await f.page.chooseVideo()
  await f.page.submit()
  assert.equal(f.page.data.queue[0].status, 'success')
  progress(62)
  assert.equal(f.page.data.queue[0].progress, 100)
})

test('补选准备中不可并发选择，卸载后的 prepareVideo 结果不写入', async () => {
  const gate = deferred()
  const f = await uploadPage({ chooseVideo: async count => { f.calls.choose.push(count); return files(1) }, prepareVideo: () => gate.promise })
  const run = f.page.chooseVideo()
  await tick()
  await f.page.chooseVideo()
  assert.equal(f.calls.choose.length, 1)
  f.page.onUnload()
  const snapshot = plain(f.page.data)
  gate.resolve({ path: 'late.mp4', durationSec: 10 })
  await run
  assert.deepEqual(plain(f.page.data), snapshot)
})

test('自定义长度边界 20/50 可发，超过长度和空自定义阻止发布', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(1) })
  await f.page.chooseVideo()
  await tick()
  // 选择后即自动上传文件，长度校验只影响发布。
  assert.equal(f.calls.upload.length, 1)
  f.page.onTechnique(event(f.page.data.techniques.length - 1))
  f.page.onTrack(event(f.page.data.tracks.length - 1))
  await f.page.submit()
  assert.equal(f.calls.publish.length, 0)
  f.page.onCustomTechnique(event('技'.repeat(21)))
  f.page.onCustomTrack(event('曲'.repeat(50)))
  await f.page.submit()
  assert.equal(f.calls.publish.length, 0)
  f.page.onCustomTechnique(event('技'.repeat(20)))
  f.page.onCustomTrack(event('曲'.repeat(51)))
  await f.page.submit()
  assert.equal(f.calls.publish.length, 0)
  f.page.onCustomTrack(event('曲'.repeat(50)))
  await f.page.submit()
  assert.equal(f.calls.publish.length, 1)
})

test('指定分发未选学生阻止发布，文件已在选择时自动上传', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(1) })
  await f.page.chooseVideo()
  await tick()
  assert.equal(f.calls.upload.length, 1)
  f.page.setTarget(event('part'))
  await f.page.submit()
  assert.equal(f.calls.publish.length, 0)
  assert.ok(f.calls.toast.some(item => /选择要分发的学生/.test(item.title)))
  assert.equal(f.page.data.submitting, false)
})

test('同会话并发刷新只接收最新请求，刷新期间切换筛选仍用当前选择', async () => {
  const old = deferred(), fresh = deferred()
  let count = 0
  const f = loadPage('videos', { getCached: () => [{ id: 'cached', technique: '轮指', targetType: 'all' }], listVideos: () => ++count === 1 ? old.promise : fresh.promise })
  const first = f.page.onShow()
  const second = f.page.onShow()
  f.page.pickChip(event('轮指'))
  fresh.resolve([{ id: 'new', technique: '轮指', targetType: 'all' }, { id: 'other', technique: '扫弦', targetType: 'all' }])
  await second
  old.resolve([{ id: 'old', technique: '轮指', targetType: 'all' }])
  await first
  assert.deepEqual(plain(f.page.data.videos.map(v => v.id)), ['new'])
  assert.equal(f.page.data.activeChip, '轮指')
})

test('隐藏和卸载实际丢弃列表返回，teacher 学生池失败保留缓存', async () => {
  for (const lifecycle of ['onHide', 'onUnload']) {
    const gate = deferred()
    const f = loadPage('videos', { listVideos: () => gate.promise })
    const run = f.page.onShow()
    f.page[lifecycle]()
    gate.resolve([{ id: 'late', technique: '轮指', targetType: 'all' }])
    await run
    assert.equal(f.page.data.videos.length, 0)
  }
  const f = loadPage('videos', { getCached: () => [{ id: 'cache', technique: '轮指', targetType: 'all' }], getStudents: async () => { throw new Error('学生池失败') } })
  await f.page.onShow()
  assert.equal(f.page.data.videos[0].id, 'cache')
  assert.equal(f.calls.toast.length, 1)
})

test('旧会话列表失败不能提示新会话加载失败', async () => {
  const old = deferred()
  let session = { role: 'teacher', userId: 't1' }
  const f = loadPage('videos', { getSession: () => session, listVideos: () => session.userId === 't1' ? old.promise : Promise.resolve([]) })
  const first = f.page.onShow()
  session = { role: 'student', userId: 's2' }
  await f.page.onShow()
  old.reject(new Error('旧会话失败'))
  await first
  assert.equal(f.calls.toast.length, 0)
})

test('列表和详情模板均仅老师可见观看人数、点赞人数，保留 score-pop', () => {
  const list = fs.readFileSync(path.join(root, 'miniprogram/pages/videos/videos.wxml'), 'utf8')
  const detail = fs.readFileSync(path.join(root, 'miniprogram/pages/video-detail/video-detail.wxml'), 'utf8')
  assert.match(list, /class="video-side" wx:if="\{\{role === 'teacher'\}\}"/)
  assert.doesNotMatch(detail, /\{\{likeCount\}\} 人点赞/)
  assert.doesNotMatch(detail, /完整观看/)
  assert.match(detail, /<score-pop id="scorePop"/)
})

for (const code of ['CONTENT_REJECTED', 'CONTENT_CHECK_RETRY', 'CONTENT_CHECK_UNAVAILABLE', 'BAD_REQUEST']) {
  test(code + ' 明确未写入可修改统一字段重建 payload，保留文件和请求标识且不重发成功条', async () => {
    const f = await uploadPage({ chooseVideo: async () => files(6), getTechniques: () => ['轮指', '扫弦'] })
    const attempts = []
    f.store.addVideo = async video => {
      attempts.push(plain(video))
      if (['cloud://f2.mp4', 'cloud://f5.mp4'].includes(video.fileID) && attempts.filter(v => v.requestId === video.requestId).length === 1) {
        throw Object.assign(new Error('本次未写入'), { code })
      }
    }
    await f.page.chooseVideo()
    f.page.onTitle(event('原始标题'))
    await f.page.submit()
    const failed = f.page.data.queue.filter(item => item.status === 'failed')
    assert.equal(failed.length, 2)
    for (const item of failed) assert.match(item.retryHint || '', /修改统一字段.*重试/)
    f.page.onTitle(event('修正标题'))
    f.page.onTechnique(event(1))
    f.page.onTrack(event(1))
    f.page.onDate(event('2026-10-11'))
    f.page.setTarget(event('part'))
    f.page.toggleStudent(event('s1'))
    await f.page.retryItem(event(failed[0].id))
    await f.page.submit()
    assert.equal(f.calls.upload.length, 6)
    assert.equal(attempts.length, 8)
    const retried = attempts.slice(6)
    retried.forEach((video, i) => {
      assert.equal(video.title, '修正标题')
      assert.equal(video.technique, '扫弦')
      assert.equal(video.track, '十面埋伏')
      assert.equal(video.date, '2026-10-11')
      assert.equal(video.targetType, 'part')
      assert.deepEqual(video.targetIds, ['s1'])
      assert.equal(video.fileID, failed[i].fileID)
      assert.equal(video.requestId, failed[i].requestId)
    })
    assert.ok(f.page.data.queue.every(item => item.status === 'success' && !item.retryHint))
    await f.page.submit()
    assert.equal(attempts.length, 8)
    assert.deepEqual(f.calls.deleted, [])
  })
}

for (const code of [undefined, 'INTERNAL', 'UNKNOWN_ERROR']) {
  test((code || '网络无错误码') + ' 结果未知保留 payload，不能根据错误文案判定可编辑', async () => {
    const f = await uploadPage({ chooseVideo: async () => files(1), getTechniques: () => ['轮指', '扫弦'] })
    const attempts = []
    f.store.addVideo = async video => {
      attempts.push(plain(video))
      if (attempts.length === 1) throw Object.assign(new Error('CONTENT_REJECTED：网络返回未确认'), { code })
    }
    await f.page.chooseVideo()
    f.page.onTitle(event('首次标题'))
    await f.page.submit()
    const item = f.page.data.queue[0]
    assert.equal(item.status, 'failed')
    assert.ok(!item.retryHint)
    f.page.onTitle(event('不能用于未知结果重试的新标题'))
    f.page.onTechnique(event(1))
    f.page.onDate(event('2026-10-10'))
    f.page.setTarget(event('part'))
    f.page.toggleStudent(event('s1'))
    await f.page.retryItem(event(item.id))
    assert.deepEqual(attempts[1], attempts[0])
    assert.equal(f.calls.upload.length, 1)
    assert.deepEqual(f.calls.deleted, [])
  })
}

test('payload 为 null 的失败条重建时每次绑定现有 fileID，不重新上传', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(1) })
  f.store.addVideo = async video => {
    f.calls.publish.push(plain(video))
    if (f.calls.publish.length === 1) throw Object.assign(new Error('明确未写入'), { code: 'BAD_REQUEST' })
  }
  await f.page.chooseVideo()
  await f.page.submit()
  const item = f.page.items[0]
  assert.equal(item.status, 'failed')
  item.payload = null
  f.page.onTitle(event('重新填写的标题'))
  await f.page.retryItem(event(item.id))
  assert.equal(f.calls.publish[1].fileID, item.fileID)
  assert.equal(f.calls.publish[1].requestId, item.requestId)
  assert.equal(f.calls.publish[1].title, '重新填写的标题')
  assert.equal(f.calls.upload.length, 1)
})

test('指定学生超过100人明确提示且不截断、不发布，减少到100人后完整提交', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(1) })
  await f.page.chooseVideo()
  await tick()
  assert.equal(f.calls.upload.length, 1)
  f.page.setTarget(event('part'))
  const ids = Array.from({ length: 101 }, (_, i) => 's' + i)
  ids.forEach(id => f.page.toggleStudent(event(id)))
  await f.page.submit()
  assert.equal(f.calls.publish.length, 0)
  assert.equal(Object.keys(f.page.data.checked).filter(id => f.page.data.checked[id]).length, 101)
  assert.ok(f.calls.toast.some(item => /最多.*100|超过.*100/.test(item.title)))
  f.page.toggleStudent(event(ids.at(-1)))
  await f.page.submit()
  assert.deepEqual(f.calls.publish[0].targetIds, ids.slice(0, 100))
})

test('明确拒绝后重建字段也检查100人上限，阻止重试但不丢失云文件', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(1) })
  f.store.addVideo = async video => {
    f.calls.publish.push(plain(video))
    if (f.calls.publish.length === 1) throw Object.assign(new Error('内容拒绝'), { code: 'CONTENT_REJECTED' })
  }
  await f.page.chooseVideo()
  await f.page.submit()
  const item = f.page.data.queue[0]
  f.page.setTarget(event('part'))
  const ids = Array.from({ length: 101 }, (_, i) => 's' + i)
  ids.forEach(id => f.page.toggleStudent(event(id)))
  f.page.onTitle(event('修正后的标题'))
  await f.page.retryItem(event(item.id))
  assert.equal(f.calls.publish.length, 1)
  assert.equal(f.page.data.queue[0].fileID, item.fileID)
  assert.equal(f.page.data.queue[0].status, 'failed')
  f.page.toggleStudent(event(ids.at(-1)))
  await f.page.retryItem(event(item.id))
  assert.equal(f.calls.publish[1].fileID, item.fileID)
  assert.equal(f.calls.publish[1].title, '修正后的标题')
  assert.deepEqual(f.calls.publish[1].targetIds, ids.slice(0, 100))
  assert.equal(f.calls.upload.length, 1)
})

test('uploadFile 第4参数传每条稳定 requestId：同业务重试复用文件、同路径新业务分别上传', async () => {
  const f = await uploadPage({ chooseVideo: async () => files(2).map(file => ({ ...file, tempFilePath: 'same.mp4' })) })
  const uploaded = new Map(), uploads = [], cloudWrites = []
  let fail = true
  f.store.uploadFile = async (file, prefix, progress, requestId) => {
    uploads.push({ file, prefix, requestId })
    progress(100)
    if (!uploaded.has(requestId)) {
      const fileID = 'cloud://business-' + uploaded.size
      cloudWrites.push({ requestId, fileID })
      uploaded.set(requestId, fileID)
    }
    if (fail) { fail = false; throw new Error('登记响应断网') }
    return uploaded.get(requestId)
  }
  await f.page.chooseVideo()
  await tick()
  const [first, second] = f.page.data.queue
  // 选择后两条各自自动上传；第一条登记失败但保留同一 requestId 与存储路径。
  assert.deepEqual(uploads.map(item => item.requestId), [first.requestId, second.requestId])
  assert.equal(f.page.data.queue[0].status, 'failed')
  await f.page.submit()
  assert.equal(f.page.data.queue[0].status, 'success')
  // 重试复用同一 requestId 与同一云文件，不产生新的云写入。
  assert.deepEqual(uploads.map(item => item.requestId), [first.requestId, second.requestId, first.requestId])
  assert.ok(uploads.every(item => item.file === 'same.mp4' && item.prefix === 'videos'))
  assert.equal(cloudWrites.length, 2)
  assert.notEqual(first.requestId, second.requestId)
  assert.equal(f.page.data.queue[0].fileID, uploaded.get(first.requestId))
  assert.equal(f.page.data.queue[1].fileID, uploaded.get(second.requestId))
  assert.notEqual(f.page.data.queue[0].fileID, f.page.data.queue[1].fileID)
  assert.equal(f.calls.publish.length, 2)
})

test('CONTENT_REJECTED 重试时 media 准备失败项仍能独立恢复且保留标识', async () => {
  let prepareFailed = true
  const f = await uploadPage({ chooseVideo: async () => files(2), prepareVideo: async file => {
    if (file.tempFilePath === 'f2.mp4' && prepareFailed) throw new Error('media 准备失败')
    return { path: file.tempFilePath, durationSec: 10 }
  } })
  const attempts = []
  f.store.addVideo = async video => {
    attempts.push(plain(video))
    if (attempts.length === 1) throw Object.assign(new Error('内容拒绝'), { code: 'CONTENT_REJECTED' })
  }
  await f.page.chooseVideo()
  const ids = f.page.data.queue.map(item => item.requestId)
  await f.page.submit()
  f.page.onTitle(event('修改后'))
  await f.page.retryItem(event(ids[0]))
  assert.equal(attempts[1].title, '修改后')
  assert.equal(attempts[1].fileID, attempts[0].fileID)
  assert.equal(f.page.data.queue[1].status, 'failed')
  prepareFailed = false
  await f.page.retryItem(event(ids[1]))
  assert.ok(f.page.data.queue.every(item => item.status === 'success'))
  assert.deepEqual(plain(f.page.data.queue.map(item => item.requestId)), plain(ids))
  assert.equal(f.calls.upload.length, 2)
})

test('每条明确未写入错误的可修改提示在队列模板显示', () => {
  const markup = fs.readFileSync(path.join(root, 'miniprogram/pages/video-upload/video-upload.wxml'), 'utf8')
  assert.match(markup, /wx:if="\{\{item.retryHint\}\}"/)
  assert.match(markup, /\{\{item.retryHint\}\}/)
})
