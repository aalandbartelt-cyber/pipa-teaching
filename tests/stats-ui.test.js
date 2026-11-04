const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const root = path.resolve(__dirname, '..')
const readPage = (name, ext) => fs.readFileSync(path.join(root, 'miniprogram/pages', name, name + '.' + ext), 'utf8')
// 协议文本模块是纯数据模块，按真实内容加载（其余模块仍用 store 存根）。
const legalDoc = require(path.join(root, 'miniprogram/services/legal.js'))
const tick = () => new Promise(resolve => setImmediate(resolve))
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function loadPage(name, options = {}) {
  let definition
  let session = options.session || { userId: 'student-1', role: 'student', name: '同学' }
  const calls = { toast: [], modal: [], upload: [], deletion: [], pop: [], writes: [], unlink: [], share: [], clipboard: [], launch: [], navigate: [], titles: [], recordStop: 0, audio: [], back: 0, hideLoading: 0, updates: [], timers: [], clearedTimers: [] }
  const handlers = { stop: [], error: [] }
  const recorder = {
    onStop: fn => handlers.stop.push(fn), onError: fn => handlers.error.push(fn),
    offStop: fn => { handlers.stop = handlers.stop.filter(item => item !== fn) },
    offError: fn => { handlers.error = handlers.error.filter(item => item !== fn) },
    start() {}, stop: () => { calls.recordStop++ }
  }
  const store = Object.assign({
    getSession: () => session, getCached: () => null, today: () => '2026-10-13',
    listTasks: async () => [{ id: 'task-1', title: '练习', targetCount: 5 }],
    taskSubmissions: async () => [], getStudents: async () => [],
    listSubmissions: async () => [], publicReviews: async () => [], studentStats: async () => ({ myWeekCount: 2 }),
    homeSummary: async () => ({}), rankList: async () => [],
    getSubmission: async () => ({ id: 'sub-1', studentName: '同学', rating: 4, visibility: 'private' }),
    chooseVideo: async () => [{ tempFilePath: '/new.mp4', duration: 20 }],
    prepareVideo: async file => ({ path: file.tempFilePath, durationSec: 20 }),
    getTask: async id => ({ id }), currentTask: async () => ({ id: 'task-1' }),
    uploadFile: async (file, prefix, onProgress, businessRequestId) => { calls.upload.push({ file, prefix, onProgress, businessRequestId }); return 'cloud://uploaded' },
    deleteFile: async id => calls.deletion.push(id), addSubmission: async () => ({ awardedPoints: 10 }), saveReview: async () => ({})
  }, options.store)
  const wx = Object.assign({
    env: { USER_DATA_PATH: '/sandbox' },
    showToast: args => calls.toast.push(args), showLoading() {}, hideLoading: () => { calls.hideLoading++ }, navigateBack: () => { calls.back++ },
    reLaunch: args => calls.launch.push(args), navigateTo: args => calls.navigate.push(args),
    setNavigationBarTitle: args => calls.titles.push(args && args.title),
    showModal: args => { calls.modal.push(args); args.success({ confirm: options.confirm !== false }) },
    getFileSystemManager: () => ({
      writeFile: args => { calls.writes.push(args); args.success({}) },
      unlink: args => { calls.unlink.push(args.filePath); if (args.success) args.success({}) }
    }),
    shareFileMessage: args => { calls.share.push(args); args.success({}) },
    setClipboardData: args => { calls.clipboard.push(args.data); args.success({}) },
    getRecorderManager: () => recorder, getSetting: async () => ({ authSetting: { 'scope.record': true } }),
    createInnerAudioContext: () => {
      const audio = { src: '', stopped: false, destroyed: false, play() {}, stop() { this.stopped = true }, destroy() { this.destroyed = true }, onEnded(fn) { this.ended = fn }, onError(fn) { this.error = fn } }
      calls.audio.push(audio)
      return audio
    }
  }, options.wx)
  vm.runInNewContext(readPage(name, 'js'), {
    Page: value => { definition = value }, require: id => /legal\.js$/.test(String(id)) ? legalDoc : store, wx, console, Date,
    setTimeout: (callback, delay) => { const timer = { id: calls.timers.length + 1, callback, delay }; calls.timers.push(timer); return timer.id },
    clearTimeout: id => calls.clearedTimers.push(id)
  }, { filename: name + '.js' })
  const page = Object.assign({}, definition, {
    data: structuredClone(definition.data),
    setData(values, callback) { calls.updates.push(values); Object.assign(this.data, values); if (callback) callback() },
    selectComponent: () => ({ pop: (...args) => calls.pop.push(args) })
  })
  return { page, calls, wx, recorder, handlers, setSession: value => { session = value } }
}

async function loadUpload(options = {}) {
  const context = loadPage('checkin-upload', options)
  await context.page.onLoad({ taskId: 'task-1' })
  return context
}

async function recordVoice(page, filePath = '/voice.mp3') {
  await page.startRecord()
  page.onRecordStop({ duration: 5000, tempFilePath: filePath })
}

function uiCounts(calls) {
  return [calls.updates.length, calls.toast.length, calls.pop.length, calls.back, calls.hideLoading]
}

for (const phase of ['上传', '提交']) {
  test('打卡' + phase + '等待时卸载，晚到结果不得提交或操作别页', async () => {
    const pending = deferred()
    let submitted = 0, progress
    const { page, calls } = await loadUpload({ store: {
      uploadFile: (file, prefix, callback) => { progress = callback; return phase === '上传' ? pending.promise : Promise.resolve('cloud://video') },
      addSubmission: () => { submitted++; return phase === '提交' ? pending.promise : Promise.resolve({ awardedPoints: 10 }) }
    } })
    page.setData({ tempFilePath: '/video.mp4', note: '保留' })
    const submitting = page.submit()
    await tick()
    assert.equal(typeof page.onUnload, 'function', '打卡上传必须有卸载保护')
    page.onUnload()
    const before = uiCounts(calls)
    progress(90)
    pending.resolve(phase === '上传' ? 'cloud://video' : { awardedPoints: 10 })
    await submitting
    assert.equal(submitted, phase === '上传' ? 0 : 1)
    assert.deepEqual(uiCounts(calls), before)
    assert.equal(calls.timers.length, 0)
  })
}

test('打卡上传后同会话复核，换账号不能自动提交且无旧页提示', async () => {
  const pending = deferred()
  let submitted = 0
  const { page, calls, setSession } = await loadUpload({ store: {
    uploadFile: () => pending.promise, addSubmission: async () => { submitted++; return { awardedPoints: 10 } }
  } })
  page.setData({ tempFilePath: '/video.mp4' })
  const submitting = page.submit()
  setSession({ userId: 'student-2', role: 'student' })
  const before = uiCounts(calls)
  pending.resolve('cloud://video')
  await submitting
  assert.equal(submitted, 0)
  assert.deepEqual(uiCounts(calls), before)
})

test('打卡准备视频等待时卸载，不启动上传', async () => {
  const pending = deferred()
  const { page, calls } = await loadUpload({ store: { prepareVideo: () => pending.promise } })
  page.rawVideo = { tempFilePath: '/video.mp4' }
  page.setData({ tempFilePath: '/video.mp4' })
  const submitting = page.submit()
  assert.equal(typeof page.onUnload, 'function')
  page.onUnload()
  const before = uiCounts(calls)
  pending.resolve({ path: '/prepared.mp4', durationSec: 20 })
  await submitting
  assert.equal(calls.upload.length, 0)
  assert.deepEqual(uiCounts(calls), before)
})

test('打卡上传只隐藏仍可完成业务，但隐藏页成功计时器不能退其他页面', async () => {
  const pending = deferred()
  let submitted = 0
  const { page, calls } = await loadUpload({ store: {
    uploadFile: () => pending.promise, addSubmission: async () => { submitted++; return { awardedPoints: 0 } }
  } })
  page.setData({ tempFilePath: '/video.mp4' })
  const submitting = page.submit()
  assert.equal(typeof page.onHide, 'function')
  page.onHide()
  pending.resolve('cloud://video')
  await submitting
  assert.equal(submitted, 1)
  for (const timer of calls.timers) timer.callback()
  assert.equal(calls.back, 0)
})

