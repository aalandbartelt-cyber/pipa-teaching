// 统一数据层：受保护读取与写入均走云函数；缓存按账号隔离。
const SESSION_KEY = 'pipa_session'
const CACHE_TTL = 30000
const TECHNIQUES = ['轮指', '扫弦', '推拉', '吟猱', '泛音', '弹挑', '滚奏', '勾搭', '夹弹', '分弦', '打音', '带音', '滑音', '绞弦']
const TRACKS = ['十面埋伏', '春江花月夜', '彝族舞曲', '金蛇狂舞', '阳春白雪', '大浪淘沙', '塞上曲', '霸王卸甲']
const cache = new Map()
const pendingReads = new Map()
const uploads = new Map()
let generation = 0

function today(ts = Date.now()) { return new Date(ts + 8 * 3600000).toISOString().slice(0, 10) }
function getSession() { return wx.getStorageSync(SESSION_KEY) || null }
function identity() {
  const user = getSession()
  return user ? JSON.stringify([user.userId, user.role]) : ''
}
function invalidateCache() { generation++; cache.clear(); pendingReads.clear() }
function setSession(user) { invalidateCache(); uploads.clear(); wx.setStorageSync(SESSION_KEY, user) }
function clearSession() { invalidateCache(); uploads.clear(); wx.removeStorageSync(SESSION_KEY) }
function error(code, msg) { const e = new Error(msg); e.code = code; return e }
function assertSession(expected) {
  if (!expected || expected !== identity()) throw error('SESSION_CHANGED', '登录状态已变化，请重新进入页面')
}
function copy(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) }
function getCached(key) {
  const item = cache.get(identity() + ':' + key)
  if (!item || Date.now() - item.at >= CACHE_TTL) return null
  return copy(item.value)
}
async function cachedRead(key, loader, options = {}) {
  const owner = identity(), revision = generation, cacheKey = owner + ':' + key
  if (!options.force) { const value = getCached(key); if (value !== null) return value }
  if (pendingReads.has(cacheKey)) return copy(await pendingReads.get(cacheKey))
  const promise = (async () => {
    const value = await loader()
    assertSession(owner)
    if (revision !== generation) throw error('DATA_CHANGED', '数据已更新，请刷新后重试')
    cache.set(cacheKey, { at: Date.now(), value: copy(value) })
    return value
  })()
  pendingReads.set(cacheKey, promise)
  try { return copy(await promise) }
  finally { if (pendingReads.get(cacheKey) === promise) pendingReads.delete(cacheKey) }
}
async function callFn(name, data) {
  const response = await wx.cloud.callFunction({ name, data })
  const r = response && response.result
  if (!r || r.ok !== true) throw error(r && r.code || 'INTERNAL', r && r.msg || '服务暂不可用，请稍后重试')
  return r.data !== undefined ? r.data : r
}
async function callApi(action, payload = {}) {
  const owner = identity()
  if (!owner) throw error('NO_USER', '请先登录')
  const result = await callFn('api', Object.assign({}, payload, { action }))
  assertSession(owner)
  return result
}
async function write(action, payload) {
  const result = await callApi(action, payload)
  invalidateCache()
  return result
}
function withId(records) { return records.map(row => Object.assign({}, row, { id: row._id || row.id })) }
async function resolveTempUrls(records, fields) {
  const ids = [...new Set(records.flatMap(row => fields.map(field => row[field]).filter(Boolean)))]
  const urls = new Map()
  // 每批最多50个，避免微信临时地址批量参数上限；单个文件失败不遮挡文字点评。
  for (let i = 0; i < ids.length; i += 50) {
    const r = await wx.cloud.getTempFileURL({ fileList: ids.slice(i, i + 50) })
    ;(r.fileList || []).forEach(file => { if (file.tempFileURL && (!file.status || Number(file.status) === 0)) urls.set(file.fileID, file.tempFileURL) })
  }
  return records.map(row => {
    const result = Object.assign({}, row)
    fields.forEach(field => { result[field + 'Url'] = urls.get(row[field]) || '' })
    return result
  })
}
async function mediaRows(records) { return resolveTempUrls(withId(records), ['fileID', 'voiceFileID']) }
async function login() { return callFn('auth', { action: 'login' }) }
async function setRole(role, name, code) { return callFn('auth', { action: 'setRole', role, name, code }) }
function getTechniques() { return [...new Set(TECHNIQUES.concat((getCached('videos') || []).map(video => video.technique).filter(Boolean)))] }
function getTracks() { return [...new Set(TRACKS.concat((getCached('videos') || []).map(video => video.track).filter(Boolean)))] }
async function getStudents() { return callApi('students') }
async function getTeachers() { return [] }
async function listVideos(options) { return cachedRead('videos', async () => withId(await callApi('videoList')), options) }
async function getVideo(id) {
  const result = await callApi('videoTargets', { id })
  return (await mediaRows([result.video]))[0]
}
async function addVideo(video) { return write('addVideo', { video }) }
async function markWatched(id) { return write('markWatched', { id }) }
async function toggleVideoLike(id, liked) { return (await write('toggleVideoLike', { id, liked })).liked }
async function videoTargets(video) { return (await callApi('videoTargets', { id: video.id })).targets || [] }
async function listTasks() { return resolveTaskMedia(withId(await callApi('taskList'))) }
// 任务是否处于起止日期内（date 缺省取北京今天）。
function isTaskCurrent(task, date = today()) {
  if (!task) return false
  const start = task.start || '0000-00-00'
  const end = task.deadline || '9999-99-99'
  return date >= start && date <= end
}
// 各任务已交条数（学生列表展示用，只统计条数，不解析媒体地址）。
async function taskSubmitCounts() {
  const rows = await callApi('mySubmissions')
  const counts = {}
  ;(rows || []).forEach(row => {
    const id = row && row.taskId
    if (id) counts[id] = (counts[id] || 0) + 1
  })
  return counts
}
async function currentTask() {
  const tasks = await listTasks(), date = today()
  return tasks.find(task => isTaskCurrent(task, date)) || tasks[0] || null
}
async function getTask(id) { return (await resolveTaskMedia(withId([await callApi('task', { id })])))[0] }
async function addTask(task) { return write('addTask', { task }) }

