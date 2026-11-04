'use strict'
const { createHash, randomUUID } = require('node:crypto')

const DAY = 86400000
const PAGE = 100
// 当前工程的全部业务集合；uploads/deletionJobs 是登记和删除意图，不是内容引用。
const CONTENT_COLLECTIONS = ['users', 'videos', 'submissions', 'tasks', 'logs']
const TRIGGER_NAME = 'lifecycleCleanup'
const digest = value => createHash('sha256').update(value).digest('hex')
const ok = data => ({ ok: true, data })
const fail = (code, msg) => ({ ok: false, code, msg })
const timestamp = value => value === null || value === undefined || value === '' ? NaN : new Date(value).getTime()
const sameTime = (a, b) => Number.isFinite(timestamp(a)) && timestamp(a) === timestamp(b)

function createLifecycle({ db, cloud }) {
  const command = db.command
  const stamp = () => db.serverDate()
  const update = (collection, id, data) => db.collection(collection).doc(id).update({ data })

  async function all(collection) {
    const rows = []
    let cursor
    for (;;) {
      let query = db.collection(collection)
      // 用主键游标而非 skip，前页并发删除不会把后页引用挤出扫描范围。
      if (cursor !== undefined) query = query.where({ _id: command.gt(cursor) })
      const result = await query.orderBy('_id', 'asc').limit(PAGE).get()
      if (!Array.isArray(result.data)) throw new Error('无法确认完整引用')
      for (const row of result.data) {
        if (typeof row._id !== 'string' || cursor !== undefined && row._id <= cursor) throw new Error('引用分页未递增')
        cursor = row._id
        rows.push(row)
      }
      if (result.data.length < PAGE) return rows
    }
  }

  async function doc(collection, id, transaction = db) {
    try {
      return (await transaction.collection(collection).doc(id).get()).data || null
    } catch (err) {
      // 只把明确的不存在视为空，权限/网络失败不能当成不存在。
      const detail = String(err.code || '') + ' ' + String(err.errMsg || err.message || '')
      const denied = /permission|unauthori[sz]ed|forbidden|access.?denied|权限|无权/i.test(detail)
      const absent = /document.{0,40}(?:does not exist|not.?found|not.?exist)|\bdoes not exist\b|文档不存在/i.test(detail)
      if (!denied && (['DOCUMENT_NOT_FOUND', 'DATABASE_DOCUMENT_NOT_EXIST'].includes(err.code) || [-502001, -1].includes(Number(err.errCode ?? err.code)) && absent)) return null
      throw err
    }
  }

  function context() { return cloud.getWXContext() || {} }
  function authenticated(openid) {
    const wx = context()
    return typeof openid === 'string' && openid.length > 0 && wx.OPENID === openid
  }

  async function usersFor(openid) {
    return (await all('users')).filter(row => row._id === openid || row._openid === openid || row.openid === openid)
  }

  function cloudPath(fileID) {
    const env = context().ENV
    if (typeof env !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(env) || typeof fileID !== 'string') return null
    const match = /^cloud:\/\/([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_./-]+)$/.exec(fileID)
    if (!match || match[1] !== env) return null
    const segments = match[3].split('/')
    if (segments.some(part => !part || part === '.' || part === '..')) return null
    return segments
  }

  function ownedPath(fileID, prefix, identities) {
    const parts = cloudPath(fileID)
    return !!parts && parts.length >= 3 && parts[0] === prefix && identities.includes(parts[1]) && parts.slice(2).every(part => part !== '.' && part !== '..')
  }

  function filePaths(value, fileID, path = []) {
    if (value === fileID) return [path.join('.')]
    if (!value || typeof value !== 'object' || value instanceof Date) return []
    return Object.entries(value).flatMap(([key, child]) => filePaths(child, fileID, [...path, key]))
  }

  async function references(fileID, allowed = []) {
    try {
      const found = []
      for (const collection of CONTENT_COLLECTIONS) {
        for (const row of await all(collection)) {
          const exceptions = allowed.filter(item => item.collection === collection && item.id === row._id)
          for (const field of filePaths(row, fileID)) {
            if (!exceptions.some(item => item.fields === '*' || item.fields.includes(field))) found.push({ collection, id: row._id, field })
          }
        }
      }
      return { confirmed: true, found }
    } catch (_) {
      return { confirmed: false, found: [] }
    }
  }

  async function eraseFile(fileID) {
    const result = await cloud.deleteFile({ fileList: [fileID] })
    const row = result && Array.isArray(result.fileList) && result.fileList.find(item => item.fileID === fileID)
    // CloudBase 同一文件的重复删除成功（status=0）；其他/缺失结果均保留重试。
    if (!row || Number(row.status) !== 0) throw new Error('云文件删除失败，保留重试状态')
  }

  // 只释放本 worker 通过 token 持有的 claim；未执行物理删除必须恢复原状态，避免点评或附加被永久锁住。
  async function releaseClaim(collection, row, token, restore = {}) {
    if (!row || (row.videoCleanupToken !== token && row.workerToken !== token)) return false
    const data = { videoCleanupToken: command.remove(), videoCleanupAt: command.remove(), workerToken: command.remove(), workerAt: command.remove(), workerUntil: command.remove(), updatedAt: stamp() }
    for (const [key, value] of Object.entries(restore)) data[key] = value === undefined || value === null ? command.remove() : value
    await db.collection(collection).doc(row._id).update({ data })
    return true
  }

  async function createUploadIntent(event = {}, user, openid) {
    try {
      const current = await currentUser(openid)
      if (current.error) return current.error
      const { prefix, requestId } = event
      if (!['videos', 'checkins', 'voices', 'tasks'].includes(prefix)) return fail('BAD_FILE', '文件类型无效')
      if ((user.role === 'teacher' ? ['videos', 'voices', 'tasks'] : ['checkins']).includes(prefix) === false) return fail('FORBIDDEN', '当前身份不能上传这类文件')
      // 配置先行：存储桶未配置时不能让调用方误以为是参数错误。
      const env = context().ENV, bucket = String(process.env.CLOUD_STORAGE_BUCKET || '').trim()
      if (!/^[a-zA-Z0-9_-]+$/.test(env) || !/^[a-zA-Z0-9_-]+$/.test(bucket)) return fail('CONFIG_UNAVAILABLE', '上传配置未完成，请联系管理员')
      const requested = String(event.ext || event.extension || '').toLowerCase().replace(/^\./, '')
      const suffix = '.' + requested
      if (!/^\.[a-z0-9]{1,8}$/.test(suffix)) return fail('BAD_REQUEST', '文件扩展名无效')
      if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 128) return fail('BAD_REQUEST', '缺少或无效的请求标识')
      // 同一业务请求生成确定路径：重试用同一意图，不制造重复文件；不猜默认存储桶。
      const token = digest(JSON.stringify([openid, prefix, requestId, suffix]))
      const cloudPath = prefix + '/' + openid + '/' + token + suffix
      const fileID = 'cloud://' + env + '.' + bucket + '/' + cloudPath
      const id = digest(fileID)
      return await db.runTransaction(async transaction => {
        for (const row of current.rows) {
          const fresh = await doc('users', row._id, transaction)
          if (!fresh || fresh.status === 'deleting') return fail('ACCOUNT_DELETING', '账号正在注销，不能上传')
          if (!['student', 'teacher'].includes(fresh.role) || fresh.status && fresh.status !== 'active') return fail('ACCOUNT_INACTIVE', '账号状态或角色不可用')
        }
        const previous = await doc('uploads', id, transaction)
        if (previous) {
          if (previous.fileID !== fileID || previous.ownerId !== openid || previous.prefix !== prefix) return fail('FORBIDDEN', '上传意图归属不匹配')
          return ok({ id, cloudPath, fileID, upload: previous, duplicated: true })
        }
        const data = { fileID, ownerId: openid, prefix, cloudPath, status: 'pending', createdAt: stamp(), updatedAt: stamp() }
        await transaction.collection('uploads').doc(id).set({ data })
        return ok({ id, cloudPath, fileID, upload: { _id: id, ...data }, duplicated: false })
      })
    } catch (_) { return fail('INTERNAL', '创建上传意图失败，请重试') }
  }

  async function claim(collection, row, expected, data) {
    const condition = { _id: row._id }
    for (const [key, value] of Object.entries(expected)) condition[key] = value === undefined ? command.exists(false) : command.eq(value)
    const result = await db.collection(collection).where(condition).update({ data })
    return !!(result.stats && result.stats.updated === 1)
  }

  async function currentUser(openid) {
    if (!authenticated(openid)) return { error: fail('FORBIDDEN', '微信身份不匹配') }
    const rows = await usersFor(openid)
    if (!rows.length) return { error: fail('NO_USER', '用户不存在') }
    if (rows.some(row => row.status === 'deleting')) return { error: fail('ACCOUNT_DELETING', '账号正在注销，禁止新上传') }
    if (rows.some(row => !['student', 'teacher'].includes(row.role) || row.status && row.status !== 'active')) return { error: fail('ACCOUNT_INACTIVE', '账号状态或角色不可用') }
    return { rows }
  }

  async function registerUpload(event = {}, user, openid) {
    try {
      const current = await currentUser(openid)
      if (current.error) return current.error
      const { fileID, prefix } = event
      if (!['videos', 'checkins', 'voices', 'tasks'].includes(prefix) || !ownedPath(fileID, prefix, [openid])) return fail('BAD_FILE', '只允许当前环境本人个人路径的云文件')
      const id = digest(fileID)
      return await db.runTransaction(async transaction => {
        // 与注销状态/正常写入的事务共享用户文档读锁。
        for (const row of current.rows) {
          const fresh = await doc('users', row._id, transaction)
          if (!fresh || fresh.status === 'deleting') return fail('ACCOUNT_DELETING', '账号正在注销')
          if (!['student', 'teacher'].includes(fresh.role) || fresh.status && fresh.status !== 'active') return fail('ACCOUNT_INACTIVE', '账号状态或角色不可用')
        }
        const previous = await doc('uploads', id, transaction)
        if (previous) {
          if (previous.fileID !== fileID || previous.ownerId !== openid || previous.prefix !== prefix) return fail('FORBIDDEN', '文件登记归属不匹配')
          return ok({ id, upload: previous, duplicated: true })
        }
        const data = { fileID, ownerId: openid, prefix, status: 'pending', createdAt: stamp(), updatedAt: stamp() }
        await transaction.collection('uploads').doc(id).set({ data })
        return ok({ id, upload: { _id: id, ...data }, duplicated: false })
      })
    } catch (_) { return fail('INTERNAL', '上传登记失败，请重试') }
  }

  async function deleteUploadedFile(event = {}, user, openid) {
    try {
      if (!authenticated(openid)) return fail('FORBIDDEN', '微信身份不匹配')
      const row = typeof event.fileID === 'string' ? await doc('uploads', digest(event.fileID)) : null
      if (!row || row.ownerId !== openid || row.fileID !== event.fileID || !ownedPath(row.fileID, row.prefix, [openid])) return fail('FORBIDDEN', '不能删除未登记或非本人文件')
      if (row.status === 'deleted') return ok({ deleted: true, duplicated: true })
      const refs = await references(row.fileID)
      if (!refs.confirmed || refs.found.length) return ok({ skipped: true, reason: refs.confirmed ? 'referenced' : 'reference_unconfirmed' })
      if (!['pending', 'attached', 'deleting'].includes(row.status)) return fail('BAD_STATE', '文件状态无效')
      if (!await claim('uploads', row, { status: row.status, fileID: row.fileID, ownerId: row.ownerId }, { status: 'deleting', updatedAt: stamp() })) return ok({ skipped: true, reason: 'changed' })
      const recheck = await references(row.fileID)
      if (!recheck.confirmed || recheck.found.length) return ok({ skipped: true, reason: recheck.confirmed ? 'referenced' : 'reference_unconfirmed' })
      await eraseFile(row.fileID)
      await update('uploads', row._id, { status: 'deleted', updatedAt: stamp(), deletedAt: stamp() })
      return ok({ deleted: true })
    } catch (_) { return fail('DELETE_RETRY', '文件删除未完成，状态已保留，可重试') }
  }

  function declaredOwner(row, fields, ids) {
    const owners = fields.map(field => row[field]).filter(value => typeof value === 'string' && value)
    if (!owners.length) return null
    return owners.every(owner => ids.includes(owner))
  }

  function teacherVideo(row, ids) {
    const declared = declaredOwner(row, ['teacherId', 'ownerId', 'createdBy', '_openid'], ids)
    return declared === null ? ownedPath(row.fileID, 'videos', ids) : declared
  }

  function teacherVoice(row, ids) {
    const declared = declaredOwner(row, ['voiceOwnerId'], ids)
    return declared === null ? ownedPath(row.voiceFileID, 'voices', ids) : declared
  }

  function removeIdentity(value, ids) {
    if (typeof value === 'string') return ids.includes(value) ? '' : value
    if (Array.isArray(value)) return value.filter(item => !ids.includes(item)).map(item => removeIdentity(item, ids))
    if (!value || typeof value !== 'object' || value instanceof Date) return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, removeIdentity(item, ids)]))
  }

  async function buildAccountPlan(job) {
    const ids = job.identityIds
    const videos = await all('videos'), submissions = await all('submissions'), uploads = await all('uploads'), logs = await all('logs')
    const removed = logs.filter(row => row.openid === job.openid || ids.includes(row.userId)).map(row => ({ collection: 'logs', id: row._id }))
    if (job.role === 'student') for (const row of submissions) if (ids.includes(row.studentId)) removed.push({ collection: 'submissions', id: row._id })
    if (job.role === 'teacher') for (const row of videos) if (teacherVideo(row, ids)) removed.push({ collection: 'videos', id: row._id })
    const voiceRows = job.role === 'teacher' ? submissions.filter(row => row.voiceFileID && teacherVoice(row, ids)) : []
    const allowed = removed.map(item => ({ ...item, fields: '*' }))
    for (const row of voiceRows) allowed.push({ collection: 'submissions', id: row._id, fields: ['voiceFileID'] })
    const files = new Map((job.files || []).map(item => [item.fileID, item]))
    function add(fileID) {
      if (cloudPath(fileID) && !files.has(fileID)) files.set(fileID, { fileID, status: 'pending' })
    }
    for (const item of removed) {
      if (item.collection === 'logs') continue
      const row = (item.collection === 'videos' ? videos : submissions).find(record => record._id === item.id)
      add(row.fileID)
      if (item.collection === 'submissions' || teacherVoice(row, ids)) add(row.voiceFileID)
    }
    for (const row of voiceRows) add(row.voiceFileID)
    for (const row of uploads) if (ids.includes(row.ownerId) && row.status !== 'deleted' && ownedPath(row.fileID, row.prefix, ids)) add(row.fileID)
    return { removed, voiceRows: voiceRows.map(row => ({ id: row._id, fileID: row.voiceFileID })), allowed, files: [...files.values()] }
  }

  async function scrub(collection, row, ids) {
    const data = {}
    for (const field of ['watchedBy', 'likedBy', 'targetIds', 'createdBy', 'teacherId', 'ownerId', '_openid', 'openid', 'reviewedBy', 'voiceOwnerId', 'userId']) {
      if (row[field] !== undefined) {
        const cleaned = removeIdentity(row[field], ids)
        if (JSON.stringify(cleaned) !== JSON.stringify(row[field])) data[field] = cleaned
      }
    }
    if (data.teacherId === '') data.teacherName = ''
    if (data.createdBy === '' && row.createdByName !== undefined) data.createdByName = ''
    if (!Object.keys(data).length) return
    // 不用旧数组直接覆盖并发写；事务内重取并重算，仅去掉本人关联。
    await db.runTransaction(async transaction => {
      const fresh = await doc(collection, row._id, transaction)
      if (!fresh) return
      const changes = {}
      for (const field of Object.keys(data)) {
        if (field === 'teacherName' || field === 'createdByName') changes[field] = ''
        else if (fresh[field] !== undefined) changes[field] = removeIdentity(fresh[field], ids)
      }
      await transaction.collection(collection).doc(row._id).update({ data: changes })
    })
  }

  async function deleteAccount(event = {}, user, openid) {
    // 包含恢复和 completed 重试；未确认时连数据库都不访问。
    if (!event || event.confirm !== true) return fail('CONFIRM_REQUIRED', '请明确确认注销账号')
    let job, workerToken
    try {
      if (!authenticated(openid)) return fail('FORBIDDEN', '微信身份不匹配')
      const jobId = digest('account:' + openid)
      const candidates = await usersFor(openid)
      const token = randomUUID()
      const started = await db.runTransaction(async transaction => {
        const existing = await doc('deletionJobs', jobId, transaction)
        const users = []
        const ids = [...new Set([openid, ...candidates.map(row => row._id), ...(existing && existing.status !== 'completed' ? existing.userIds || [] : [])])]
        for (const id of ids) {
          const fresh = await doc('users', id, transaction)
          if (fresh && (fresh._id === openid || fresh._openid === openid || fresh.openid === openid)) users.push(fresh)
        }
        if (existing && existing.status === 'completed' && !users.length) return { completed: existing }
        const newCycle = !existing || existing.status === 'completed'
        if (newCycle && !users.length) return { error: fail('NO_USER', '用户不存在且无可恢复注销任务') }
        if (!newCycle && existing.openid !== openid) return { error: fail('FORBIDDEN', '注销任务身份不匹配') }
        if (!newCycle && existing.workerToken && Number.isFinite(existing.workerUntil) && Date.now() < existing.workerUntil) return { error: fail('DELETE_BUSY', '注销任务正在执行，请稍后重试') }
        const roles = [...new Set(users.map(row => row.role))]
        if (newCycle && (roles.length !== 1 || !['student', 'teacher'].includes(roles[0]))) return { error: fail('BAD_ROLE', '无法确认注销角色') }
        if (users.some(row => row.status && !['active', 'deleting'].includes(row.status))) return { error: fail('ACCOUNT_INACTIVE', '账号当前状态无法注销') }
        const data = newCycle
          ? { openid, identityIds: [...new Set([openid, ...users.map(row => row._id)])], userIds: users.map(row => row._id), role: roles[0], cycle: (existing && existing.cycle || 0) + 1, status: 'deleting', files: [], createdAt: stamp(), updatedAt: stamp() }
          : { ...existing, identityIds: [...new Set([...existing.identityIds, ...users.map(row => row._id)])], userIds: [...new Set([...existing.userIds, ...users.map(row => row._id)])], updatedAt: stamp() }
        data.workerToken = token
        data.workerAt = stamp()
        data.workerUntil = Date.now() + 10 * 60000
        for (const row of users) await transaction.collection('users').doc(row._id).update({ data: { status: 'deleting', deletingAt: stamp() } })
        // 新周期覆盖旧 completed；旧周期私密清单不会带入新周期。
        const { _id, ...stored } = data
        await transaction.collection('deletionJobs').doc(jobId).set({ data: stored })
        return { job: { _id: jobId, ...stored } }
      })
      if (started.error) return started.error
      if (started.completed) return ok({ deleted: true, jobId, duplicated: true, sharedFiles: started.completed.counters && started.completed.counters.sharedFiles || 0 })
      job = started.job
      workerToken = token
      const plan = await buildAccountPlan(job)
      job.files = plan.files
      await update('deletionJobs', job._id, { files: job.files, status: 'deleting', updatedAt: stamp() })
      let pending = false
      for (const item of job.files) {
        if (item.status === 'deleted') continue
        // shared 的上一次判断不永久缓存，恢复时必须重新核验。
        const refs = await references(item.fileID, plan.allowed)
        if (!refs.confirmed) { item.status = 'retry'; pending = true }
        else if (refs.found.length) item.status = 'shared'
        else {
          try {
            const registered = await doc('uploads', digest(item.fileID))
            if (registered && job.identityIds.includes(registered.ownerId)) {
              if (!await claim('uploads', registered, { fileID: item.fileID, ownerId: registered.ownerId, status: registered.status }, { status: 'deleting', updatedAt: stamp() })) throw new Error('登记状态变化')
            }
            const recheck = await references(item.fileID, plan.allowed)
            if (!recheck.confirmed) throw new Error('无法确认引用')
            if (recheck.found.length) item.status = 'shared'
            else { await eraseFile(item.fileID); item.status = 'deleted' }
          } catch (_) { item.status = 'retry'; pending = true }
        }
        await update('deletionJobs', job._id, { files: job.files, updatedAt: stamp() })
      }
      if (pending) return fail('DELETE_RETRY', '注销文件尚未完成，账号保持 deleting，可通过微信身份重试')
      for (const item of plan.removed) await db.collection(item.collection).doc(item.id).remove()
      for (const item of plan.voiceRows) {
        const row = await doc('submissions', item.id)
        if (row && row.voiceFileID === item.fileID) await claim('submissions', row, { voiceFileID: item.fileID }, { voiceFileID: '', voiceDuration: 0, voiceOwnerId: '', voiceDeletedAt: stamp() })
      }
      for (const collection of ['videos', 'submissions', 'tasks']) for (const row of await all(collection)) await scrub(collection, row, job.identityIds)
      for (const row of await all('uploads')) {
        if (job.identityIds.includes(row.ownerId)) await db.collection('uploads').doc(row._id).remove()
      }
      // 用户最后删除；任务不提前 completed，部分用户删除失败也能用 OPENID 恢复。
      for (const id of job.userIds) await db.collection('users').doc(id).remove()
      const counters = { deletedFiles: job.files.filter(item => item.status === 'deleted').length, sharedFiles: job.files.filter(item => item.status === 'shared').length }
      await db.runTransaction(async transaction => {
        const fresh = await doc('deletionJobs', job._id, transaction)
        if (!fresh || fresh.workerToken !== workerToken) throw new Error('注销任务执行权已变化')
        // 仅成功完成后全量替换为审计白名单，失败则保留恢复身份与私密清单。
        await transaction.collection('deletionJobs').doc(job._id).set({ data: { role: job.role, status: 'completed', cycle: job.cycle || 1, createdAt: job.createdAt, updatedAt: stamp(), completedAt: stamp(), counters } })
      })
      workerToken = null
      return ok({ deleted: true, jobId: job._id, sharedFiles: counters.sharedFiles })
    } catch (_) {
      return fail('DELETE_RETRY', '注销未完成，保留可重试状态')
    } finally {
      if (job && workerToken) {
        // 崩溃遗留的 claim 有租约；正常失败立即释放，让用户可重试。
        try { await claim('deletionJobs', job, { workerToken }, { workerToken: command.remove(), workerAt: command.remove(), workerUntil: command.remove() }) }
        catch (_) { /* 释放失败由过期租约恢复，不覆盖其他 worker。 */ }
      }
    }
  }

  function expiredVideo(row, now) {
    return row.status === 'read' && !!cloudPath(row.fileID) && Number.isFinite(timestamp(row.reviewedAt)) && now - timestamp(row.reviewedAt) >= 60 * DAY && row.videoStatus !== 'deleted'
  }

  async function cleanVideo(candidate, now, dryRun) {
    const row = await doc('submissions', candidate._id)
    if (!row || row.fileID !== candidate.fileID || !sameTime(row.reviewedAt, candidate.reviewedAt) || !expiredVideo(row, now)) return { skipped: true, reason: 'changed' }
    if (row.videoStatus === 'deleting' && row.videoCleanupToken && Number.isFinite(timestamp(row.videoCleanupAt)) && now - timestamp(row.videoCleanupAt) < 10 * 60000) return { skipped: true, reason: 'claimed' }
    const allowed = [{ collection: 'submissions', id: row._id, fields: ['fileID'] }]
    const refs = await references(row.fileID, allowed)
    if (!refs.confirmed || refs.found.length) return { skipped: true, reason: refs.confirmed ? 'referenced' : 'reference_unconfirmed' }
    if (dryRun) return { candidate: true, collection: 'submissions', id: row._id, fileID: row.fileID }
    const token = randomUUID()
    const restore = { fileID: row.fileID, status: row.status, reviewedAt: row.reviewedAt, videoStatus: row.videoStatus }
    const expected = { status: 'read', reviewedAt: row.reviewedAt, fileID: row.fileID, videoStatus: row.videoStatus, videoCleanupToken: row.videoCleanupToken }
    if (!await claim('submissions', row, expected, { videoStatus: 'deleting', videoCleanupToken: token, videoCleanupAt: stamp() })) return { skipped: true, reason: 'changed' }
    const fresh = await doc('submissions', row._id)
    if (!fresh || fresh.videoCleanupToken !== token || fresh.fileID !== row.fileID || !sameTime(fresh.reviewedAt, row.reviewedAt) || !expiredVideo(fresh, now)) {
      await releaseClaim('submissions', fresh, token, restore)
      return { skipped: true, reason: 'changed' }
    }
    const recheck = await references(row.fileID, allowed)
    if (!recheck.confirmed || recheck.found.length) {
      await releaseClaim('submissions', fresh, token, restore)
      return { skipped: true, reason: recheck.confirmed ? 'referenced' : 'reference_unconfirmed' }
    }
    try {
      await eraseFile(row.fileID)
      const done = await claim('submissions', fresh, { status: 'read', reviewedAt: row.reviewedAt, fileID: row.fileID, videoCleanupToken: token }, { fileID: '', videoStatus: 'deleted', videoDeletedAt: stamp(), videoCleanupToken: command.remove() })
      return done ? { deleted: true, collection: 'submissions', id: row._id } : { skipped: true, reason: 'changed_after_delete' }
    } catch (_) {
      await releaseClaim('submissions', fresh, token, restore)
      return { retry: true, collection: 'submissions', id: row._id }
    }
  }

  async function cleanUpload(candidate, now, dryRun) {
    const row = await doc('uploads', candidate._id)
    if (!row || row.fileID !== candidate.fileID || row.ownerId !== candidate.ownerId || !sameTime(row.createdAt, candidate.createdAt) || !['pending', 'attached', 'deleting'].includes(row.status) || now - timestamp(row.createdAt) <= 72 * 3600000 || !Number.isFinite(timestamp(row.createdAt)) || row._id !== digest(row.fileID) || !ownedPath(row.fileID, row.prefix, [row.ownerId])) return { skipped: true, reason: 'changed_or_unowned' }
    const refs = await references(row.fileID)
    if (!refs.confirmed || refs.found.length) return { skipped: true, reason: refs.confirmed ? 'referenced' : 'reference_unconfirmed' }
    if (dryRun) return { candidate: true, collection: 'uploads', id: row._id, fileID: row.fileID }
    const token = randomUUID()
    const restore = { status: row.status }
    if (!await claim('uploads', row, { status: row.status, fileID: row.fileID, ownerId: row.ownerId, createdAt: row.createdAt }, { status: 'deleting', videoCleanupToken: token, videoCleanupAt: stamp(), updatedAt: stamp() })) return { skipped: true, reason: 'changed' }
    const fresh = await doc('uploads', row._id)
    if (!fresh || fresh.videoCleanupToken !== token || fresh.fileID !== row.fileID || fresh.ownerId !== row.ownerId) {
      await releaseClaim('uploads', fresh, token, restore)
      return { skipped: true, reason: 'changed' }
    }
    const recheck = await references(row.fileID)
    if (!recheck.confirmed || recheck.found.length) {
      await releaseClaim('uploads', fresh, token, restore)
      return { skipped: true, reason: recheck.confirmed ? 'referenced' : 'reference_unconfirmed' }
    }
    try {
      await eraseFile(row.fileID)
      await update('uploads', row._id, { status: 'deleted', videoCleanupToken: command.remove(), videoCleanupAt: command.remove(), deletedAt: stamp(), updatedAt: stamp() })
      return { deleted: true, collection: 'uploads', id: row._id }
    } catch (_) {
      await releaseClaim('uploads', fresh, token, restore)
      return { retry: true, collection: 'uploads', id: row._id }
    }
  }

  async function cleanup({ dryRun = true, now = Date.now(), triggerType, triggerName } = {}) {
    const wx = context()
    if (typeof dryRun !== 'boolean') return fail('BAD_REQUEST', 'dryRun 必须为布尔值')
    if (dryRun !== true && (process.env.CLEANUP_ENABLED !== 'true' || wx.SOURCE !== 'wx_trigger' || wx.OPENID || wx.FROM_OPENID || triggerType !== 'Timer' || triggerName !== TRIGGER_NAME)) return fail('CLEANUP_DISABLED', '执行清理需显式开启且来自可信定时器，无微信用户身份')
    if (!Number.isFinite(now)) return fail('BAD_REQUEST', '清理时间无效')
    try {
      const submissions = await all('submissions'), uploads = await all('uploads'), results = []
      for (const row of submissions) if (expiredVideo(row, now)) results.push(await cleanVideo(row, now, dryRun))
      for (const row of uploads) if (['pending', 'attached', 'deleting'].includes(row.status) && now - timestamp(row.createdAt) > 72 * 3600000) results.push(await cleanUpload(row, now, dryRun))
      return ok({ dryRun: dryRun === true, candidates: results.filter(item => item.candidate).length, deleted: results.filter(item => item.deleted).length, skipped: results.filter(item => item.skipped).length, retry: results.filter(item => item.retry).length, results })
    } catch (_) { return fail('REFERENCE_UNCONFIRMED', '无法完整查询，未继续清理') }
  }

  return { registerUpload, deleteUploadedFile, deleteAccount, cleanup, createUploadIntent }
}

module.exports = { createLifecycle }