for (const name of ['checkin-upload', 'review']) {
  test(name + ' 成功返回 timer 必须保存，卸载清理且旧 callback 不全局退页', async () => {
    const { page, calls } = name === 'checkin-upload' ? await loadUpload() : loadPage('review', { session: { userId: 't1', role: 'teacher' } })
    if (name === 'review') await page.onLoad({ id: 's' })
    else page.setData({ tempFilePath: '/video.mp4' })
    await page.submit()
    assert.equal(calls.timers.length, 1)
    assert.equal(page.backTimer, calls.timers[0].id)
    page.onUnload()
    assert.ok(calls.clearedTimers.includes(calls.timers[0].id))
    const before = uiCounts(calls)
    calls.timers[0].callback()
    assert.deepEqual(uiCounts(calls), before)
  })

  test(name + ' 成功返回 timer 执行前换会话不退页', async () => {
    const context = name === 'checkin-upload' ? await loadUpload() : loadPage('review', { session: { userId: 't1', role: 'teacher' } })
    const { page, calls, setSession } = context
    if (name === 'review') await page.onLoad({ id: 's' })
    else page.setData({ tempFilePath: '/video.mp4' })
    await page.submit()
    setSession({ userId: 'other', role: name === 'review' ? 'teacher' : 'student' })
    calls.timers[0].callback()
    assert.equal(calls.back, 0)
  })
}

test('打卡业务上传第四参数复用 requestId，新选择同路径视频使用新 ID', async () => {
  let uploads = [], requests = [], attempts = 0
  const { page } = await loadUpload({ store: {
    uploadFile: async (...args) => { uploads.push(args); if (++attempts === 1) throw new Error('上传结果未知'); return 'cloud://video-' + args[3] },
    addSubmission: async args => { requests.push(args); throw new Error('绑定结果未知') }
  } })
  await page.chooseVideo()
  await page.submit()
  await page.submit()
  assert.ok(uploads[0][3])
  assert.equal(uploads[0][3], uploads[1][3])
  assert.equal(uploads[1][3], requests[0].requestId)
  await page.submit()
  assert.equal(uploads.length, 2)
  await page.chooseVideo()
  await page.submit()
  assert.equal(uploads[2][0], uploads[1][0])
  assert.notEqual(uploads[2][3], uploads[1][3])
})

test('录 stop 创建语音稳定请求 ID，同录音重试复用，不同录音同路径不得复用', async () => {
  let uploads = [], attempts = 0, bound = []
  const { page } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, store: {
    uploadFile: async (...args) => { uploads.push(args); if (++attempts === 1) throw new Error('上传结果未知'); return 'cloud://voice-' + args[3] },
    saveReview: async (id, args) => { bound.push(args.voiceFileID); throw new Error('绑定失败') }
  } })
  await page.onLoad({ id: 's' })
  await recordVoice(page)
  const first = page.voiceRequestId
  assert.ok(first, '录音停止即创建请求 ID')
  await page.submit()
  await page.submit()
  assert.equal(uploads[0][3], first)
  assert.equal(uploads[1][3], first)
  await page.submit()
  assert.equal(uploads.length, 2)
  await recordVoice(page)
  assert.notEqual(page.voiceRequestId, first)
  await page.submit()
  assert.equal(uploads[2][0], uploads[1][0])
  assert.notEqual(uploads[2][3], first)
  assert.notEqual(bound.at(-1), bound[0])
})

for (const outcome of ['resolve', 'reject']) {
  test('点评语音上传' + outcome + '晚到卸载后不保存、不提示、不影响别页 loading', async () => {
    const pending = deferred()
    let saved = 0
    const { page, calls } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, store: {
      uploadFile: () => pending.promise, saveReview: async () => { saved++; return {} }
    } })
    await page.onLoad({ id: 's' })
    await recordVoice(page)
    const submitting = page.submit()
    page.onUnload()
    const before = uiCounts(calls)
    if (outcome === 'resolve') pending.resolve('cloud://voice')
    else pending.reject(new Error('旧页上传失败'))
    await submitting
    assert.equal(saved, 0)
    assert.deepEqual(uiCounts(calls), before)
  })
}

test('点评点赞失败晚到卸载后不回滚或提示', async () => {
  const pending = deferred()
  const { page, calls } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, store: { toggleSubmissionLike: () => pending.promise } })
  await page.onLoad({ id: 's' })
  const liking = page.toggleLike()
  page.onUnload()
  const before = uiCounts(calls)
  pending.reject(new Error('点赞失败'))
  await liking
  assert.deepEqual(uiCounts(calls), before)
})

test('点评旧音频 error/ended 不提示别页，也不停止本页新音频', async () => {
  const { page, calls } = loadPage('review', { session: { userId: 't1', role: 'teacher' } })
  await page.onLoad({ id: 's' })
  page.voiceFilePath = '/voice.mp3'
  page.playVoice()
  const old = calls.audio[0]
  page.stopVoice()
  page.playVoice()
  const current = calls.audio[1]
  old.ended()
  old.error({ errMsg: '旧音频失败' })
  assert.equal(current.destroyed, false)
  assert.equal(page.data.playing, true)
  page.onUnload()
  const before = uiCounts(calls)
  current.error({ errMsg: '卸载后音频失败' })
  assert.deepEqual(uiCounts(calls), before)
})

test('录音授权等待时换账号，失败回调不提示新会话', async () => {
  const pending = deferred()
  const { page, calls, setSession } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, wx: { getSetting: () => pending.promise } })
  await page.onLoad({ id: 's' })
  const starting = page.startRecord()
  setSession({ userId: 't2', role: 'teacher' })
  const before = uiCounts(calls)
  pending.reject(new Error('旧会话录音失败'))
  await starting
  assert.deepEqual(uiCounts(calls), before)
})

test('打卡 task 加载后已卸载，不渲染或创建全局返回 timer', async () => {
  const pending = deferred()
  const { page, calls } = loadPage('checkin-upload', { store: { getTask: () => pending.promise } })
  const loading = page.onLoad({ taskId: 't' })
  assert.equal(typeof page.onUnload, 'function')
  page.onUnload()
  const before = uiCounts(calls)
  pending.resolve(null)
  await loading
  assert.deepEqual(uiCounts(calls), before)
  assert.equal(calls.timers.length, 0)
})

test('首页先同步渲染缓存，再 force 静默刷新并分开任务条数和周天数', async () => {
  const fresh = deferred()
  let args
  const { page } = loadPage('home', { store: {
    getCached: key => { assert.equal(key, 'home'); return { myWeekCount: 2, taskCount: 6, task: { id: 'server-id' } } },
    homeSummary: options => { args = options; return fresh.promise }
  } })
  const showing = page.onShow()
  assert.equal(page.data.myWeekCount, 2)
  assert.equal(page.data.taskCount, 6)
  assert.equal(page.data.task.id, 'server-id')
  assert.equal(args.force, true)
  fresh.resolve({ myWeekCount: 3, taskCount: 7 })
  await showing
  assert.equal(page.data.myWeekCount, 3)
  assert.equal(page.data.taskCount, 7)
})

test('首页老师自然周迟交人数使用服务端去重字段，不使用任务迟交口径', async () => {
  const { page } = loadPage('home', { session: { userId: 'teacher-1', role: 'teacher' }, store: { homeSummary: async () => ({ lateCount: 2, submittedIds: ['a', 'b'], recent: [{ id: 'server-sub' }] }) } })
  await page.onShow()
  assert.equal(page.data.lateCount, 2)
  assert.equal(page.data.recent[0].id, 'server-sub')
})

test('首页老师本周已交/未交/迟交同口径，提交多于学生总数时未交不为负', async () => {
  const { page } = loadPage('home', { session: { userId: 't1', role: 'teacher' }, store: {
    homeSummary: async () => ({ totalStudents: 3, submittedIds: ['a', 'b'], lateCount: 1 })
  } })
  await page.onShow()
  assert.equal(page.data.weekSubmitted, 2)
  assert.equal(page.data.totalStudents, 3)
  assert.equal(page.data.missingCount, 1)
  assert.equal(page.data.lateCount, 1)
  // 名单为空但仍有历史提交（如名单被删）时，未交不为负
  const orphan = loadPage('home', { session: { userId: 't1', role: 'teacher' }, store: {
    homeSummary: async () => ({ totalStudents: 0, submittedIds: ['orphan'], lateCount: 0 })
  } })
  await orphan.page.onShow()
  assert.equal(orphan.page.data.weekSubmitted, 1)
  assert.equal(orphan.page.data.missingCount, 0)
})

