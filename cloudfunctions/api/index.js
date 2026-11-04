// 业务云函数：所有写操作在这里做服务端身份与参数校验。
// 私密读取（提交、统计、名单）也由这里按角色返回。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const { bjDate, calcStreak, weekStart, buildTaskCsv } = require('./utils.js')
const crypto = require('crypto')
const lifecycle = require('./lifecycle').createLifecycle({ db, cloud })

const PAGE = 1000

const TEACHER_ACTIONS = ['addVideo', 'addTask', 'saveReview', 'toggleSubmissionLike']
const STUDENT_ACTIONS = ['addSubmission', 'markWatched', 'toggleVideoLike']

function fail(code, msg) {
  return { ok: false, code, msg }
}

const SAFE_ERRORS = new Set(['CONTENT_REJECTED', 'CONTENT_CHECK_RETRY', 'CONTENT_CHECK_UNAVAILABLE',
  'DATA_LIMIT_EXCEEDED', 'BAD_FILE', 'DUP_FILE', 'ACCOUNT_INACTIVE', 'ACCOUNT_DELETING', 'BAD_REQUEST', 'NOT_FOUND', 'VIDEO_CLEANUP_BUSY', 'CONFIG_UNAVAILABLE'])

function reject(code, message) { throw Object.assign(new Error(message), { code }) }

// 不持久化 SDK 原始异常，避免正文与文件地址进入日志；detail 只保留错误码便于定位。
async function logError(action, openid, code, detail) {
  try {
    await db.collection('logs').add({ data: {
      action: String(action || ''), openid: String(openid || ''),
      code, detail: String(detail || '').slice(0, 60),
      message: '业务服务操作失败', createdAt: db.serverDate()
    } })
  } catch (_) { console.error('业务服务错误日志写入失败') }
}

async function checkText(content, scene, openid) {
  const text = String(content || '')
  if (!text) return
  let result
  try {
    result = await cloud.openapi.security.msgSecCheck({ openid, scene, version: 2, content: text })
  } catch (_) { reject('CONTENT_CHECK_UNAVAILABLE', '内容检测暂不可用，请保留输入后重试') }
  const suggest = result && result.result && result.result.suggest
  const sdkCode = result && (result.errCode ?? result.errcode)
  if (sdkCode !== undefined && Number(sdkCode) !== 0) reject('CONTENT_CHECK_UNAVAILABLE', '内容检测暂不可用，请保留输入后重试')
  if (suggest === 'pass') return
  if (suggest === 'risky') reject('CONTENT_REJECTED', '内容未通过检测，请修改后重试')
  if (suggest === 'review') reject('CONTENT_CHECK_RETRY', '内容检测待确认，请保留输入后稍后重试')
  reject('CONTENT_CHECK_UNAVAILABLE', '内容检测暂不可用，请保留输入后重试')
}

async function checkFields(values, scene, openid) {
  for (const value of values) await checkText(value, scene, openid)
}

function withId(row) { return row ? { ...row, id: row._id || row.id } : row }
function isActive(user) { return user && ['student', 'teacher'].includes(user.role) && (!user.status || user.status === 'active') }
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
function visibleVideo(video, openid) { return video.targetType === 'all' || (video.targetType === 'part' && (video.targetIds || []).includes(openid)) }
function studentVideo(video, openid) {
  const row = withId(video)
  for (const [key, count] of [['watchedBy', 'watchCount'], ['likedBy', 'likeCount'], ['targetIds', 'targetCount']]) {
    const ids = [...new Set(Array.isArray(video[key]) ? video[key] : [])]
    row[count] = ids.length
    row[key] = ids.includes(openid) ? [openid] : []
  }
  return row
}

function stableId(prefix, openid, requestId) {
  return prefix + '_' + crypto.createHash('sha256').update(JSON.stringify([openid, requestId])).digest('hex')
}

function missingDoc(error) {
  return /not.?found|not.?exist|不存在/i.test(String(error.code || '') + ' ' + String(error.errMsg || error.message || ''))
}

async function transactionUser(transaction, user) {
  const current = (await transaction.collection('users').doc(user._id).get()).data
  if (!isActive(current)) reject('ACCOUNT_INACTIVE', '账号当前不可写入')
  return current
}

async function transactionDoc(transaction, collection, id) {
  try { return (await transaction.collection(collection).doc(id).get()).data }
  catch (error) { if (!missingDoc(error)) throw error; return null }
}

