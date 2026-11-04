const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const tick = () => new Promise(resolve => setImmediate(resolve))
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fixture(overrides = {}) {
  let definition
  const calls = { marks: 0, pause: 0, rewards: [], toast: [], targets: 0 }
  const store = {
    getSession: () => ({ role: 'student', userId: 's1' }),
    getVideo: async () => ({ id: 'v1', technique: '轮指', durationSec: 10, targetType: 'part', targetIds: [], watchedBy: [], likedBy: [], likeCount: 9 }),
    videoTargets: async () => { calls.targets++; return [] },
    markWatched: async () => { calls.marks++; return { awardedPoints: 2 } },
    toggleVideoLike: async (_, liked) => liked,
    ...overrides
  }
  const filename = path.resolve(__dirname, '../miniprogram/pages/video-detail/video-detail.js')
  const realRequire = createRequire(filename)
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: id => id.endsWith('/store.js') ? store : realRequire(id),
    Page: page => { definition = page },
    wx: { createVideoContext: () => ({ pause: () => calls.pause++ }), showToast: data => calls.toast.push(data), reLaunch() {} },
    console: { error() {}, warn() {} }
  }, { filename })
  const page = { ...definition, data: JSON.parse(JSON.stringify(definition.data)),
    setData(data) { Object.assign(this.data, data) },
    selectComponent: () => ({ pop: (points, text) => calls.rewards.push({ points, text }) })
  }
  page.onLoad({ id: 'v1' }); page.onReady()
  return { page, store, calls }
}
function advance(page, start, end, duration = 10) {
  for (let currentTime = start; currentTime <= end; currentTime++) page.onTimeUpdate({ detail: { currentTime, duration } })
}

test('累计不足 80% 不上报，达到后成功才 reported 并使用服务端奖励字段', async () => {
  const gate = deferred()
  const f = fixture({ markWatched: () => { f.calls.marks++; return gate.promise } })
  await f.page.onShow()
  advance(f.page, 0, 7)
  assert.equal(f.calls.marks, 0)
  advance(f.page, 8, 8)
  assert.equal(f.calls.marks, 1)
  assert.equal(f.page.reported, false)
  assert.equal(f.page.reporting, true)
  advance(f.page, 9, 10)
  assert.equal(f.calls.marks, 1)
  gate.resolve({ awardedPoints: 2 })
  await tick()
  assert.equal(f.page.reported, true)
  assert.equal(f.page.reporting, false)
  assert.equal(f.page.data.watched, true)
  assert.deepEqual(f.calls.rewards, [{ points: 2, text: '达到观看标准奖励' }])
})

test('达到 80% 后上报失败可再次 timeupdate 重试且不重复累计要求', async () => {
  const f = fixture()
  f.store.markWatched = async () => { f.calls.marks++; if (f.calls.marks === 1) throw new Error('网络失败'); return { awardedPoints: 2 } }
  await f.page.onShow()
  advance(f.page, 0, 8)
  await tick()
  assert.equal(f.page.reported, false)
  assert.equal(f.page.reporting, false)
  assert.equal(f.page.data.watchError, '网络失败')
  advance(f.page, 8, 8)
  await tick()
  assert.equal(f.calls.marks, 2)
  assert.equal(f.page.data.watched, true)
  assert.equal(f.page.data.watchError, '')
})

test('上报失败后显式重试，不足阈值点击不可提前领取', async () => {
  const f = fixture()
  await f.page.onShow()
  assert.equal(typeof f.page.retryWatch, 'function')
  await f.page.retryWatch()
  assert.equal(f.calls.marks, 0)
  f.store.markWatched = async () => { f.calls.marks++; if (f.calls.marks === 1) throw new Error('重试提示'); return { awardedPoints: 2 } }
  advance(f.page, 0, 8)
  await tick()
  await f.page.retryWatch()
  assert.equal(f.calls.marks, 2)
  assert.equal(f.page.reported, true)
})

test('duplicate 上报只记录成功不重复弹奖励，后续事件不重复上报', async () => {
  const f = fixture({ markWatched: async () => { f.calls.marks++; return { duplicate: true, awardedPoints: 0 } } })
  await f.page.onShow()
  advance(f.page, 0, 8)
  await tick()
  assert.equal(f.page.data.watched, true)
  assert.deepEqual(f.calls.rewards, [])
  advance(f.page, 9, 10)
  await tick()
  assert.equal(f.calls.marks, 1)
})

test('后台暂停播放器并清空 lastTime，恢复不累计后台间隔，卸载也暂停', async () => {
  const f = fixture()
  await f.page.onShow()
  advance(f.page, 0, 3)
  assert.equal(typeof f.page.onHide, 'function')
  f.page.onHide()
  assert.equal(f.calls.pause, 1)
  assert.equal(f.page.lastTime, null)
  advance(f.page, 4, 5)
  assert.equal(f.page.playedSec, 3)
  await f.page.onShow()
  advance(f.page, 6, 7)
  assert.equal(f.page.playedSec, 4)
  f.page.onUnload()
  assert.equal(f.calls.pause, 2)
  assert.equal(f.page.lastTime, null)
})

test('学生不读取分发名单，不根据被隐藏 targets 生成人数，也不显示点赞人数', async () => {
  const f = fixture()
  await f.page.onShow()
  assert.equal(f.calls.targets, 0)
  assert.equal(f.page.data.targetText, '指定学生')
  assert.equal(f.page.data.likeCount, 0)
})