test('首页跨账号旧 Promise 不写入，重复 onShow 只接受最后请求', async () => {
  const old = deferred(), fresh = deferred()
  let request = 0
  const { page, setSession } = loadPage('home', { store: { homeSummary: () => ++request === 1 ? old.promise : fresh.promise } })
  const first = page.onShow()
  setSession({ userId: 'student-2', role: 'student', name: '新账号' })
  const second = page.onShow()
  fresh.resolve({ score: 20 })
  await second
  old.resolve({ score: 999 })
  await first
  assert.equal(page.data.score, 20)
  assert.equal(page.data.name, '新账号')
})

test('首页会话已变化且未再次 onShow 时也拒绝旧结果和旧错误', async () => {
  const pending = deferred()
  const { page, calls, setSession } = loadPage('home', { store: { homeSummary: () => pending.promise } })
  const showing = page.onShow()
  setSession(null)
  pending.reject(new Error('旧账号错误'))
  await showing
  assert.equal(calls.toast.length, 0)
  assert.notEqual(page.data.score, 999)
})

test('首页加载失败保留缓存，显示具体信息而非硬编码网络', async () => {
  const { page, calls } = loadPage('home', { store: { getCached: () => ({ score: 8 }), homeSummary: async () => { throw { errMsg: '权限已变更' } } } })
  await page.onShow()
  assert.equal(page.data.score, 8)
  assert.match(page.data.error, /权限已变更/)
  assert.match(calls.toast[0].title, /权限已变更/)
  assert.doesNotMatch(calls.toast[0].title, /检查网络/)
})

test('打卡当前任务按条数，自然周天数由 studentStats.myWeekCount 提供，切任务保留日历', async () => {
  const rows = [
    { id: 'a', taskId: 'task-1', date: '2026-10-13' },
    { id: 'b', taskId: 'task-1', date: '2026-10-13' },
    { id: 'c', taskId: 'task-2', date: '2026-10-12' }
  ]
  const { page } = loadPage('checkin', { store: { listTasks: async () => [{ id: 'task-1' }, { id: 'task-2' }], listSubmissions: async () => rows, studentStats: async () => ({ myWeekCount: 2 }) } })
  await page.onShow()
  assert.equal(page.data.taskCount, 2)
  assert.equal(page.data.myWeekCount, 2)
  assert.equal(page.data.dayDetail.length, 2)
  await page.onTaskChange({ detail: { current: 1 } })
  assert.equal(page.data.taskCount, 1)
  assert.equal(page.data.myWeekCount, 2)
  assert.equal(page.data.myRecords.length, 3)
})

test('老师当前任务迟交按 studentId 去重，迟交 filter 按记录展示，共享学生池', async () => {
  const rows = [{ id: 'a', studentId: 's1', late: true }, { id: 'b', studentId: 's1', late: true }, { id: 'c', studentId: 's2', late: false }]
  const { page } = loadPage('checkin', { session: { userId: 't1', role: 'teacher' }, store: { taskSubmissions: async () => rows, getStudents: async () => [{ id: 's1' }, { id: 's2' }, { id: 's3', name: '未交' }] } })
  await page.onShow()
  assert.equal(page.data.lateCount, 1)
  assert.equal(page.data.submittedCount, 2)
  assert.equal(page.data.totalStudents, 3)
  assert.equal(page.data.missingNames[0], '未交')
  page.setFilter({ currentTarget: { dataset: { f: 'late' } } })
  assert.equal(page.data.viewSubs.length, 2)
})

test('切任务并发返回不污染当前任务数据', async () => {
  const old = deferred()
  const { page } = loadPage('checkin', { session: { userId: 't1', role: 'teacher' }, store: {
    listTasks: async () => [{ id: 'task-1' }, { id: 'task-2' }],
    taskSubmissions: id => id === 'task-1' ? old.promise : Promise.resolve([{ id: 'new', studentId: 's2' }])
  } })
  const showing = page.onShow()
  await tick()
  await page.onTaskChange({ detail: { current: 1 } })
  old.resolve([{ id: 'old', studentId: 's1' }])
  await showing
  assert.equal(page.data.task.id, 'task-2')
  assert.equal(page.data.viewSubs[0].id, 'new')
})

test('语音只播放解析 URL，隐藏页面销毁音频', () => {
  const { page, calls } = loadPage('checkin')
  page.playVoice({ currentTarget: { dataset: { id: 'review-1', url: 'https://example.test/voice.mp3' } } })
  assert.equal(calls.audio[0].src, 'https://example.test/voice.mp3')
  page.onHide()
  assert.equal(calls.audio[0].destroyed, true)
})

function csvPage(options = {}) {
  const context = loadPage('checkin', Object.assign({ session: { userId: 't1', role: 'teacher' }, store: { exportTaskCsv: async () => ({ title: '当前任务', csv: '姓名,日期\n学生,2026-10-13', count: 1 }) } }, options))
  context.page.session = { userId: 't1', role: 'teacher' }
  context.page.setData({ role: 'teacher', task: { id: '../../task:?一', title: '当前任务' } })
  return context
}

test('CSV 导出两步走：确认隐私、UTF8 沙盒文件就绪后由点击同步保存，延迟清理不损坏发送', async () => {
  let id
  const { page, calls } = csvPage({ store: { exportTaskCsv: async taskId => { id = taskId; return { title: '当前任务', csv: '姓名,日期', count: 1 } } } })
  await page.exportCsv()
  assert.equal(id, '../../task:?一')
  assert.match(calls.modal[0].content, /学生个人信息/)
  assert.equal(calls.writes[0].encoding.toLowerCase(), 'utf8')
  assert.match(calls.writes[0].filePath, /^\/sandbox\/[^/]+\.csv$/)
  // 导出阶段不得直接分享（会丢手势），文件先就绪
  assert.equal(calls.share.length, 0)
  assert.equal(page.data.exportFile.path, calls.writes[0].filePath)
  assert.match(page.data.exportFile.name, /当前任务.*\.csv$/)
  page.shareExport()
  assert.equal(calls.share[0].filePath, calls.writes[0].filePath)
  assert.equal(page.data.exportFile, null)
  // 发送完成前不得立即删除源文件（微信异步读取，提前删除会发送失败）
  assert.equal(calls.unlink.length, 0)
  const cleanupTimer = calls.timers.filter(item => item.delay >= 60000).at(-1)
  assert.ok(cleanupTimer, '应有延迟清理定时器')
  cleanupTimer.callback()
  await tick()
  assert.ok(calls.unlink.includes(calls.writes[0].filePath))
})

test('保存/分享按钮保持手势同步：shareExport 在调用微信接口前不得出现 await', () => {
  const source = fs.readFileSync(path.join(root, 'miniprogram/pages/checkin/checkin.js'), 'utf8')
  const start = source.indexOf('shareExport()')
  const call = source.indexOf('wx.shareFileMessage', start)
  assert.ok(start > -1 && call > -1)
  assert.doesNotMatch(source.slice(start, call), /\bawait\b/)
})

test('CSV 连续多任务导出必须清理或覆盖前一次文件', async () => {
  const { page, calls } = csvPage()
  await page.exportCsv()
  page.setData({ task: { id: 'task-2' } })
  await page.exportCsv()
  assert.equal(calls.writes.length, 2)
  assert.ok(calls.writes[0].filePath === calls.writes[1].filePath || calls.unlink.includes(calls.writes[0].filePath))
})

test('无 CSV 分享能力明确复制供人工保存，不调用 openDocument 或伪称分享成功', async () => {
  const { page, calls } = csvPage({ wx: { shareFileMessage: undefined, openDocument: () => assert.fail('CSV 不支持 openDocument') } })
  await page.exportCsv()
  assert.equal(calls.clipboard.length, 1)
  assert.equal(calls.share.length, 0)
  assert.ok(calls.modal.some(item => /人工保存|手动保存/.test(item.content)))
  assert.ok(calls.toast.some(item => /复制/.test(item.title)))
  assert.ok(calls.toast.every(item => !/分享成功/.test(item.title)))
})

test('CSV 取消隐私确认、学生或无任务时都不请求导出', async () => {
  let requests = 0
  const { page, setSession } = csvPage({ confirm: false, store: { exportTaskCsv: async () => { requests++; return {} } } })
  await page.exportCsv()
  setSession({ userId: 'student-1', role: 'student' })
  await page.exportCsv()
  setSession({ userId: 't1', role: 'teacher' })
  page.setData({ task: null })
  await page.exportCsv()
  assert.equal(requests, 0)
})