async function registeredFile(fileID, prefix, openid) {
  if (!ownsFile(fileID, prefix, openid)) reject('BAD_FILE', '文件路径无效或不属于当前账号')
  const { data } = await db.collection('uploads').where({ fileID }).limit(2).get()
  if (data.length !== 1 || data[0].ownerId !== openid || data[0].prefix !== prefix || !['pending', 'attached'].includes(data[0].status)) {
    reject('BAD_FILE', '文件未登记或归属状态无效，请重新上传登记')
  }
  return data[0]
}

async function attachFile(transaction, registration, openid, collection, id) {
  const current = (await transaction.collection('uploads').doc(registration._id).get()).data
  if (!current || current.fileID !== registration.fileID || current.ownerId !== openid || current.prefix !== registration.prefix || !ownsFile(current.fileID, current.prefix, openid) || !['pending', 'attached'].includes(current.status)) reject('BAD_FILE', '上传登记已不可用')
  if (current.status === 'attached' && (current.referenceCollection !== collection || current.referenceId !== id)) reject('DUP_FILE', '文件已经附加到其他记录')
  await transaction.collection('uploads').doc(current._id).update({ data: {
    status: 'attached', referenceCollection: collection, referenceId: id, attachedAt: db.serverDate()
  } })
}

function normalizeResult(r) {
  // 如果已经有 ok 字段，直接返回
  if (r && r.ok !== undefined) return r
  // 如果是数组或对象，包装成 { ok: true, data: r }
  return { ok: true, data: r }
}

async function getUser(openid) {
  const openidStr = String(openid || '')
  if (!openidStr) return null
  
  try {
    const result = await db.collection('users').doc(openidStr).get()
    if (result.data) return result.data
  } catch (error) { if (!missingDoc(error)) throw error }
  const result = await db.collection('users').where({ _openid: openidStr }).limit(1).get()
  return result.data[0] || null
}

async function fetchAll(query, max = 5000) {
  const out = []
  for (let skip = 0; skip <= max; skip += PAGE) {
    const limit = Math.min(PAGE, max - skip + 1)
    const { data } = await query.skip(skip).limit(limit).get()
    out.push(...data)
    if (out.length > max) reject('DATA_LIMIT_EXCEEDED', '数据量超过安全读取上限，请缩小查询范围后重试')
    if (data.length < limit) break
  }
  return out.map(withId)
}

async function getDoc(coll, id) {
  if (!id || typeof id !== 'string') return null
  try {
    return withId((await db.collection(coll).doc(id).get()).data)
  } catch (error) {
    if (!missingDoc(error)) throw error
    return null
  }
}

async function getSubmissionForRole(id, user, openid) {
  const sub = await getDoc('submissions', id)
  if (!sub) return null
  if (user.role === 'teacher' || sub.studentId === openid) return sub
  return null
}