// 任务附件地址解析：images[] → imageUrls[]，videoFileID → videoFileIDUrl（批量取临时地址）。
async function resolveTaskMedia(rows) {
  const list = rows.filter(Boolean)
  const ids = [...new Set(list.flatMap(row => [...(Array.isArray(row.images) ? row.images : []), row.videoFileID].filter(Boolean)))]
  const urls = new Map()
  for (let i = 0; i < ids.length; i += 50) {
    const result = await wx.cloud.getTempFileURL({ fileList: ids.slice(i, i + 50) })
    ;(result.fileList || []).forEach(file => { if (file.tempFileURL && (!file.status || Number(file.status) === 0)) urls.set(file.fileID, file.tempFileURL) })
  }
  list.forEach(row => {
    row.images = Array.isArray(row.images) ? row.images : []
    row.imageUrls = row.images.map(fileID => urls.get(fileID) || '')
    row.videoFileIDUrl = row.videoFileID ? (urls.get(row.videoFileID) || '') : ''
  })
  return rows
}
async function listSubmissions() { return mediaRows(await callApi('mySubmissions')) }
async function taskSubmissions(taskId) { return mediaRows(await callApi('taskSubmissions', { taskId })) }
async function publicReviews() { return mediaRows(await callApi('publicReviews')) }
async function getSubmission(id) { const row = await callApi('submission', { id }); return row ? (await mediaRows([row]))[0] : null }
async function addSubmission(submission) { return write('addSubmission', { submission }) }
async function saveReview(id, review) { return write('saveReview', Object.assign({ id }, review)) }
async function toggleSubmissionLike(id, liked) { return (await write('toggleSubmissionLike', { id, liked })).liked }
async function exportTaskCsv(taskId) { return callApi('exportTaskCsv', { taskId }) }
async function deleteAccount(options = {}) {
  if (options.confirm !== true) throw error('CONFIRM_REQUIRED', '请确认注销范围')
  const result = await callApi('deleteAccount', { confirm: true })
  invalidateCache()
  if (!result || result.deleted !== true) throw error('DELETE_RETRY', '注销尚未完成，请稍后重试')
  return result
}
const VIDEO_MAX_SEC = 300
const VIDEO_MAX_BYTES = 50 * 1024 * 1024
function chooseVideo(count = 1) {
  return new Promise((resolve, reject) => wx.chooseMedia({ count: Math.min(9, Math.max(1, count)), mediaType: ['video'], sourceType: ['album', 'camera'], maxDuration: 60, sizeType: ['compressed'], success: r => resolve(r.tempFiles || []), fail: reject }))
}
// 图片选择（任务附件用，最多6张）
function chooseImages(count = 6) {
  return new Promise((resolve, reject) => wx.chooseMedia({ count: Math.min(6, Math.max(1, count)), mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['compressed'], success: r => resolve(r.tempFiles || []), fail: reject }))
}
function compressVideo(src) { return new Promise((resolve, reject) => wx.compressVideo({ src, quality: 'medium', success: resolve, fail: reject })) }
async function prepareVideo(file) {
  if (!file || !file.tempFilePath) throw new Error('请选择视频')
  const durationSec = Math.round(Number(file.duration) || 0)
  if (durationSec <= 0) throw new Error('无法确认视频时长，请重新选择')
  if (durationSec > VIDEO_MAX_SEC) throw new Error('视频超过5分钟，请剪辑后上传')
  let path = file.tempFilePath, bytes = Number(file.size) || 0
  if (bytes > 20 * 1024 * 1024 && wx.compressVideo) {
    try { const result = await compressVideo(path); path = result.tempFilePath || path; if (Number(result.size) > 0) bytes = Number(result.size) * 1024 }
    catch (_) { /* 原视频仍须通过大小校验，不把压缩成功当作固定分辨率保证。 */ }
  }
  if (typeof wx.getFileInfo === 'function') {
    const info = await new Promise((resolve, reject) => wx.getFileInfo({ filePath: path, success: resolve, fail: reject }))
    bytes = Number(info.size) || 0
  }
  if (bytes <= 0) throw new Error('无法确认视频大小，请重新选择')
  if (bytes > VIDEO_MAX_BYTES) throw new Error('视频超过50MB，请剪辑或降低清晰度')
  return { path, bytes, durationSec, thumb: file.thumbTempFilePath || '' }
}
async function uploadFile(filePath, prefix, onProgress, businessRequestId) {
  const session = getSession(), owner = identity()
  if (!session || !session.userId) throw error('NO_USER', '请先登录')
  const parts = String(prefix || '').split('/')
  if (!['videos', 'checkins', 'voices', 'tasks'].includes(parts[0]) || parts.length > 2 || parts[1] && parts[1] !== session.userId) throw error('BAD_FILE', '文件上传目录无效')
  if (typeof businessRequestId !== 'string' || !businessRequestId.trim() || businessRequestId.length > 128) throw error('BAD_REQUEST', '缺少或无效的请求标识')
  const base = parts[0], key = JSON.stringify([owner, base, businessRequestId])
  let item = uploads.get(key)
  if (!item) {
    // 先创建服务端上传意图：登记失败或中途退出也能被 72 小时清理回收，不会成为永久孤儿文件。
    const allowedExts = { videos: ['.mp4', '.mov', '.m4v'], checkins: ['.mp4', '.mov', '.m4v'], voices: ['.mp3', '.aac', '.m4a', '.wav'], tasks: ['.jpg', '.jpeg', '.png', '.webp', '.mp4', '.mov', '.m4v'] }
    const rawExt = (String(filePath).match(/\.[a-zA-Z0-9]+$/) || [allowedExts[base][0]])[0].toLowerCase()
    const ext = allowedExts[base].includes(rawExt) ? rawExt : allowedExts[base][0]
    const intent = await callApi('createUploadIntent', { prefix: base, ext, requestId: businessRequestId })
    item = { fileID: intent.fileID, path: intent.cloudPath, uploaded: '', pending: null, registered: false }
    uploads.set(key, item)
  }
  if (item.pending) return item.pending
  item.pending = (async () => {
    if (!item.registered) {
      if (!item.uploaded) {
        item.uploaded = await new Promise((resolve, reject) => {
          const task = wx.cloud.uploadFile({ cloudPath: item.path, filePath, success: r => resolve(r.fileID), fail: reject })
          if (task && onProgress && task.onProgressUpdate) task.onProgressUpdate(p => { if (identity() === owner) onProgress(p.progress) })
        })
        assertSession(owner)
      }
      await callApi('registerUpload', { fileID: item.uploaded, prefix: base })
      item.registered = true
    }
    return item.uploaded
  })()
  try { return await item.pending }
  finally { item.pending = null }
}
async function deleteFile(fileID) { if (!fileID) return {}; return callApi('deleteUploadedFile', { fileID }) }
async function studentStats() { return callApi('studentStats') }
async function homeSummary(options) {
  return cachedRead('home', async () => {
    const summary = await callApi('homeSummary')
    if (summary && (summary.task || (Array.isArray(summary.tasks) && summary.tasks.length))) {
      await resolveTaskMedia([summary.task, ...(Array.isArray(summary.tasks) ? summary.tasks : [])])
    }
    return summary
  }, options)
}
async function rankList() { return callApi('rank') }
module.exports = {
  today, login, setRole, getSession, setSession, clearSession, getCached, invalidateCache,
  getTechniques, getTracks, getStudents, getTeachers,
  listVideos, getVideo, addVideo, markWatched, toggleVideoLike, videoTargets,
  currentTask, listTasks, getTask, addTask, isTaskCurrent, taskSubmitCounts, listSubmissions, taskSubmissions, publicReviews, getSubmission,
  addSubmission, saveReview, toggleSubmissionLike, exportTaskCsv, deleteAccount,
  chooseVideo, chooseImages, prepareVideo, uploadFile, deleteFile, studentStats, homeSummary, rankList
}