test('CSV 分享失败保留已就绪文件与重试入口，成功后延迟清理', async () => {
  const { page, calls, wx } = csvPage({ wx: { shareFileMessage: args => args.fail({ errMsg: 'can only be invoked by user TAP gesture' }) } })
  await page.exportCsv()
  assert.equal(page.data.exporting, false)
  assert.ok(page.data.exportFile)
  page.shareExport()
  assert.match(page.data.exportError, /再次点击/)
  assert.ok(page.data.exportFile)
  assert.equal(calls.unlink.length, 0)
  wx.shareFileMessage = args => { calls.share.push(args); args.success({}) }
  page.shareExport()
  assert.equal(calls.share.length, 1)
  assert.equal(page.data.exportFile, null)
  // 成功后不立即删除，交给延迟清理定时器
  assert.equal(calls.unlink.length, 0)
  const cleanupTimer = calls.timers.filter(item => item.delay >= 60000).at(-1)
  assert.ok(cleanupTimer)
  cleanupTimer.callback()
  await tick()
  assert.ok(calls.unlink.includes(calls.writes[0].filePath))
})

test('切换任务清理已就绪的旧任务 CSV，避免误保存', async () => {
  const { page, calls } = csvPage()
  page.setData({ tasks: [{ id: 'task-1' }, { id: 'task-2' }], task: { id: 'task-1' } })
  await page.exportCsv()
  assert.ok(page.data.exportFile)
  await page.onTaskChange({ detail: { current: 1 } })
  assert.equal(page.data.exportFile, null)
  assert.ok(calls.unlink.includes(calls.writes[0].filePath))
})

test('打卡提交检测失败保留 fileID/requestId/输入，重试不重复上传且不删除文件', async () => {
  let requests = []
  const { page, calls } = await loadUpload({ store: { addSubmission: async args => { requests.push(args); if (requests.length === 1) throw new Error('检测暂时不可用'); return { awardedPoints: 0 } } } })
  page.setData({ task: { id: 'task-1' }, tempFilePath: '/video.mp4', seconds: 20, note: '练习备注' })
  await page.submit()
  assert.equal(page.uploadedFileID, 'cloud://uploaded')
  assert.equal(page.data.note, '练习备注')
  assert.equal(page.data.tempFilePath, '/video.mp4')
  assert.equal(page.data.submitting, false)
  await page.submit()
  assert.equal(calls.upload.length, 1)
  assert.equal(requests[0].requestId, requests[1].requestId)
  assert.equal(requests[0].fileID, requests[1].fileID)
  assert.equal(calls.deletion.length, 0)
  assert.equal(calls.pop.length, 0)
  assert.ok(calls.toast.some(item => /本日积分已计.*任务仍计/.test(item.title)))
})

for (const points of [0, 10, 3, undefined]) {
  test('积分动画严格由服务端 awardedPoints 决定：' + points, async () => {
    const { page, calls } = await loadUpload({ store: { addSubmission: async () => ({ awardedPoints: points }) } })
    page.setData({ task: { id: 't' }, tempFilePath: '/video.mp4' })
    await page.submit()
    assert.equal(calls.pop.length, points > 0 ? 1 : 0)
    if (points > 0) assert.equal(calls.pop[0][0], points)
  })
}

test('选择新练琴视频重置 fileID/requestId，选择失败不误用上一条视频', async () => {
  const { page } = await loadUpload({ store: { prepareVideo: async () => { throw new Error('检测异常') } } })
  page.uploadedFileID = 'cloud://old'
  page.requestId = 'old-request'
  page.video = { path: '/old.mp4' }
  page.setData({ note: '保留备注' })
  await page.chooseVideo()
  assert.equal(page.uploadedFileID, '')
  assert.equal(page.requestId, '')
  assert.equal(page.video, null)
  assert.equal(page.data.tempFilePath, '/new.mp4')
  assert.equal(page.data.note, '保留备注')
})

test('重新选择后准备失败的原文件，提交前重新 prepareVideo 而非跳过检测', async () => {
  let attempts = 0
  const { page, calls } = await loadUpload({ store: { prepareVideo: async file => { if (++attempts === 1) throw new Error('检测暂不可用'); return { path: file.tempFilePath, durationSec: 20 } } } })
  page.setData({ task: { id: 't' } })
  await page.chooseVideo()
  await page.submit()
  assert.equal(attempts, 2)
  assert.equal(calls.upload[0].file, '/new.mp4')
})

test('点评语音绑定失败保留已上传 ID 和文字，重试不重传、不删文件', async () => {
  let requests = []
  const { page, calls } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, store: { saveReview: async (id, args) => { requests.push(args); if (requests.length === 1) throw new Error('绑定结果未知'); return {} } } })
  await page.onLoad({ id: 'sub-1' })
  page.voiceAction = 'replace'
  page.voiceFilePath = '/voice.mp3'
  page.setData({ rating: 4, textComment: '保留文字', voiceDuration: 8 })
  await page.submit()
  assert.equal(page.uploadedVoiceFileID, 'cloud://uploaded')
  assert.equal(page.data.textComment, '保留文字')
  assert.equal(page.data.submitting, false)
  await page.submit()
  assert.equal(calls.upload.length, 1)
  assert.equal(requests[1].voiceFileID, requests[0].voiceFileID)
  assert.equal(calls.deletion.length, 0)
})

test('点评语音上传失败保留录音和文字，重试可重新上传', async () => {
  let attempts = 0
  const { page } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, store: { uploadFile: async () => { if (++attempts === 1) throw new Error('上传中断'); return 'cloud://voice' } } })
  await page.onLoad({ id: 'sub-1' })
  page.voiceAction = 'replace'
  page.voiceFilePath = '/voice.mp3'
  page.setData({ rating: 4, textComment: '保留', voiceDuration: 8 })
  await page.submit()
  assert.equal(page.voiceFilePath, '/voice.mp3')
  assert.equal(page.data.textComment, '保留')
  await page.submit()
  assert.equal(attempts, 2)
})

test('无录音时 replace 不上传空路径且不保存错误语音', async () => {
  let saved = 0
  const { page, calls } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, store: { saveReview: async () => { saved++ } } })
  await page.onLoad({ id: 's' })
  page.voiceAction = 'replace'
  page.voiceFilePath = ''
  page.setData({ rating: 4 })
  await page.submit()
  assert.equal(calls.upload.length, 0)
  assert.equal(saved, 0)
  assert.ok(calls.toast.some(item => /录音/.test(item.title)))
})

test('非老师不注册录音事件；仅当前录音拥有者接收回调，隐藏停止并卸载解绑', async () => {
  const unauthorized = loadPage('review')
  await unauthorized.page.onLoad({ id: 's' })
  assert.equal(unauthorized.handlers.stop.length, 0)
  const { page, calls, handlers } = loadPage('review', { session: { userId: 't1', role: 'teacher' } })
  await page.onLoad({ id: 's' })
  handlers.stop[0]({ duration: 5000, tempFilePath: '/other-page.mp3' })
  assert.notEqual(page.voiceFilePath, '/other-page.mp3')
  await page.startRecord()
  page.onHide()
  assert.equal(calls.recordStop, 1)
  handlers.stop[0]({ duration: 5000, tempFilePath: '/abandoned.mp3' })
  assert.notEqual(page.voiceFilePath, '/abandoned.mp3')
  page.onUnload()
  assert.equal(handlers.stop.length, 0)
  assert.equal(handlers.error.length, 0)
})

test('新录音停止后重置已上传语音 ID，删除只改变绑定动作', async () => {
  const { page, calls } = loadPage('review', { session: { userId: 't1', role: 'teacher' } })
  await page.onLoad({ id: 's' })
  page.uploadedVoiceFileID = 'cloud://previous'
  await page.startRecord()
  page.onRecordStop({ duration: 5000, tempFilePath: '/new.mp3' })
  assert.equal(page.uploadedVoiceFileID, '')
  assert.equal(page.voiceAction, 'replace')
  assert.equal(page.voiceFilePath, '/new.mp3')
  page.deleteVoice()
  assert.equal(page.voiceAction, 'delete')
  assert.equal(calls.deletion.length, 0)
})