function ownsFile(fileID, prefix, openid) {
  if (typeof fileID !== 'string' || /[\\\u0000-\u0020?#%]/.test(fileID)) return false
  const env = cloud.getWXContext().ENV
  const match = /^cloud:\/\/([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_./-]+)$/.exec(fileID)
  if (typeof env !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(env) || !match || match[1] !== env) return false
  const segments = match[3].split('/')
  return segments.length >= 3 && segments[0] === prefix && segments[1] === openid &&
    segments.every(part => part && part !== '.' && part !== '..')
}

async function taskSubmissions(event, user) {
  if (user.role !== 'teacher') return fail('FORBIDDEN', '仅老师可操作')
  const taskId = String(event.taskId || '')
  if (!taskId) return fail('BAD_REQUEST', '参数缺失')
  const rows = await fetchAll(db.collection('submissions')
    .where({ taskId })
    .orderBy('createdAt', 'desc')
    .field({
      taskId: true, studentId: true, studentName: true, date: true,
      late: true, duration: true, durationSec: true, note: true, fileID: true,
      status: true, rating: true, textComment: true, voiceFileID: true,
      voiceDuration: true, visibility: true, likedByTeacher: true,
      reviewedAt: true, createdAt: true, videoStatus: true, videoDeletedAt: true
    }))
  return rows
}

async function mySubmissions(event, user, openid) {
  if (user.role !== 'student') return fail('FORBIDDEN', '仅学生可操作')
  const rows = await fetchAll(db.collection('submissions')
    .where({ studentId: openid })
    .orderBy('createdAt', 'desc')
    .field({
      taskId: true, studentId: true, studentName: true, date: true,
      late: true, duration: true, durationSec: true, note: true, fileID: true,
      status: true, rating: true, textComment: true, voiceFileID: true,
      voiceDuration: true, visibility: true, likedByTeacher: true,
      reviewedAt: true, createdAt: true, videoStatus: true, videoDeletedAt: true
    }))
  return rows
}

async function submission(event, user, openid) {
  const id = String(event.id || '')
  if (!id) return fail('BAD_REQUEST', '参数缺失')
  const row = await getSubmissionForRole(id, user, openid)
  if (!row) return fail('NOT_FOUND', '作业不存在或无权查看')
  return row
}

async function publicReviews() {
  const rows = await fetchAll(db.collection('submissions')
    .where({ status: 'read', visibility: 'public' })
    .orderBy('reviewedAt', 'desc')
    .field({
      studentName: true, date: true, rating: true, textComment: true,
      voiceFileID: true, voiceDuration: true, likedByTeacher: true,
      reviewedAt: true
    }))
  return rows.filter(r => r.voiceDuration > 0 || r.textComment).slice(0, 50)
}

async function students(event, user) {
  if (user.role !== 'teacher') return fail('FORBIDDEN', '仅老师可操作')
  const rows = await fetchAll(db.collection('users')
    .where({ role: 'student' })
    .field({ name: true, _openid: true }))
  return rows.map(u => ({ id: u._openid || u._id, name: u.name }))
}

async function studentStats(event, user, openid) {
  if (user.role !== 'student') return fail('FORBIDDEN', '仅学生可操作')
  const rows = await fetchAll(db.collection('submissions')
    .where({ studentId: openid })
    .field({ date: true, taskId: true, reviewedAt: true, status: true }))
  const dates = [...new Set(rows.map(r => r.date).filter(Boolean))].sort()
  const today = bjDate()
  const watch = await fetchAll(db.collection('videos')
    .where({ watchedBy: openid })
    .field({ watchedBy: true }))
  const watchedVideos = watch.length
  const latest = rows
    .filter(r => r.status === 'read')
    .sort((a, b) => new Date(b.reviewedAt || b.date) - new Date(a.reviewedAt || a.date))[0] || null
  return {
    dates,
    streak: calcStreak(dates, today),
    score: dates.length * 10 + watchedVideos * 2,
    watchedVideos,
    myWeekCount: dates.filter(date => date >= weekStart(today) && date <= today).length,
    latestReview: latest
  }
}

async function homeSummary(event, user, openid) {
  const isTeacher = user.role === 'teacher'
  const today = bjDate()
  let videosQuery = db.collection('videos')
  if (!isTeacher) videosQuery = videosQuery.where(_.or([
    { targetType: 'all' }, { targetType: 'part', targetIds: openid }
  ]))
  const [tasks, videos] = await Promise.all([
    fetchAll(db.collection('tasks').orderBy('createdAt', 'desc').limit(20)),
    fetchAll(videosQuery.orderBy('createdAt', 'desc').field({
      watchedBy: true, likedBy: true, targetIds: true, targetType: true
    }))
  ])
  await attachLinkedVideos(tasks)
  const activeTask = tasks.find(t => {
    const start = t.start || '0000-00-00'
    const end = t.deadline || '9999-99-99'
    return today >= start && today <= end
  }) || tasks[0] || null
  const activeTaskId = activeTask && (activeTask._id || activeTask.id)

  const monday = weekStart(today)

  if (isTeacher) {
    const [studentsRows, allSubs] = await Promise.all([
      fetchAll(db.collection('users').where({ role: 'student' }).field({ name: true, _openid: true })),
      fetchAll(db.collection('submissions').field({
        taskId: true, studentId: true, studentName: true, date: true, late: true,
        duration: true, note: true, status: true, rating: true, createdAt: true
      }))
    ])
    // 本周口径统一为自然周（周一起）：本周有提交的学生数、其中迟交的学生数
    const weekSubs = allSubs.filter(s => s.date && s.date >= monday && s.date <= today)
    const submittedIds = [...new Set(weekSubs.map(s => s.studentId))]
    const lateIds = [...new Set(weekSubs.filter(s => s.late).map(s => s.studentId))]
    const unread = allSubs.filter(s => s.status === 'unread').length
    const sorted = allSubs
      .slice()
      .sort((a, b) => new Date(b.createdAt || b.date) - new Date(a.createdAt || a.date))
    return {
      task: activeTask,
      tasks,
      videoCount: videos.length,
      students: studentsRows.map(u => ({ id: u._openid || u._id, name: u.name })),
      submittedIds,
      lateCount: lateIds.length,
      totalStudents: studentsRows.length,
      unreadCount: unread,
      recent: sorted.slice(0, 3)
    }
  }

  const myRows = await fetchAll(db.collection('submissions')
    .where({ studentId: openid })
    .orderBy('createdAt', 'desc'))
  const dates = [...new Set(myRows.map(r => r.date).filter(Boolean))].sort()
  // 每个任务的已交条数：首页任务卡片与全部作业页展示进度用。
  const taskCounts = {}
  myRows.forEach(r => { if (r.taskId) taskCounts[r.taskId] = (taskCounts[r.taskId] || 0) + 1 })
  const watchedVideos = videos.filter(v => (v.watchedBy || []).includes(openid))
  const reviewed = myRows
    .filter(r => r.status === 'read')
    .sort((a, b) => new Date(b.reviewedAt || b.date) - new Date(a.reviewedAt || a.date))
  const latest = reviewed[0] || null
  const activeVideos = videos.filter(v => visibleVideo(v, openid))
  // weekCount=自然周打卡天数；taskCount=当前任务已交条数（任务进度用）
  const weekCount = dates.filter(d => d >= monday && d <= today).length
  return {
    task: activeTask,
    tasks,
    myRecords: myRows.slice(0, 5),
    // 首页「老师最新点评」滑块：最近 5 条已点评记录（含星级/文字/语音时长，点进可看详情）。
    reviews: reviewed.slice(0, 5),
    myWeekCount: weekCount,
    taskCount: activeTaskId ? myRows.filter(r => r.taskId === activeTaskId).length : 0,
    taskCounts,
    unwatched: activeVideos.filter(v => !(v.watchedBy || []).includes(openid)).length,
    streak: calcStreak(dates, today),
    score: dates.length * 10 + watchedVideos.length * 2,
    latestReview: latest
  }
}

async function rank(event, user, openid) {
  const today = bjDate()
  const monday = weekStart(today)
  const [studentRows, subRows, videoRows] = await Promise.all([
    fetchAll(db.collection('users').where({ role: 'student' }).field({ name: true, _openid: true })),
    fetchAll(db.collection('submissions').field({ studentId: true, date: true, createdAt: true })),
    fetchAll(db.collection('videos').field({ watchedBy: true }))
  ])
  const byStudent = {}
  subRows.forEach(s => {
    if (!byStudent[s.studentId]) byStudent[s.studentId] = {}
    if (s.date) byStudent[s.studentId][s.date] = true
  })
  const watchCount = {}
  videoRows.forEach(v => [...new Set(v.watchedBy || [])].forEach(id => {
    watchCount[id] = (watchCount[id] || 0) + 1
  }))
  return studentRows.map(u => {
    const id = u._openid || u._id
    const dates = Object.keys(byStudent[id] || {}).sort()
    return {
      name: u.name,
      total: dates.length,
      week: dates.filter(d => d >= monday && d <= today).length,
      streak: calcStreak(dates, today),
      score: dates.length * 10 + (watchCount[id] || 0) * 2,
      isSelf: id === openid,
      id: user.role === 'teacher' || id === openid ? id : crypto.createHash('sha256').update('rank:' + id).digest('hex')
    }
  })
}

// 为任务补充关联技法视频的摘要（标题/技法/曲目/日期），客户端据此展示与跳转。
async function attachLinkedVideos(rows) {
  const list = Array.isArray(rows) ? rows : [rows]
  const ids = [...new Set(list.flatMap(row => (row && Array.isArray(row.videoIds)) ? row.videoIds : []))]
  if (!ids.length) return rows
  const map = {}
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.collection('videos').where({ _id: _.in(ids.slice(i, i + 100)) })
      .field({ title: true, technique: true, track: true, date: true }).get()
    data.forEach(video => { map[video._id] = { id: video._id, title: video.title, technique: video.technique, track: video.track, date: video.date } })
  }
  list.forEach(row => {
    if (row && Array.isArray(row.videoIds)) row.linkedVideos = row.videoIds.map(id => map[id]).filter(Boolean)
  })
  return rows
}

async function taskList(event, user) {
  const rows = await fetchAll(db.collection('tasks').orderBy('createdAt', 'desc').limit(50))
  await attachLinkedVideos(rows)
  return rows
}

async function videoList(event, user, openid) {
  let query = db.collection('videos')
  if (user.role === 'student') query = query.where(_.or([
    { targetType: 'all' }, { targetType: 'part', targetIds: openid }
  ]))
  const rows = await fetchAll(query.orderBy('createdAt', 'desc'))
  return user.role === 'teacher' ? rows : rows.filter(v => visibleVideo(v, openid)).map(v => studentVideo(v, openid))
}

async function task(event) {
  const row = await getDoc('tasks', event.id || event.taskId)
  if (!row) return fail('NOT_FOUND', '任务不存在')
  await attachLinkedVideos([row])
  return row
}

async function videoTargets(event, user, openid) {
  const video = await getDoc('videos', event.id)
  if (!video) return fail('NOT_FOUND', '视频不存在')
  if (user.role === 'student') {
    if (!visibleVideo(video, openid)) return fail('FORBIDDEN', '这条视频没有分发给你')
    return { video: studentVideo(video, openid), targets: [{ id: openid, name: user.name }] }
  }
  const studentsRows = await fetchAll(db.collection('users')
    .where({ role: 'student' })
    .field({ name: true, _openid: true }))
  const all = studentsRows.map(u => ({ id: u._openid || u._id, name: u.name }))
  if (video.targetType === 'all') return { video, targets: all }
  return { video, targets: all.filter(s => (video.targetIds || []).includes(s.id)) }
}

// B8 导出任务打卡统计 CSV（仅老师）
async function exportTaskCsv(event, user) {
  if (user.role !== 'teacher') return fail('FORBIDDEN', '仅老师可操作')
  const taskId = String(event.taskId || '')
  if (!taskId) return fail('BAD_REQUEST', '参数缺失')
  const task = await getDoc('tasks', taskId)
  if (!task) return fail('NOT_FOUND', '任务不存在')
  const rows = await fetchAll(db.collection('submissions')
    .where({ taskId })
    .orderBy('date', 'asc')
    .field({
      studentName: true, date: true, late: true, durationSec: true,
      rating: true, note: true, textComment: true, status: true
    }))
  return { title: task.title, csv: buildTaskCsv(task, rows), count: rows.length }
}

const READERS = {
  task,
  taskSubmissions,
  mySubmissions,
  submission,
  exportTaskCsv,
  publicReviews,
  students,
  studentStats,
  homeSummary,
  rank,
  taskList,
  videoList,
  videoTargets
}

async function handleWrite(action, event, user, openid) {
  switch (action) {
    case 'addVideo': {
      const v = event.video || {}
      if (typeof v.title !== 'string' || !v.title.trim()) return fail('BAD_REQUEST', '标题不能为空')
      if (typeof v.requestId !== 'string' || !v.requestId.trim() || v.requestId.length > 128) return fail('BAD_REQUEST', '缺少或无效的请求标识')
      const technique = v.technique === undefined ? '' : v.technique
      const track = v.track === undefined ? '' : v.track
      if (typeof technique !== 'string' || technique.length > 20 || typeof track !== 'string' || track.length > 50) return fail('BAD_REQUEST', '技法最多20字，曲目最多50字')
      // 内容检测先于日期/时长格式校验，避免把注入正文吞掉成格式错误。
      await checkFields([v.title, technique, track, String(user.name || ''), String(v.date === undefined ? bjDate() : v.date), String(v.duration || '')], 1, openid)
      const date = v.date === undefined ? bjDate() : v.date
      if (!validDate(date)) return fail('BAD_REQUEST', '视频日期必须为有效的YYYY-MM-DD')
      const durationSec = v.durationSec === undefined ? 0 : Number(v.durationSec)
      if (!Number.isFinite(durationSec) || durationSec < 1 || durationSec > 300) return fail('BAD_DURATION', '视频时长需在1秒到5分钟之间')
      if (v.targetIds !== undefined && (!Array.isArray(v.targetIds) || v.targetIds.length > 100 || v.targetIds.some(id => typeof id !== 'string' || !id))) return fail('BAD_REQUEST', '分发名单最多100名且必须为有效学生身份')
      const targetIds = [...new Set(v.targetIds || [])]
      const targetUsers = []
      for (const targetId of targetIds) {
        const targetUser = await getUser(targetId)
        if (!isActive(targetUser) || targetUser.role !== 'student') return fail('BAD_REQUEST', '分发目标必须为真实活动学生')
        targetUsers.push({ id: targetId, user: targetUser })
      }
      const id = stableId('video', openid, v.requestId)
      const existing = await getDoc('videos', id)
      if (existing && existing.teacherId === openid && existing.requestId === v.requestId) return { ok: true, id, duplicated: true }
      const registration = await registeredFile(v.fileID, 'videos', openid)
      const data = {
        _id: id, requestId: v.requestId,
        title: v.title.trim().slice(0, 50), technique, track, date,
        duration: String(v.duration || '').slice(0, 10), durationSec,
        fileID: v.fileID, teacherId: openid, teacherName: String(user.name || '').slice(0, 20),
        targetType: v.targetType === 'part' ? 'part' : 'all',
        targetIds,
        watchedBy: [], likedBy: [], createdAt: db.serverDate()
      }
      return db.runTransaction(async transaction => {
        await transactionUser(transaction, user)
        const duplicate = await transactionDoc(transaction, 'videos', id)
        if (duplicate && duplicate.teacherId === openid && duplicate.requestId === v.requestId) return { ok: true, id, duplicated: true }
        for (const target of targetUsers) {
          const current = await transactionDoc(transaction, 'users', target.user._id)
          if (!isActive(current) || current.role !== 'student' || (current._openid || current._id) !== target.id) reject('BAD_REQUEST', '分发目标已不是活动学生')
        }
        await attachFile(transaction, registration, openid, 'videos', id)
        await transaction.collection('videos').add({ data })
        return { ok: true, id, duplicated: false }
      })
    }

    case 'addTask': {
      const t = event.task || {}
      if (typeof t.title !== 'string' || !t.title.trim()) return fail('BAD_REQUEST', '任务名称不能为空')
      if (!t.deadline) return fail('BAD_REQUEST', '截止时间不能为空')
      const start = t.start || bjDate()
      // 内容检测先于格式校验，避免把注入正文吞掉成格式错误。
      await checkFields([String(t.title || ''), String(t.requirement || ''), String(start), String(t.deadline)], 1, openid)
      if (typeof t.deadline !== 'string' || !validDate(t.deadline)) return fail('BAD_REQUEST', '截止时间必须为有效的YYYY-MM-DD')
      if (typeof start !== 'string' || !validDate(start)) return fail('BAD_REQUEST', '开始时间必须为有效的YYYY-MM-DD')
      if (start > t.deadline) return fail('BAD_REQUEST', '开始日期不能晚于截止日期')
      // 任务附件：图片最多6张（jpg/png/webp），示范视频最多1条（mp4/mov），均须本人已登记。
      const images = Array.isArray(t.images) ? [...new Set(t.images.filter(item => typeof item === 'string'))] : []
      if (images.length > 6) return fail('BAD_REQUEST', '任务图片最多6张')
      if (!images.every(fileID => /\.(jpg|jpeg|png|webp)$/i.test(fileID))) return fail('BAD_REQUEST', '图片仅支持 jpg/png/webp')
      let videoFileID = ''
      if (typeof t.videoFileID === 'string' && t.videoFileID) {
        if (!/\.(mp4|mov|m4v)$/i.test(t.videoFileID)) return fail('BAD_REQUEST', '示范视频仅支持 mp4/mov')
        videoFileID = t.videoFileID
      }
      // 关联技法视频：从已发布视频中挑选，最多9条。
      const videoIds = Array.isArray(t.videoIds) ? [...new Set(t.videoIds.filter(item => typeof item === 'string'))] : []
      if (videoIds.length > 9) return fail('BAD_REQUEST', '关联技法视频最多9条')
      const registrations = []
      for (const fileID of [...images, videoFileID].filter(Boolean)) registrations.push(await registeredFile(fileID, 'tasks', openid))
      const data = {
        title: t.title.trim().slice(0, 50), requirement: String(t.requirement || '').slice(0, 200),
        start, deadline: String(t.deadline), targetCount: Math.min(7, Math.max(1, Number(t.targetCount) || 3)),
        images, videoFileID, videoIds,
        createdBy: openid, createdAt: db.serverDate()
      }
      return db.runTransaction(async transaction => {
        await transactionUser(transaction, user)
        for (const videoId of videoIds) {
          if (!await transactionDoc(transaction, 'videos', videoId)) reject('BAD_REQUEST', '关联的技法视频不存在')
        }
        const result = await transaction.collection('tasks').add({ data })
        for (const registration of registrations) await attachFile(transaction, registration, openid, 'tasks', result._id)
        return { ok: true, id: result._id }
      })
    }

    case 'addSubmission': {
      const s = event.submission || {}
      const requestId = s.requestId
      if (!s.taskId) return fail('BAD_REQUEST', '任务不存在')
      if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 128) return fail('BAD_REQUEST', '缺少或无效的请求标识')
      const id = stableId('submission', openid, requestId)
      const duplicate = await getDoc('submissions', id)
      if (duplicate && duplicate.studentId === openid && duplicate.requestId === requestId) return { ok: true, id, duplicated: true, awardedPoints: 0, late: duplicate.late }
      const legacy = await db.collection('submissions').where({ studentId: openid, requestId }).limit(1).get()
      if (legacy.data.length) return { ok: true, id: legacy.data[0]._id, duplicated: true, awardedPoints: 0, late: legacy.data[0].late }
      const task = await getDoc('tasks', s.taskId)
      if (!task) return fail('NOT_FOUND', '任务不存在')
      const today = bjDate()
      if (task.start && today < task.start) return fail('BAD_REQUEST', '任务还没开始')
      // 内容检测先于时长与文件校验，元数据字段同样不得旁路检测。
      await checkFields([String(user.name || ''), String(s.note || ''), String(s.duration || '')], 2, openid)
      const registration = await registeredFile(s.fileID, 'checkins', openid)
      const used = await db.collection('submissions').where({ fileID: s.fileID }).limit(1).get()
      if (used.data.length) {
        const row = used.data[0]
        if (row.studentId === openid && row.requestId === requestId) return { ok: true, id: row._id, duplicated: true, awardedPoints: 0, late: row.late }
        return fail('DUP_FILE', '这个视频已经提交过了')
      }
      const durationSec = Number(s.durationSec)
      if (!Number.isFinite(durationSec) || durationSec < 15 || durationSec > 300) return fail('BAD_DURATION', '视频时长需要在15秒到5分钟之间')
      const late = !!(task.deadline && today > task.deadline)
      const data = {
        _id: id, taskId: task._id, studentId: openid, studentName: String(user.name || '').slice(0, 20),
        date: today, late, durationSec, duration: String(s.duration || '').slice(0, 10),
        note: String(s.note || '').slice(0, 100), fileID: s.fileID, requestId,
        status: 'unread', rating: 0, textComment: '', voiceDuration: 0, voiceFileID: '',
        visibility: 'private', likedByTeacher: false, createdAt: db.serverDate()
      }
      const sameDay = await db.collection('submissions').where({ studentId: openid, date: today }).limit(1).get()
      return db.runTransaction(async transaction => {
        const currentUser = await transactionUser(transaction, user)
        const existing = await transactionDoc(transaction, 'submissions', id)
        if (existing && existing.studentId === openid && existing.requestId === requestId) return { ok: true, id, duplicated: true, awardedPoints: 0, late: existing.late }
        // 单文档日期标记串行化当日积分；事务外查询仅补齐历史记录。
        const awardedDateKey = 'checkinAwardDates.' + today
        const awarded = currentUser.checkinAwardDates && currentUser.checkinAwardDates[today]
        const awardedPoints = sameDay.data.length || awarded ? 0 : 10
        await transaction.collection('users').doc(currentUser._id).update({ data: { [awardedDateKey]: true } })
        await attachFile(transaction, registration, openid, 'submissions', id)
        await transaction.collection('submissions').add({ data })
        return { ok: true, id, late, duplicated: false, awardedPoints }
      })
    }

    case 'saveReview': {
      const { id, rating, textComment, voiceDuration, visibility, voiceFileID } = event
      const sub = await getDoc('submissions', id)
      if (!sub) return fail('NOT_FOUND', '作业不存在')
      const ratingNum = Number(rating)
      if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) return fail('BAD_REQUEST', '星级必须为1到5的整数')
      const voiceAction = event.voiceAction || (sub.voiceFileID ? 'keep' : voiceFileID ? 'replace' : 'keep')
      if (!['keep', 'replace', 'delete'].includes(voiceAction)) return fail('BAD_REQUEST', '语音操作无效')
      let registration
      if (voiceAction === 'replace') {
        registration = await registeredFile(voiceFileID, 'voices', openid)
        if (!Number.isFinite(Number(voiceDuration)) || Number(voiceDuration) < 1 || Number(voiceDuration) > 60) return fail('BAD_REQUEST', '语音时长必须为1到60秒')
      }
      const data = {
        status: 'read', rating: ratingNum, textComment: String(textComment || '').slice(0, 500),
        visibility: visibility === 'public' ? 'public' : 'private', reviewedBy: openid, reviewedAt: db.serverDate()
      }
      await checkFields([data.textComment], 2, openid)
      return db.runTransaction(async transaction => {
        await transactionUser(transaction, user)
        const current = await transactionDoc(transaction, 'submissions', sub._id)
        if (!current) reject('NOT_FOUND', '作业不存在')
        if (current.videoStatus === 'deleting' || current.videoCleanupToken) reject('VIDEO_CLEANUP_BUSY', '视频正在按保留规则清理，请稍后再点评')
        if (voiceAction === 'replace') {
          await attachFile(transaction, registration, openid, 'submissions', current._id)
          data.voiceFileID = voiceFileID
          data.voiceDuration = Number(voiceDuration)
          data.voiceOwnerId = openid
        } else if (voiceAction === 'delete') {
          data.voiceFileID = ''
          data.voiceDuration = 0
          data.voiceOwnerId = ''
        } else {
          data.voiceFileID = current.voiceFileID || ''
          data.voiceDuration = current.voiceDuration || 0
          const oldOwner = /^cloud:\/\/[^/]+\/voices\/([^/]+)\//.exec(current.voiceFileID || '')
          data.voiceOwnerId = current.voiceOwnerId || (oldOwner ? oldOwner[1] : '')
        }
        await transaction.collection('submissions').doc(current._id).update({ data })
        // 旧语音留待生命周期清理，避免并发点评时删除仍被引用的文件。
        return { ok: true, id: current._id }
      })
    }

    case 'markWatched': {
      if (!event.id) return fail('BAD_REQUEST', '参数缺失')
      const video = await getDoc('videos', event.id)
      if (!video) return fail('NOT_FOUND', '视频不存在')
      if (!visibleVideo(video, openid)) return fail('FORBIDDEN', '这条视频没有分发给你')
      return db.runTransaction(async transaction => {
        await transactionUser(transaction, user)
        const current = await transactionDoc(transaction, 'videos', event.id)
        if (!current || !visibleVideo(current, openid)) reject('NOT_FOUND', '视频不存在或未分发')
        const awardedPoints = (current.watchedBy || []).includes(openid) ? 0 : 2
        await transaction.collection('videos').doc(event.id).update({ data: { watchedBy: _.addToSet(openid) } })
        return { ok: true, awardedPoints }
      })
    }

    case 'toggleVideoLike': {
      if (!event.id) return fail('BAD_REQUEST', '参数缺失')
      const target = event.liked === true
      const video = await getDoc('videos', event.id)
      if (!video) return fail('NOT_FOUND', '视频不存在')
      if (!visibleVideo(video, openid)) return fail('FORBIDDEN', '这条视频没有分发给你')
      return db.runTransaction(async transaction => {
        await transactionUser(transaction, user)
        const current = await transactionDoc(transaction, 'videos', event.id)
        if (!current || !visibleVideo(current, openid)) reject('NOT_FOUND', '视频不存在或未分发')
        await transaction.collection('videos').doc(event.id).update({ data: { likedBy: target ? _.addToSet(openid) : _.pull(openid) } })
        return { ok: true, liked: target }
      })
    }

    case 'toggleSubmissionLike': {
      if (!event.id) return fail('BAD_REQUEST', '参数缺失')
      const target = event.liked === true
      const sub = await getDoc('submissions', event.id)
      if (!sub) return fail('NOT_FOUND', '作业不存在')
      return db.runTransaction(async transaction => {
        await transactionUser(transaction, user)
        await transaction.collection('submissions').doc(event.id).update({ data: { likedByTeacher: target } })
        return { ok: true, liked: target }
      })
    }
  }
  return fail('UNKNOWN_ACTION', '未知操作')
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = event && event.action
  try {
    if (!OPENID) return fail('NO_USER', '无法确认微信身份')
    // 注销允许 deleting/已删除用户恢复，仍由可信 OPENID 与明确确认保护。
    if (action === 'deleteAccount') return lifecycle.deleteAccount(event, null, OPENID)
    const user = await getUser(OPENID)
    if (!user) return fail('NO_USER', '用户不存在，请先完成登录')
    if (!['teacher', 'student'].includes(user.role)) return fail('BAD_ROLE', '用户身份无效')
    if (!isActive(user)) return fail('ACCOUNT_INACTIVE', '账号当前不可操作')
    if (TEACHER_ACTIONS.includes(action) && user.role !== 'teacher') return fail('FORBIDDEN', '仅老师可操作')
    if (STUDENT_ACTIONS.includes(action) && user.role !== 'student') return fail('FORBIDDEN', '仅学生可操作')
    if (action === 'registerUpload') {
      const allowed = user.role === 'teacher' ? ['videos', 'voices', 'tasks'] : ['checkins']
      if (!allowed.includes(event.prefix)) return fail('FORBIDDEN', '当前身份不能上传这类文件')
      return lifecycle.registerUpload(event, user, OPENID)
    }
    if (action === 'createUploadIntent') {
      const allowed = user.role === 'teacher' ? ['videos', 'voices', 'tasks'] : ['checkins']
      if (!allowed.includes(event.prefix)) return fail('FORBIDDEN', '当前身份不能上传这类文件')
      return lifecycle.createUploadIntent(event, user, OPENID)
    }
    if (action === 'deleteUploadedFile') return lifecycle.deleteUploadedFile(event, user, OPENID)

    const reader = Object.prototype.hasOwnProperty.call(READERS, action) ? READERS[action] : null
    if (reader) {
      const result = await reader(event, user, OPENID)
      return normalizeResult(result)
    }

    const result = await handleWrite(action, event, user, OPENID)
    return normalizeResult(result)
  } catch (e) {
    const code = SAFE_ERRORS.has(e.code) ? e.code : 'INTERNAL'
    const safeAction = Object.prototype.hasOwnProperty.call(READERS, action) || TEACHER_ACTIONS.includes(action) || STUDENT_ACTIONS.includes(action) ? action : 'unknown'
    await logError(safeAction, OPENID, code, String((e && (e.errCode ?? e.code)) || ''))
    return fail(code, code === 'INTERNAL' ? '服务暂时不可用，请稍后再试' : e.message)
  }
}
