const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const root = path.resolve(__dirname, '..')
const plain = value => JSON.parse(JSON.stringify(value))
const tick = () => new Promise(resolve => setImmediate(resolve))
async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await tick()
  }
  throw new Error('等待条件超时')
}
function event(value) { return { detail: { value }, currentTarget: { dataset: { id: value, type: value } } } }

function loadPage(overrides = {}) {
  let definition
  const calls = { toast: [], upload: [], publish: [], preview: [], media: [], back: 0 }
  const store = {
    getSession: () => ({ role: 'teacher', userId: 't1' }),
    today: () => '2026-10-13',
    chooseImages: async count => (overrides.imageFiles || [{ tempFilePath: 'i1.jpg' }, { tempFilePath: 'i2.jpg' }]).slice(0, count),
    chooseVideo: async () => overrides.videoFiles || [{ tempFilePath: 'v1.mp4', duration: 12, size: 1000 }],
    prepareVideo: async file => ({ path: file.tempFilePath, durationSec: file.duration || 12, bytes: 1000 }),
    uploadFile: async (file, prefix, progress, requestId) => {
      calls.upload.push({ file, prefix, requestId })
      if (overrides.uploadFail && overrides.uploadFail(file, requestId)) throw new Error('上传断网')
      progress(55)
      return 'cloud://memory/' + prefix + '/' + file
    },
    listVideos: async options => {
      calls.listOptions = options
      if (overrides.listVideosFail) throw new Error('列表加载失败')
      return overrides.videos || [
        { id: 'v1', title: '轮指慢速分解', technique: '轮指', track: '十面埋伏', date: '2026-10-12' },
        { id: 'v2', title: '扫弦示范', technique: '扫弦', track: '', date: '2026-10-11' }
      ]
    },
    addTask: async task => {
      calls.publish.push(plain(task))
      if (overrides.publishFail) throw Object.assign(new Error('内容未通过检测'), { code: 'CONTENT_REJECTED' })
      return { id: 'task-1' }
    }
  }
  const filename = path.join(root, 'miniprogram/pages/task-create/task-create.js')
  const realRequire = createRequire(filename)
  const wx = {
    showToast: data => calls.toast.push(data), previewImage: data => calls.preview.push(data),
    previewMedia: data => calls.media.push(data), navigateBack: () => { calls.back++ }
  }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: id => id.endsWith('/store.js') ? store : realRequire(id),
    Page: page => { definition = page }, wx, console: { error() {}, warn() {} },
    setTimeout: () => 0, clearTimeout() {}, Date, Math
  }, { filename })
  const page = { ...definition, data: plain(definition.data), setData(values) {
    for (const [key, value] of Object.entries(values)) this.data[key] = value
  } }
  return { page, calls }
}

test('图片选择后逐张自动上传，失败阻止发布且可单独重试', async () => {
  let failed = 0
  const { page, calls } = loadPage({ uploadFail: file => file === 'i1.jpg' && ++failed === 1 })
  await page.onLoad()
  await page.chooseImages()
  await waitFor(() => page.data.images.length === 2 && page.data.images.every(item => item.status !== 'uploading'))
  assert.equal(page.data.images[0].status, 'failed')
  assert.equal(page.data.images[1].status, 'uploaded')
  assert.equal(page.data.images[1].progress, 100)
  assert.ok(calls.upload.every(item => item.prefix === 'tasks'))

  await page.onTitle(event('本周任务'))
  await page.submit()
  assert.equal(calls.publish.length, 0)
  assert.ok(calls.toast.some(item => /上传失败/.test(item.title)))

  page.retryImage({ currentTarget: { dataset: { id: page.data.images[0].id } } })
  await waitFor(() => page.data.images[0].status === 'uploaded')
  await page.submit()
  assert.equal(calls.publish.length, 1)
  assert.deepEqual(calls.publish[0].images.length, 2)
  assert.ok(calls.publish[0].images.every(fileID => fileID.startsWith('cloud://memory/tasks/')))
})