test('点评清理视频后仍加载星级文字和可播放语音，播放隐藏时释放', async () => {
  const { page, calls } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, store: { getSubmission: async () => ({ id: 's', rating: 5, textComment: '继续加油', voiceDuration: 8, voiceFileIDUrl: 'https://example.test/voice.mp3' }) } })
  await page.onLoad({ id: 's' })
  assert.equal(page.data.rating, 5)
  assert.equal(page.data.textComment, '继续加油')
  page.playVoice()
  assert.equal(calls.audio[0].src, 'https://example.test/voice.mp3')
  page.onHide()
  assert.equal(calls.audio[0].destroyed, true)
})

test('排行每次 onShow 刷新，等待和失败时保留旧排行', async () => {
  const pending = deferred()
  let requests = 0
  const { page, calls } = loadPage('rank', { store: { rankList: () => ++requests === 1 ? Promise.resolve([{ id: 's1', score: 10, week: 1 }]) : pending.promise } })
  await page.onShow()
  assert.equal(page.data.podium[0].value, 10)
  const showing = page.onShow()
  assert.equal(requests, 2)
  assert.equal(page.data.podium[0].value, 10)
  pending.reject(new Error('统计暂时不可用'))
  await showing
  assert.equal(page.data.podium[0].value, 10)
  assert.ok(calls.toast.some(item => /统计暂时不可用/.test(item.title)))
})

test('排行刷新期间切 tab 按最终 tab 排序，周统计单位为天', async () => {
  const pending = deferred()
  const { page } = loadPage('rank', { store: { rankList: () => pending.promise } })
  const showing = page.onShow()
  page.pickTab({ currentTarget: { dataset: { key: 'week' } } })
  pending.resolve([{ id: 's1', score: 100, week: 1 }, { id: 's2', score: 20, week: 3 }])
  await showing
  assert.equal(page.data.unit, '天')
  assert.equal(page.data.podium.find(item => item.place === 1).id, 's2')
})

test('排行榜列出全部学生，前三名同时保留领奖台，并列名次同号', async () => {
  const { page } = loadPage('rank', { session: { userId: 'b', role: 'student' }, store: { rankList: async () => [
    { id: 'a', name: '甲', score: 30, week: 3 },
    { id: 'b', name: '乙', score: 20, week: 2 },
    { id: 'c', name: '丙', score: 20, week: 2 },
    { id: 'd', name: '丁', score: 5, week: 1 }
  ] } })
  await page.onShow()
  // 列表是全部学生，不是只列第四名以后
  assert.deepEqual(Array.from(page.data.list).map(row => [row.name, row.rank]), [['甲', 1], ['乙', 2], ['丙', 2], ['丁', 4]])
  assert.equal(page.data.unit, '分')
  // 领奖台仍只有前三名
  assert.equal(page.data.podium.length, 3)
  assert.equal(page.data.podium.find(item => item.place === 1).name, '甲')
  assert.equal(page.data.podium.some(item => item.name === '丁'), false)
  // 无人上榜时才显示空态
  const none = loadPage('rank', { store: { rankList: async () => [] } })
  await none.page.onShow()
  assert.equal(none.page.data.list.length, 0)
  assert.equal(none.page.data.podium.length, 0)
  const markup = readPage('rank', 'wxml')
  assert.match(markup, /wx:for="\{\{list\}\}"/)
  assert.doesNotMatch(markup, /wx:for="\{\{rest\}\}"/)
  assert.doesNotMatch(markup, /只有前三名/)
})

test('打卡日历标记任务截止日，点日期后与当天提交一起展示', async () => {
  const { page } = loadPage('checkin', {
    session: { userId: 's1', role: 'student', name: '同学' },
    store: {
      today: () => '2026-10-13',
      listTasks: async () => [
        { id: 't1', title: '截止今天的任务', requirement: 'a', deadline: '2026-10-13' },
        { id: 't2', title: '月底任务', requirement: 'b', deadline: '2026-10-31' }
      ],
      listSubmissions: async () => [{ id: 'sub-1', taskId: 't2', date: '2026-10-13', duration: "0'20\"", status: 'read', rating: 5 }],
      publicReviews: async () => [],
      studentStats: async () => ({ myWeekCount: 1 })
    }
  })
  await page.onShow()
  const cell = page.data.calendar.find(c => c.key === '2026-10-13')
  assert.equal(cell.done, true)
  assert.equal(cell.due, true)
  assert.equal(page.data.calendar.find(c => c.key === '2026-10-31').due, true)
  assert.equal(page.data.calendar.find(c => c.key === '2026-10-12').due, false)
  // 默认选中今天：截止任务与提交记录同时展示
  assert.equal(page.data.selectedDate, '2026-10-13')
  assert.deepEqual(Array.from(page.data.dayTasks).map(t => t.title), ['截止今天的任务'])
  assert.equal(page.data.dayDetail.length, 1)
  // 切换到没有提交也没有截止的日期
  page.selectDay({ currentTarget: { dataset: { key: '2026-10-12' } } })
  assert.equal(page.data.dayTasks.length, 0)
  assert.equal(page.data.dayDetail.length, 0)
})

test('打卡页提交记录为滑块并限制条数，「全部」进入提交记录页', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: 'sub-' + i, taskId: 't1', date: '2026-10-0' + (i % 9 + 1), duration: '1\'00"', status: 'unread' }))
  const { page, calls } = loadPage('checkin', {
    session: { userId: 's1', role: 'student', name: '同学' },
    store: { today: () => '2026-10-13', listSubmissions: async () => rows, publicReviews: async () => [], studentStats: async () => ({ myWeekCount: 3 }) }
  })
  await page.onShow()
  assert.equal(page.data.myRecords.length, 12)
  assert.equal(page.data.mineList.length, 10)
  page.onMineChange({ detail: { current: 3 } })
  assert.equal(page.data.mineIndex, 3)
  page.goSubmission({ currentTarget: { dataset: { id: 'sub-3' } } })
  assert.equal(calls.navigate.at(-1).url, '/pages/submission-detail/submission-detail?id=sub-3')
  page.go({ currentTarget: { dataset: { url: '/pages/my-submissions/my-submissions' } } })
  assert.equal(calls.navigate.at(-1).url, '/pages/my-submissions/my-submissions')
})

test('提交记录页列出全部提交并带上任务名称，点进详情', async () => {
  const { page, calls } = loadPage('my-submissions', {
    session: { userId: 's1', role: 'student', name: '同学' },
    store: {
      listTasks: async () => [{ id: 't1', title: '轮指练习' }],
      listSubmissions: async () => [
        { id: 'sub-1', taskId: 't1', date: '2026-10-13', duration: "0'20\"", status: 'read', rating: 4 },
        { id: 'sub-2', taskId: 'gone', date: '2026-10-12', duration: "0'30\"", status: 'unread' }
      ]
    }
  })
  await page.onShow()
  assert.equal(page.data.records.length, 2)
  assert.equal(page.data.records[0].taskTitle, '轮指练习')
  assert.equal(page.data.records[1].taskTitle, '')
  page.goDetail({ currentTarget: { dataset: { id: 'sub-2' } } })
  assert.equal(calls.navigate.at(-1).url, '/pages/submission-detail/submission-detail?id=sub-2')
  const teacher = loadPage('my-submissions', { session: { userId: 't1', role: 'teacher' } })
  await teacher.page.onShow()
  assert.equal(teacher.calls.back, 1)
})