test('老师不能领取奖励，老师详情采用服务端统计和完整名单', async () => {
  const f = fixture({ getSession: () => ({ role: 'teacher', userId: 't1' }),
    getVideo: async () => ({ id: 'v1', technique: '轮指', durationSec: 10, targetType: 'part', watchedBy: ['s1'], likedBy: [], targetCount: 8, watchCount: 5, likeCount: 7 }),
    videoTargets: async () => [{ id: 's1', name: '已看学生' }, { id: 's2', name: '未看学生' }]
  })
  await f.page.onShow()
  assert.equal(f.page.data.targetText, '指定 8 名学生')
  assert.equal(f.page.data.likeCount, 7)
  assert.deepEqual(Array.from(f.page.data.watchedNames), ['已看学生'])
  advance(f.page, 0, 10)
  await tick()
  assert.equal(f.calls.marks, 0)
})

test('卸载后上报成功不得 setData 或弹奖励，失败 Promise 被处理', async () => {
  const gate = deferred()
  const f = fixture({ markWatched: () => gate.promise })
  await f.page.onShow()
  advance(f.page, 0, 8)
  assert.equal(typeof f.page.onUnload, 'function')
  f.page.onUnload()
  gate.resolve({ awardedPoints: 2 })
  await tick()
  assert.equal(f.page.data.watched, false)
  assert.deepEqual(f.calls.rewards, [])
  assert.equal(f.page.reporting, false)
})

test('会话切换期间旧观看上报不更新新用户且重新累计', async () => {
  const gate = deferred()
  let session = { role: 'student', userId: 's1' }
  const f = fixture({ getSession: () => session, markWatched: () => gate.promise })
  await f.page.onShow()
  advance(f.page, 0, 8)
  session = { role: 'student', userId: 's2' }
  await f.page.onShow()
  gate.resolve({ awardedPoints: 2 })
  await tick()
  assert.equal(f.page.data.userId, 's2')
  assert.equal(f.page.data.watched, false)
  assert.equal(f.page.playedSec, 0)
  assert.deepEqual(f.calls.rewards, [])
})

test('旧用户点赞请求不能阻止新用户点赞或解除新请求的并发保护', async () => {
  const old = deferred(), fresh = deferred()
  let session = { role: 'student', userId: 's1' }, count = 0
  const f = fixture({ getSession: () => session, toggleVideoLike: () => ++count === 1 ? old.promise : fresh.promise })
  await f.page.onShow()
  const first = f.page.toggleLike()
  session = { role: 'student', userId: 's2' }
  await f.page.onShow()
  const second = f.page.toggleLike()
  assert.equal(count, 2)
  old.resolve(true)
  await first
  await f.page.toggleLike()
  assert.equal(count, 2)
  fresh.resolve(true)
  await second
  assert.equal(f.page.data.liked, true)
  assert.equal(f.page.data.likeCount, 0)
})

test('上报 reject 在卸载后被处理且不产生错误提示', async () => {
  const gate = deferred()
  const f = fixture({ markWatched: () => gate.promise })
  await f.page.onShow()
  advance(f.page, 0, 8)
  f.page.onUnload()
  gate.reject(new Error('迟到的失败'))
  await tick()
  assert.equal(f.page.data.watchError, '')
  assert.equal(f.page.reporting, false)
})

test('隐藏后重返不重复上报已确认观看，也不因旧读取回退观看状态', async () => {
  const f = fixture()
  await f.page.onShow()
  advance(f.page, 0, 8)
  await tick()
  f.page.onHide()
  await f.page.onShow()
  advance(f.page, 8, 10)
  await tick()
  assert.equal(f.page.data.watched, true)
  assert.equal(f.calls.marks, 1)
})

test('已观看学生及非法/零时长事件不触发观看奖励', async () => {
  const f = fixture({ getVideo: async () => ({ id: 'v1', technique: '轮指', targetType: 'part', watchedBy: ['s1'], likedBy: ['s1'] }) })
  await f.page.onShow()
  advance(f.page, 0, 10)
  assert.equal(f.calls.marks, 0)
  assert.equal(f.page.data.liked, true)
  const empty = fixture()
  await empty.page.onShow()
  advance(empty.page, 0, 20, 0)
  assert.equal(empty.calls.marks, 0)
})

test('旧详情读取不能跨会话写入，未登录时清空详情', async () => {
  const gate = deferred()
  let session = { role: 'student', userId: 's1' }, count = 0
  const f = fixture({ getSession: () => session, getVideo: async () => ++count === 1 ? gate.promise : { id: 'new', technique: '泛音', watchedBy: [], likedBy: [], targetType: 'part' } })
  const first = f.page.onShow()
  session = { role: 'student', userId: 's2' }
  await f.page.onShow()
  gate.resolve({ id: 'old', technique: '轮指', watchedBy: ['s1'], likedBy: [], targetType: 'all' })
  await first
  assert.equal(f.page.data.video.id, 'new')
  session = null
  await f.page.onShow()
  assert.equal(f.page.data.video, null)
})

test('老师无学生时显示“还没有学生”，而非“全部都已观看”', async () => {
  const f = fixture({ getSession: () => ({ role: 'teacher', userId: 't1' }),
    getVideo: async () => ({ id: 'v1', technique: '轮指', durationSec: 10, targetType: 'all', watchedBy: [], likedBy: [], targetCount: 0, watchCount: 0, likeCount: 0 }),
    videoTargets: async () => []
  })
  await f.page.onShow()
  assert.equal(f.page.data.hasTargets, false)
  assert.equal(f.page.data.targetText, '还没有学生')
  assert.equal(f.page.data.watchedNames.length, 0)
  assert.equal(f.page.data.unwatchedNames.length, 0)
})