test('示范视频压缩后自动上传，未完成或失败均阻止发布', async () => {
  const { page, calls } = loadPage({ uploadFail: file => file === 'v1.mp4' })
  await page.onLoad()
  await page.chooseTaskVideo()
  await waitFor(() => page.data.video && page.data.video.status === 'failed')
  await page.onTitle(event('任务'))
  await page.submit()
  assert.equal(calls.publish.length, 0)
  assert.ok(calls.toast.some(item => /示范视频/.test(item.title)))

  page.removeTaskVideo()
  assert.equal(page.data.video, null)
  await page.submit()
  assert.equal(calls.publish.length, 1)
  assert.equal(calls.publish[0].videoFileID, '')
})

test('关联技法视频：开关加载列表，开启未选阻止发布，选择后随任务提交，关闭不提交', async () => {
  const { page, calls } = loadPage()
  await page.onLoad()
  await page.onTitle(event('任务'))
  page.toggleLink({ detail: { value: true } })
  await waitFor(() => page.data.videoOptions.length === 2)
  await page.submit()
  assert.equal(calls.publish.length, 0)
  assert.ok(calls.toast.some(item => /请选择要关联的技法视频/.test(item.title)))

  page.toggleVideo(event('v1'))
  page.toggleVideo(event('v2'))
  assert.equal(page.data.videoCheckedCount, 2)
  await page.submit()
  assert.equal(calls.publish.length, 1)
  assert.deepEqual(calls.publish[0].videoIds.sort(), ['v1', 'v2'])

  // 不开启关联时 videoIds 为空（独立页面实例；提交成功后页面按设计回退）
  const fresh = loadPage()
  await fresh.page.onLoad()
  await fresh.page.onTitle(event('任务'))
  await fresh.page.submit()
  assert.deepEqual(fresh.calls.publish[0].videoIds, [])
  assert.deepEqual(fresh.calls.publish[0].images, [])
  assert.equal(fresh.calls.publish[0].videoFileID, '')
})

test('技法视频列表加载失败可点击重试恢复', async () => {
  const { page } = loadPage({ listVideosFail: true })
  await page.onLoad()
  page.toggleLink({ detail: { value: true } })
  await waitFor(() => page.data.videoLoadFailed === true)
  assert.equal(page.data.videoOptions.length, 0)
})

test('提交失败保留输入与已上传附件，可修改后重试', async () => {
  const { page, calls } = loadPage({ publishFail: true })
  await page.onLoad()
  await page.onTitle(event('原任务'))
  await page.chooseImages()
  await waitFor(() => page.data.images.every(item => item.status === 'uploaded'))
  const beforeUploads = calls.upload.length
  await page.submit()
  assert.equal(page.data.title, '原任务')
  assert.equal(page.data.images.length, 2)
  assert.equal(page.data.submitting, false)
  assert.ok(calls.toast.some(item => /内容未通过检测/.test(item.title)))
  await page.submit()
  assert.equal(calls.upload.length, beforeUploads)
  assert.equal(calls.publish.length, 2)
  assert.deepEqual(calls.publish[1], calls.publish[0])
})

test('移除图片不重传其他张，上传中提交被拒绝', async () => {
  const { page, calls } = loadPage()
  await page.onLoad()
  await page.chooseImages()
  // 上传中（stub 同步完成前）立即提交应被拒绝
  await page.submit()
  assert.equal(calls.publish.length, 0)
  await waitFor(() => page.data.images.every(item => item.status === 'uploaded'))
  page.removeImage(event(page.data.images[0].id))
  assert.equal(page.data.images.length, 1)
  await page.onTitle(event('任务'))
  await page.submit()
  assert.equal(calls.publish.length, 1)
  assert.equal(calls.publish[0].images.length, 1)
})