test('提交详情页展示本次作业与老师点评，未点评时明确提示', async () => {
  const read = loadPage('submission-detail', {
    session: { userId: 's1', role: 'student', name: '同学' },
    store: {
      getSubmission: async () => ({ id: 'sub-1', taskId: 't1', date: '2026-10-13', duration: "0'20\"", note: '轮指第一段', status: 'read', rating: 5, textComment: '节奏稳', voiceDuration: 8, voiceFileIDUrl: 'https://voice', visibility: 'public', likedByTeacher: true, fileIDUrl: 'https://video' }),
      getTask: async () => ({ id: 't1', title: '轮指练习', requirement: '每天十分钟', deadline: '2026-10-20', imageUrls: [] })
    }
  })
  await read.page.onLoad({ id: 'sub-1' })
  assert.equal(read.page.data.sub.rating, 5)
  assert.equal(read.page.data.task.title, '轮指练习')
  read.page.openTaskDetail()
  assert.equal(read.page.data.detailTask.id, 't1')
  read.page.closeTaskDetail()
  assert.equal(read.page.data.detailTask, null)
  await read.page.playVoice()
  assert.equal(read.calls.audio.length, 1)
  assert.equal(read.calls.audio[0].src, 'https://voice')
  assert.equal(read.page.data.playing, true)

  const pending = loadPage('submission-detail', {
    session: { userId: 's1', role: 'student', name: '同学' },
    store: {
      getSubmission: async () => ({ id: 'sub-2', taskId: 't1', date: '2026-10-14', duration: "0'20\"", status: 'unread', rating: 0 }),
      getTask: async () => { throw new Error('任务读取失败') }
    }
  })
  await pending.page.onLoad({ id: 'sub-2' })
  // 任务读取失败不影响提交内容与点评区展示
  assert.equal(pending.page.data.sub.status, 'unread')
  assert.equal(pending.page.data.task, null)
  assert.equal(pending.page.data.error, '')
  const missing = loadPage('submission-detail', { session: { userId: 's1', role: 'student' }, store: { getSubmission: async () => null } })
  await missing.page.onLoad({ id: 'nope' })
  assert.match(missing.page.data.error, /不存在|无权查看/)
})

test('首页提交记录与最新点评均为滑块，点击进入提交详情', async () => {
  const { page, calls } = loadPage('home', {
    session: { userId: 's1', role: 'student', name: '同学' },
    store: { homeSummary: async () => ({
      myRecords: [{ id: 'sub-1', date: '2026-10-13', status: 'read', rating: 5 }, { id: 'sub-2', date: '2026-10-12', status: 'unread' }],
      reviews: [{ id: 'sub-1', date: '2026-10-13', rating: 5, textComment: '很好', voiceDuration: 0 }],
      score: 10
    }) }
  })
  await page.onShow()
  assert.equal(page.data.myRecords.length, 2)
  assert.equal(page.data.reviews.length, 1)
  assert.equal(page.data.reviews[0].textComment, '很好')
  page.goSubmission({ currentTarget: { dataset: { id: 'sub-1' } } })
  assert.equal(calls.navigate.at(-1).url, '/pages/submission-detail/submission-detail?id=sub-1')
  const markup = readPage('home', 'wxml')
  assert.match(markup, /<swiper class="home-mine-swiper"/)
  assert.match(markup, /<swiper class="home-review-swiper"/)
  assert.match(markup, /data-url="\/pages\/my-submissions\/my-submissions"/)
  assert.doesNotMatch(markup, /myLatestReview/)
})

test('协议页按类型渲染用户协议与隐私政策，登记页未勾选同意不能提交', async () => {
  const { page, calls: docCalls } = loadPage('agreement')
  page.onLoad({ type: 'privacy' })
  assert.equal(page.data.title, '隐私政策')
  assert.equal(docCalls.titles.at(-1), '隐私政策')
  assert.ok(page.data.sections.length >= 8)
  assert.ok(page.data.sections.some(section => section.heading.includes('未成年人')))
  assert.match(page.data.intro, /隐私/)
  page.onLoad({})
  assert.equal(page.data.title, '用户协议')
  assert.ok(page.data.sections.some(section => /投诉|内容安全/.test(section.heading)))

  const login = loadPage('login', { session: null, store: { setRole: async () => { throw new Error('不应调用') } } })
  login.page.setData({ needProfile: true, role: 'student', name: '小明', code: 'CLASS' })
  await login.page.finish()
  assert.match(login.calls.toast.at(-1).title, /监护人同意/)
  assert.equal(login.page.data.loading, false)
  login.page.toggleAgree()
  assert.equal(login.page.data.agreed, true)
  const calls = { roles: 0 }
  const login2 = loadPage('login', { session: null, store: { setRole: async () => { calls.roles++; return {} } } })
  login2.page.setData({ needProfile: true, role: 'teacher', name: '老师', code: 'TEACH', agreed: true })
  await login2.page.finish()
  assert.equal(calls.roles, 1)
  login2.page.openDoc({ currentTarget: { dataset: { type: 'privacy' } } })
  assert.match(login2.calls.navigate.at(-1).url, /agreement\?type=privacy/)
  const settings = loadPage('settings', { session: { userId: 's1', role: 'student' } })
  settings.page.openDoc({ currentTarget: { dataset: { type: 'user' } } })
  assert.match(settings.calls.navigate.at(-1).url, /agreement\?type=user/)
  const markup = readPage('login', 'wxml')
  assert.match(markup, /bindtap="toggleAgree"/)
  assert.match(markup, /catchtap="openDoc"/)
  assert.doesNotMatch(markup, /同意《用户协议》与《隐私政策》<\/view>/)
})

test('首页隐藏后晚到响应不覆盖旧结果', async () => {
  const pending = deferred()
  const { page } = loadPage('home', { store: { getCached: () => ({ score: 5 }), homeSummary: () => pending.promise } })
  const showing = page.onShow()
  page.onHide()
  pending.resolve({ score: 999 })
  await showing
  assert.equal(page.data.score, 5)
})

test('老师切任务后立即更新当前任务，加载中不可导出上一任务', async () => {
  const pending = deferred()
  let exported = []
  const { page } = loadPage('checkin', { session: { userId: 't1', role: 'teacher' }, store: {
    listTasks: async () => [{ id: 'task-1' }, { id: 'task-2' }],
    taskSubmissions: id => id === 'task-2' ? pending.promise : Promise.resolve([]),
    exportTaskCsv: async id => { exported.push(id); return { csv: '姓名', count: 0 } }
  } })
  await page.onShow()
  const changing = page.onTaskChange({ detail: { current: 1 } })
  assert.equal(page.data.task.id, 'task-2')
  await page.exportCsv()
  assert.ok(!exported.includes('task-1'))
  pending.resolve([])
  await changing
})

test('学生首屏拉取过程中切任务，最终仍保留全量日历记录和自然周统计', async () => {
  const pending = deferred()
  const { page } = loadPage('checkin', { store: {
    listTasks: async () => [{ id: 'task-1' }, { id: 'task-2' }],
    listSubmissions: () => pending.promise,
    studentStats: async () => ({ myWeekCount: 3 })
  } })
  const showing = page.onShow()
  await tick()
  const changing = page.onTaskChange({ detail: { current: 1 } })
  pending.resolve([{ id: 'new', taskId: 'task-2', date: '2026-10-13' }])
  await Promise.all([showing, changing])
  assert.equal(page.data.task.id, 'task-2')
  assert.equal(page.data.myRecords.length, 1)
  assert.equal(page.data.taskCount, 1)
  assert.equal(page.data.myWeekCount, 3)
})

test('老师旧任务加载失败不能提示当前任务失败', async () => {
  const old = deferred()
  const { page, calls } = loadPage('checkin', { session: { userId: 't1', role: 'teacher' }, store: {
    listTasks: async () => [{ id: 'task-1' }, { id: 'task-2' }, { id: 'task-3' }],
    taskSubmissions: id => id === 'task-2' ? old.promise : Promise.resolve([])
  } })
  await page.onShow()
  const changing = page.onTaskChange({ detail: { current: 1 } })
  await page.onTaskChange({ detail: { current: 2 } })
  old.reject(new Error('旧任务失败'))
  await changing
  assert.equal(page.data.error, '')
  assert.equal(calls.toast.length, 0)
})

test('首屏老师旧任务失败不能覆盖切换成功后的页面', async () => {
  const pending = deferred()
  const { page, calls } = loadPage('checkin', { session: { userId: 't1', role: 'teacher' }, store: {
    listTasks: async () => [{ id: 'task-1' }, { id: 'task-2' }],
    taskSubmissions: id => id === 'task-1' ? pending.promise : Promise.resolve([])
  } })
  const showing = page.onShow()
  await tick()
  await page.onTaskChange({ detail: { current: 1 } })
  pending.reject(new Error('首屏旧任务失败'))
  await showing
  assert.equal(page.data.error, '')
  assert.equal(calls.toast.length, 0)
})

test('CSV 写入失败不分享，错误可重试并清理可能创建的文件', async () => {
  const { page, calls } = csvPage({ wx: { getFileSystemManager: () => ({
    writeFile: args => args.fail({ errMsg: '沙盒空间不足' }),
    unlink: args => { calls.unlink.push(args.filePath); args.success({}) }
  }) } })
  await page.exportCsv()
  assert.equal(calls.share.length, 0)
  assert.match(page.data.exportError, /沙盒空间不足/)
  assert.equal(page.data.exporting, false)
  assert.equal(calls.unlink.length, 1)
})

test('CSV 清理失败时下次导出先清上次，不继续积累多任务文件', async () => {
  let unlinkAttempts = 0
  const { page, calls } = csvPage({ wx: { getFileSystemManager: () => ({
    writeFile: args => { calls.writes.push(args); args.success({}) },
    unlink: args => { unlinkAttempts++; args.fail({ errMsg: '文件占用' }) }
  }) } })
  await page.exportCsv()
  assert.ok(page.data.exportFile)
  page.setData({ task: { id: 'next' } })
  await page.exportCsv()
  // 清理上次未成功前不得继续写新文件
  assert.equal(calls.writes.length, 1)
  assert.equal(unlinkAttempts, 1)
  assert.match(page.data.exportError, /文件占用|清理/)
})

test('CSV 导出期间页面卸载不分享，也不在卸载后误写入页面', async () => {
  const pending = deferred()
  const { page, calls } = csvPage({ store: { exportTaskCsv: () => pending.promise } })
  const exporting = page.exportCsv()
  await tick()
  page.onUnload()
  pending.resolve({ csv: '姓名', count: 0 })
  await exporting
  assert.equal(calls.writes.length, 0)
  assert.equal(calls.share.length, 0)
})

test('打卡接口上传失败不清备注，requestId 保留供重试', async () => {
  let attempts = 0, id
  const { page } = await loadUpload({ store: {
    uploadFile: async () => { if (++attempts === 1) throw { errMsg: '上传中断' }; return 'cloud://video' },
    addSubmission: async args => { id = args.requestId; return { awardedPoints: 0 } }
  } })
  page.setData({ task: { id: 't' }, tempFilePath: '/video.mp4', note: '备注' })
  await page.submit()
  const request = page.requestId
  assert.ok(request)
  assert.equal(page.data.note, '备注')
  assert.match(page.data.error, /上传中断/)
  await page.submit()
  assert.equal(id, request)
})

test('取消重新选择视频保留原文件和请求 ID', async () => {
  const { page } = await loadUpload({ store: { chooseVideo: async () => { throw { errMsg: 'chooseMedia:fail cancel' } } } })
  page.requestId = 'request-old'
  page.uploadedFileID = 'cloud://old'
  page.setData({ tempFilePath: '/old.mp4' })
  await page.chooseVideo()
  assert.equal(page.requestId, 'request-old')
  assert.equal(page.uploadedFileID, 'cloud://old')
  assert.equal(page.data.tempFilePath, '/old.mp4')
})

test('录音授权等待期间已松手或隐藏，不能异步启动录音', async () => {
  for (const event of ['stopRecord', 'onHide']) {
    const pending = deferred()
    let started = 0
    const { page, recorder } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, wx: { getSetting: () => pending.promise } })
    recorder.start = () => { started++ }
    await page.onLoad({ id: 's' })
    const starting = page.startRecord()
    page[event]()
    pending.resolve({ authSetting: { 'scope.record': true } })
    await starting
    assert.equal(started, 0)
    assert.equal(page.data.recording, false)
  }
})

test('录音权限请求失败必须结束 Promise 并显示可重试错误', async () => {
  const { page } = loadPage('review', { session: { userId: 't1', role: 'teacher' }, wx: {
    getSetting: async () => ({ authSetting: {} }), authorize: args => args.fail({ errMsg: '麦克风授权拒绝' })
  } })
  await page.onLoad({ id: 's' })
  await page.startRecord()
  assert.equal(page.data.recording, false)
  assert.equal(page.recordStarting, false)
})

test('重复松手与隐藏只停止一次仍待回调的录音', async () => {
  const { page, calls } = loadPage('review', { session: { userId: 't1', role: 'teacher' } })
  await page.onLoad({ id: 's' })
  await page.startRecord()
  page.stopRecord()
  page.stopRecord()
  page.onHide()
  assert.equal(calls.recordStop, 1)
})

test('排行晚到跨账号响应不得覆盖新账号，刷新失败后切 tab 不吞掉错误', async () => {
  const old = deferred()
  let requests = 0
  const { page, setSession } = loadPage('rank', { store: {
    rankList: () => ++requests === 1 ? old.promise : Promise.reject(new Error('排行暂不可用'))
  } })
  const showing = page.onShow()
  setSession({ userId: 's2', role: 'student' })
  await page.onShow()
  page.pickTab({ currentTarget: { dataset: { key: 'week' } } })
  assert.match(page.data.error, /排行暂不可用/)
  old.resolve([{ id: 'old', score: 999 }])
  await showing
  assert.equal(page.data.podium.length, 0)
})

test('WXML 分开自然周和任务统计、迟交口径，语音使用临时 URL，清理视频不渲染播放器', () => {
  const home = readPage('home', 'wxml'), checkin = readPage('checkin', 'wxml'), review = readPage('review', 'wxml'), rank = readPage('rank', 'wxml')
  assert.match(home, /本周打卡.*myWeekCount/)
  assert.match(home, /myCount/)
  assert.match(home, /本周已交.*\{\{weekSubmitted\}\}.*未交.*\{\{missingCount\}\}.*迟交.*\{\{lateCount\}\}/)
  assert.match(checkin, /当前任务迟交.*lateCount/)
  assert.match(checkin, /data-f="late"/)
  assert.match(checkin, /本周打卡.*myWeekCount/)
  assert.doesNotMatch(checkin, /本周未交|data-url="\{\{item.voiceFileID\}\}"/)
  assert.match(checkin, /data-url="\{\{item.voiceFileIDUrl\}\}"/)
  assert.match(checkin, /视频已按保留规则清理，点评仍可查看/)
  // 学生「我的完成进度」直接显示任务名称，便于识别是哪个作业
  assert.match(checkin, /我的完成进度<\/view>\s*<view class="muted prog-task">\{\{task\.title\}\}/)
  assert.doesNotMatch(checkin, /class="muted">当前任务</)
  assert.match(review, /<video[^>]*wx:if="\{\{sub.fileID && sub.fileIDUrl\}\}"/)
  assert.match(review, /视频已按保留规则清理，点评仍可查看/)
  // 排行榜计分口径文案（文案随 UI 调整时同步更新断言）
  assert.match(rank, /每日首次打卡\+10 ?分/)
  assert.match(rank, /完整观看1个视频\+2 ?分/)
  // 打卡日历：绿底=有提交、蓝底=有任务截止
  assert.match(checkin, /绿底 = 当天有提交 · 蓝底 = 当天有任务截止/)
  assert.match(checkin, /item\.done \? 'cal-done' : ''/)
  assert.match(checkin, /'cal-both' : 'cal-due'/)
})

test('打卡页点击任务卡片打开详情，可从详情进入提交页', async () => {
  const { page, calls } = loadPage('checkin', { session: { userId: 's1', role: 'student', name: '同学' } })
  const tasks = [{
    id: 'task-1', title: '练习曲', requirement: '完整要求：每天练习轮指与扫弦各十分钟，注意节奏稳定。', deadline: '2026-10-20',
    images: ['img1'], imageUrls: ['https://img1'], videoFileIDUrl: 'https://vid', linkedVideos: [{ id: 'v2', title: '示范', technique: '轮指' }]
  }]
  page.setData({ tasks })
  page.openTaskDetail({ currentTarget: { dataset: { id: 'task-1' } } })
  assert.equal(page.data.detailTask.id, 'task-1')
  assert.equal(page.data.detailTask.requirement, tasks[0].requirement)
  assert.ok(Array.isArray(page.data.detailTask.imageUrls) && page.data.detailTask.imageUrls.length)
  assert.equal(page.data.detailTask.videoFileIDUrl, 'https://vid')
  assert.equal(page.data.detailTask.linkedVideos[0].id, 'v2')
  page.closeTaskDetail()
  assert.equal(page.data.detailTask, null)
  // 详情里的「提交作业」：关弹窗并带 taskId 进入提交页
  page.openTaskDetail({ currentTarget: { dataset: { id: 'task-1' } } })
  page.submitFromDetail()
  assert.equal(page.data.detailTask, null)
  assert.equal(calls.navigate.at(-1).url, '/pages/checkin-upload/checkin-upload?taskId=task-1')
  // 找不到的任务不打开弹窗，也不提交
  page.submitFromDetail()
  assert.equal(calls.navigate.length, 1)
  page.goTaskList()
  assert.equal(calls.navigate.at(-1).url, '/pages/task-list/task-list')
})

test('打卡页学生卡片始终有提交按钮：含图片作业只显示附件摘要不被裁剪', () => {
  const checkin = readPage('checkin', 'wxml')
  const modal = fs.readFileSync(path.join(root, 'miniprogram/components/task-detail/task-detail.wxml'), 'utf8')
  assert.match(checkin, /data-id="\{\{item\.id\}\}" bindtap="openTaskDetail"/)
  assert.match(checkin, /catchtap="goUpload">提交作业/)
  assert.match(checkin, /task-assets/)
  assert.doesNotMatch(checkin, /<include src="task-media\.wxml"/)
  assert.match(checkin, /<task-detail task="\{\{detailTask\}\}" role="\{\{role\}\}" bind:close="closeTaskDetail" bind:submit="submitFromDetail" \/>/)
  assert.match(modal, /wx:if="\{\{showSubmit && role === 'student'\}\}"/)
  assert.match(modal, /catchtap="submit">提交作业/)
})

test('全部作业页按已交条数展示，点作业看详情再进提交页', async () => {
  const { page, calls } = loadPage('task-list', {
    session: { userId: 's1', role: 'student', name: '同学' },
    store: {
      today: () => '2026-10-13',
      listTasks: async () => [
        { id: 't1', title: '本周练习', requirement: 'a', deadline: '2026-10-20', imageUrls: ['https://img'], targetCount: 3 },
        { id: 't2', title: '旧任务', requirement: 'b', deadline: '2026-10-01', targetCount: 2 }
      ],
      taskSubmitCounts: async () => ({ t1: 2, t2: 1 }),
      isTaskCurrent: (task, date) => date >= (task.start || '0000-00-00') && date <= (task.deadline || '9999-99-99')
    }
  })
  await page.onShow()
  assert.equal(page.data.error, '')
  assert.equal(page.data.tasks.length, 2)
  assert.equal(page.data.tasks[0].myCount, 2)
  assert.equal(page.data.tasks[1].myCount, 1)
  assert.equal(page.data.tasks[0].isCurrent, true)
  assert.equal(page.data.tasks[1].isCurrent, false)
  page.openTaskDetail({ currentTarget: { dataset: { id: 't2' } } })
  assert.equal(page.data.detailTask.title, '旧任务')
  page.submitFromDetail()
  assert.equal(page.data.detailTask, null)
  assert.equal(calls.navigate.at(-1).url, '/pages/checkin-upload/checkin-upload?taskId=t2')
})

test('全部作业页失败可重试，老师访问直接返回', async () => {
  const { page, calls } = loadPage('task-list', {
    session: { userId: 's1', role: 'student' },
    store: { listTasks: async () => { throw new Error('列表加载失败') }, taskSubmitCounts: async () => ({}) }
  })
  await page.onShow()
  assert.equal(page.data.loading, false)
  assert.match(page.data.error, /列表加载失败/)
  assert.match(calls.toast.at(-1).title, /列表加载失败/)
  const teacher = loadPage('task-list', { session: { userId: 't1', role: 'teacher' } })
  await teacher.page.onShow()
  assert.equal(teacher.calls.back, 1)
  assert.equal(teacher.page.data.tasks.length, 0)
})

test('首页学生端把全部作业放进 swiper 并映射已交条数', async () => {
  const { page, calls } = loadPage('home', {
    session: { userId: 's1', role: 'student', name: '同学' },
    store: {
      today: () => '2026-10-13',
      homeSummary: async () => ({
        task: { id: 't1' }, score: 10,
        tasks: [{ id: 't1', title: 'A', deadline: '2026-10-20' }, { id: 't2', title: 'B', deadline: '2026-10-01' }],
        taskCounts: { t1: 2 }
      }),
      isTaskCurrent: (task, date) => date >= (task.start || '0000-00-00') && date <= (task.deadline || '9999-99-99')
    }
  })
  await page.onShow()
  assert.equal(page.data.tasks.length, 2)
  assert.equal(page.data.tasks[0].myCount, 2)
  assert.equal(page.data.tasks[1].myCount, 0)
  assert.equal(page.data.tasks[0].isCurrent, true)
  assert.equal(page.data.tasks[1].isCurrent, false)
  page.onTaskChange({ detail: { current: 1 } })
  assert.equal(page.data.taskIndex, 1)
  page.openTaskDetail({ currentTarget: { dataset: { id: 't2' } } })
  assert.equal(page.data.detailTask.title, 'B')
  page.submitFromDetail()
  assert.equal(page.data.detailTask, null)
  assert.equal(calls.navigate.at(-1).url, '/pages/checkin-upload/checkin-upload?taskId=t2')
})

test('提交页顶部可查看作业详情，且不再重复出现提交按钮', async () => {
  const { page } = await loadUpload({ store: {
    getTask: async id => ({ id, title: '练习曲', requirement: '每天练习轮指十分钟', deadline: '2026-10-20', imageUrls: ['https://img'], linkedVideos: [{ id: 'v1', title: '示范' }] })
  } })
  assert.equal(page.data.detailTask, null)
  page.openTaskDetail()
  assert.equal(page.data.detailTask.id, 'task-1')
  assert.equal(page.data.detailTask.requirement, '每天练习轮指十分钟')
  assert.equal(page.data.detailTask.imageUrls.length, 1)
  page.closeTaskDetail()
  assert.equal(page.data.detailTask, null)
  // 任务未加载时不打开弹窗
  const empty = await loadUpload({ store: { getTask: async () => null } })
  empty.page.openTaskDetail()
  assert.equal(empty.page.data.detailTask, null)
})

test('学生作业入口：首页快捷操作与打卡页都跳全部作业页选择后再提交', () => {
  const home = readPage('home', 'wxml'), taskList = readPage('task-list', 'wxml')
  const app = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'))
  // 首页：作业 swiper 可滑动、可点开详情；「上传打卡」改为进入作业选择页
  assert.match(home, /<swiper class="home-swiper"/)
  assert.match(home, /data-url="\/pages\/task-list\/task-list"/)
  assert.doesNotMatch(home, /pages\/checkin-upload\/checkin-upload/)
  assert.match(home, /<task-detail task="\{\{detailTask\}\}" role="\{\{role\}\}" bind:close="closeTaskDetail" bind:submit="submitFromDetail" \/>/)
  // 打卡页有「查看全部作业」入口
  assert.match(readPage('checkin', 'wxml'), /bindtap="goTaskList"/)
  // 全部作业页：点作业看详情，详情里提交
  assert.match(taskList, /bindtap="openTaskDetail"/)
  assert.match(taskList, /<task-detail task="\{\{detailTask\}\}" role="\{\{role\}\}" bind:close="closeTaskDetail" bind:submit="submitFromDetail" \/>/)
  assert.equal(app.pages.filter(p => p === 'pages/task-list/task-list').length, 1)
  for (const name of ['home', 'checkin', 'task-list', 'checkin-upload']) {
    const config = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/pages', name, name + '.json'), 'utf8'))
    assert.equal(config.usingComponents['task-detail'], '/components/task-detail/task-detail')
  }
  // 提交页：顶部信息条有醒目的「查看作业详情」，弹窗不重复提交按钮
  const upload = readPage('checkin-upload', 'wxml')
  assert.match(upload, /class="detail-btn" bindtap="openTaskDetail">查看作业详情/)
  assert.match(upload, /<task-detail task="\{\{detailTask\}\}" show-submit="\{\{false\}\}" bind:close="closeTaskDetail" \/>/)
})

test('打卡页老师无学生时提交统计与未交名单不误报“全部已提交”', async () => {
  const { page } = loadPage('checkin', {
    session: { userId: 't1', role: 'teacher', name: '老师' },
    store: { getStudents: async () => [], taskSubmissions: async () => [] }
  })
  await page.onShow()
  assert.equal(page.data.totalStudents, 0)
  assert.equal(page.data.missingNames.length, 0)
  // WXML 以 totalStudents === 0 渲染“还没有学生”，而非“全部学生都已提交”
})
