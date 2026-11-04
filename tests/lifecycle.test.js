'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const lifecyclePath = path.join(__dirname, '../cloudfunctions/api/lifecycle.js')
const createLifecycle = fs.existsSync(lifecyclePath) ? require(lifecyclePath).createLifecycle : () => ({})
const DAY = 86400000
const NOW = Date.UTC(2026, 9, 13)
const file = (prefix, owner, name = 'one.mp4') => `cloud://test-env.bucket/${prefix}/${owner}/${name}`
const hash = value => createHash('sha256').update(value).digest('hex')
const clone = value => structuredClone(value)

// 自包含 CloudBase 最小替身，不安装 SDK，不共享其他 agent 的 fixture。
function fixture(seed = {}, context = {}) {
  const tables = Object.fromEntries(['users', 'videos', 'submissions', 'tasks', 'logs', 'uploads', 'deletionJobs'].map(name => [name, new Map((seed[name] || []).map(row => [row._id, clone(row)]))]))
  const deleted = [], writes = []
  const hooks = { failFile: false, failScan: '', beforeDoc: null, beforeClaim: null, failUpdate: null, onDelete: null, beforeQuery: null, failRemove: null, beforeTransaction: null, docError: null, afterClaim: null, failClaim: null, failSet: null, deleteResult: null }
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const match = (row, condition) => Object.entries(condition).every(([key, expected]) => expected && expected.op === 'gt' ? row[key] > expected.value : expected && expected.op === 'exists' ? Object.hasOwn(row, key) === expected.value : expected && expected.op === 'eq' ? equal(row[key], expected.value) : equal(row[key], expected))
  const apply = (row, data) => {
    for (const [key, value] of Object.entries(data)) {
      if (value && value.op === 'remove') delete row[key]
      else row[key] = clone(value)
    }
  }
  function collection(name) {
    if (!tables[name]) throw new Error('未知集合')
    function query(condition = {}, offset = 0, limit = 100) {
      return {
        where: next => query({ ...condition, ...next }, offset, limit),
        skip: next => query(condition, next, limit),
        limit: next => query(condition, offset, next),
        orderBy: () => query(condition, offset, limit),
        async get() {
          if (hooks.beforeQuery) hooks.beforeQuery(name, offset)
          if (hooks.failScan === name) throw new Error('引用查询失败')
          const rows = [...tables[name].values()].sort((a, b) => a._id.localeCompare(b._id)).filter(row => match(row, condition))
          return { data: clone(rows.slice(offset, offset + limit)) }
        },
        async update({ data }) {
          if (hooks.failClaim && hooks.failClaim(name, condition, data)) throw new Error('模拟条件更新失败')
          if (hooks.beforeClaim) { const hook = hooks.beforeClaim; hooks.beforeClaim = null; hook(name, condition) }
          let updated = 0
          for (const row of tables[name].values()) if (match(row, condition)) { apply(row, data); updated++ }
          writes.push({ name, data: clone(data), updated })
          return { stats: { updated } }
        },
        doc(id) {
          return {
            async get() {
              if (hooks.beforeDoc) hooks.beforeDoc(name, id)
              const row = tables[name].get(id)
              const error = hooks.docError && hooks.docError(name, id, row)
              if (error) throw error
              return { data: row ? clone(row) : null }
            },
            async set({ data }) { tables[name].set(id, { ...clone(data), _id: id }); writes.push({ name, id, set: true }); return {} },
            async update({ data }) { if (hooks.failUpdate && hooks.failUpdate(name, id, data)) throw new Error('模拟进度写入失败'); const row = tables[name].get(id); if (!row) return { stats: { updated: 0 } }; apply(row, data); writes.push({ name, id, data: clone(data) }); return { stats: { updated: 1 } } },
            async remove() { if (hooks.failRemove && hooks.failRemove(name, id)) throw new Error('模拟记录删除失败'); const removed = tables[name].delete(id); writes.push({ name, id, removed }); return { stats: { removed: Number(removed) } } }
          }
        }
      }
    }
    return query()
  }
  let queue = Promise.resolve()
  const db = {
    collection, command: { gt: value => ({ op: 'gt', value }), eq: value => ({ op: 'eq', value }), exists: value => ({ op: 'exists', value }), remove: () => ({ op: 'remove' }) },
    serverDate: () => new Date(NOW),
    runTransaction(callback) {
      const result = queue.then(async () => {
        if (hooks.beforeTransaction) { const hook = hooks.beforeTransaction; hooks.beforeTransaction = null; hook() }
        const snapshot = Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, clone(rows)]))
        try { return await callback({ collection }) }
        catch (error) { for (const name of Object.keys(tables)) tables[name] = snapshot[name]; throw error }
      })
      queue = result.catch(() => {}); return result
    }
  }
  const ctx = { ENV: 'test-env', ...context }
  const cloud = {
    getWXContext: () => ctx,
    async deleteFile({ fileList }) {
      assert.equal(fileList.length, 1)
      if (hooks.onDelete) hooks.onDelete(fileList[0])
      if (hooks.failFile) return { fileList: [{ fileID: fileList[0], status: -1, errMsg: '删除失败' }] }
      deleted.push(...fileList)
      return { fileList: fileList.map(fileID => ({ fileID, status: 0 })) }
    }
  }
  return { db, cloud, ctx, tables, deleted, writes, hooks, api: createLifecycle({ db, cloud }), row: (name, id) => tables[name].get(id) }
}
function studentSeed(extra = {}) { return { users: [{ _id: 's', role: 'student', status: 'active' }], ...extra } }
async function executeCleanup(f, options = {}) {
  const previous = process.env.CLEANUP_ENABLED
  process.env.CLEANUP_ENABLED = 'true'
  f.ctx.SOURCE = 'wx_trigger'
  try { return await f.api.cleanup({ dryRun: false, now: NOW, triggerType: 'Timer', triggerName: 'lifecycleCleanup', ...options }) }
  finally { if (previous === undefined) delete process.env.CLEANUP_ENABLED; else process.env.CLEANUP_ENABLED = previous }
}
const sub = (id, age, extra = {}) => ({ _id: id, studentId: 's', fileID: file('checkins', 's', id + '.mp4'), status: 'read', reviewedAt: new Date(NOW - age), textComment: '保留文字', voiceFileID: file('voices', 't'), ...extra })

test('导出注入式生命周期接口', () => {
  const f = fixture()
  for (const method of ['registerUpload', 'deleteUploadedFile', 'deleteAccount', 'cleanup']) assert.equal(typeof f.api[method], 'function')
})
test('登记使用当前微信身份、sha256 主键和服务器时间，重复不重置', async () => {
  const f = fixture(studentSeed(), { OPENID: 's' }), fileID = file('checkins', 's')
  const event = { fileID, prefix: 'checkins', createdAt: '伪造时间', ownerId: 'other' }
  assert.equal((await f.api.registerUpload(event, { _id: 's' }, 's')).ok, true)
  const id = hash(fileID), before = clone(f.row('uploads', id))
  assert.equal(before.ownerId, 's'); assert.equal(before.status, 'pending'); assert.deepEqual(before.createdAt, new Date(NOW))
  assert.equal((await f.api.registerUpload(event, { _id: 's' }, 's')).ok, true)
  assert.deepEqual(f.row('uploads', id), before)
})
test('并发登记只有一个创建时间，不覆写 attached', async () => {
  const fileID = file('checkins', 's'), id = hash(fileID)
  const f = fixture(studentSeed({ uploads: [{ _id: id, fileID, prefix: 'checkins', ownerId: 's', status: 'attached', createdAt: new Date(1), referenceCollection: 'submissions', referenceId: 'a' }] }), { OPENID: 's' })
  const results = await Promise.all([1, 2].map(() => f.api.registerUpload({ fileID, prefix: 'checkins' }, { _id: 's' }, 's')))
  assert.ok(results.every(r => r.ok)); assert.equal(f.row('uploads', id).createdAt.getTime(), 1); assert.equal(f.row('uploads', id).status, 'attached')
})
test('拒绝异人、异环境、contains 绕过、编码和目录穿越文件', async () => {
  const f = fixture(studentSeed(), { OPENID: 's' })
  const bad = [file('checkins', 'other'), 'cloud://test-env-evil.bucket/checkins/s/a.mp4', 'cloud://other.bucket/checkins/s/a.mp4', 'cloud://test-env.bucket/x/checkins/s/a.mp4', 'cloud://test-env.bucket/checkins/s/../other/a.mp4', 'cloud://test-env.bucket/checkins/s/%2e%2e/a.mp4', 'cloud://test-env.bucket/checkins/s/a.mp4?x', 'cloud://test-env.bucket/checkins/s//a.mp4']
  for (const fileID of bad) assert.equal((await f.api.registerUpload({ fileID, prefix: 'checkins' }, { _id: 's' }, 's')).ok, false, fileID)
  assert.equal((await f.api.registerUpload({ fileID: file('checkins', 's'), prefix: 'checkins' }, { _id: 's' }, 'other')).ok, false)
  assert.equal(f.writes.length, 0)
})
test('登记查数据库用户，deleting 和伪造 user 不允许上传', async () => {
  const f = fixture(studentSeed({ users: [{ _id: 's', role: 'student', status: 'deleting' }] }), { OPENID: 's' })
  assert.equal((await f.api.registerUpload({ fileID: file('checkins', 's'), prefix: 'checkins' }, { _id: 's', status: 'active' }, 's')).ok, false)
  assert.equal(f.writes.length, 0)
})
test('已引用的上传删除返回 skip，跨集合语音引用受保护', async () => {
  const fileID = file('checkins', 's'), id = hash(fileID)
  for (const collection of ['videos', 'submissions', 'tasks', 'users', 'logs']) {
    const f = fixture(studentSeed({ [collection]: [{ _id: collection === 'users' ? 's' : 'r', role: 'student', nested: { voiceFileID: fileID } }], uploads: [{ _id: id, fileID, ownerId: 's', prefix: 'checkins', status: 'pending', createdAt: new Date(1) }] }), { OPENID: 's' })
    const result = await f.api.deleteUploadedFile({ fileID }, { _id: 's' }, 's')
    assert.equal(result.ok, true); assert.equal(result.data.skipped, true); assert.deepEqual(f.deleted, [])
  }
})
test('引用查询失败不得删除，异人也不得删除', async () => {
  const fileID = file('checkins', 's'), id = hash(fileID)
  const f = fixture(studentSeed({ uploads: [{ _id: id, fileID, ownerId: 's', prefix: 'checkins', status: 'pending' }] }), { OPENID: 's' })
  f.hooks.failScan = 'logs'
  assert.equal((await f.api.deleteUploadedFile({ fileID }, { _id: 's' }, 's')).data.skipped, true)
  assert.equal((await f.api.deleteUploadedFile({ fileID: file('checkins', 'other') }, { _id: 's' }, 's')).ok, false)
  assert.equal(f.deleted.length, 0)
})
test('上传删除失败保留 deleting 状态可幂等重试', async () => {
  const fileID = file('checkins', 's'), id = hash(fileID)
  const f = fixture(studentSeed({ uploads: [{ _id: id, fileID, ownerId: 's', prefix: 'checkins', status: 'pending' }] }), { OPENID: 's' })
  f.hooks.failFile = true
  assert.equal((await f.api.deleteUploadedFile({ fileID }, { _id: 's' }, 's')).ok, false)
  assert.equal(f.row('uploads', id).status, 'deleting')
  f.hooks.failFile = false
  assert.equal((await f.api.deleteUploadedFile({ fileID }, { _id: 's' }, 's')).ok, true)
  assert.equal(f.row('uploads', id).status, 'deleted')
  assert.equal((await f.api.deleteUploadedFile({ fileID }, { _id: 's' }, 's')).ok, true); assert.equal(f.deleted.length, 1)
})
test('清理默认 dry-run 不写，关闭时禁止真正执行', async () => {
  const f = fixture({ submissions: [sub('old', 60 * DAY)] })
  assert.equal((await f.api.cleanup({ now: NOW })).ok, true)
  assert.equal(f.deleted.length, 0); assert.equal(f.writes.length, 0)
  const previous = process.env.CLEANUP_ENABLED; delete process.env.CLEANUP_ENABLED
  try { assert.equal((await f.api.cleanup({ dryRun: false, now: NOW })).ok, false) }
  finally { if (previous !== undefined) process.env.CLEANUP_ENABLED = previous }
  assert.equal(f.writes.length, 0)
})
test('60 天含边界，只清 read 视频，保留文字语音与点评状态', async () => {
  const f = fixture({ submissions: [sub('boundary', 60 * DAY), sub('recent', 60 * DAY - 1), sub('unread', 90 * DAY, { status: 'unread' }), sub('newReview', DAY), sub('noReview', 90 * DAY, { reviewedAt: null })] })
  assert.equal((await executeCleanup(f)).ok, true)
  assert.deepEqual(f.deleted, [file('checkins', 's', 'boundary.mp4')])
  const kept = f.row('submissions', 'boundary')
  assert.equal(kept.fileID, ''); assert.equal(kept.status, 'read'); assert.equal(kept.videoStatus, 'deleted'); assert.ok(kept.videoDeletedAt); assert.equal(kept.textComment, '保留文字'); assert.equal(kept.voiceFileID, file('voices', 't'))
})
test('72 小时孤儿严格超过边界，pending/attached 可删，已引用和归属不明保留', async () => {
  const records = ['old', 'boundary', 'attached', 'referenced', 'foreign', 'unknown'].map((id, i) => {
    const fileID = file('voices', id === 'foreign' ? 'other' : 's', id + '.aac')
    return { _id: hash(fileID), fileID, ownerId: id === 'unknown' ? '' : 's', prefix: 'voices', status: id === 'attached' ? 'attached' : 'pending', createdAt: new Date(NOW - 72 * 3600000 - (id === 'boundary' ? 0 : 1)) }
  })
  const f = fixture({ uploads: records, videos: [{ _id: 'v', voiceFileID: records[3].fileID }] })
  assert.equal((await executeCleanup(f)).ok, true)
  assert.deepEqual(new Set(f.deleted), new Set([records[0].fileID, records[2].fileID]))
  assert.equal(f.row('uploads', records[1]._id).status, 'pending')
})
test('60 天视频被其他视频/语音引用或扫描失败必须跳过', async () => {
  for (const failScan of ['', 'tasks']) {
    const f = fixture({ submissions: [sub('old', 60 * DAY)], videos: [{ _id: 'v', voiceFileID: file('checkins', 's', 'old.mp4') }] })
    f.hooks.failScan = failScan
    await executeCleanup(f)
    assert.equal(f.deleted.length, 0); assert.ok(f.row('submissions', 'old').fileID)
  }
})
test('清理前重取文档，reviewedAt/fileID 变化即跳过', async () => {
  for (const field of ['reviewedAt', 'fileID']) {
    const f = fixture({ submissions: [sub('old', 60 * DAY)] })
    f.hooks.beforeDoc = (name, id) => { if (name === 'submissions' && id === 'old') f.row(name, id)[field] = field === 'fileID' ? file('checkins', 's', 'new.mp4') : new Date(NOW) }
    await executeCleanup(f); assert.equal(f.deleted.length, 0)
  }
})
test('条件 claim 阻止并发点评覆盖，删除失败下次仍可恢复', async () => {
  const f = fixture({ submissions: [sub('old', 60 * DAY)] })
  f.hooks.beforeClaim = name => { if (name === 'submissions') f.row(name, 'old').reviewedAt = new Date(NOW) }
  await executeCleanup(f); assert.equal(f.deleted.length, 0)
  const retry = fixture({ submissions: [sub('old', 60 * DAY)] })
  retry.hooks.failFile = true; await executeCleanup(retry)
  // 删除失败即释放 claim：文件保留、状态恢复，下一轮清理可重新开始。
  assert.ok(retry.row('submissions', 'old').fileID); assert.ok(!retry.row('submissions', 'old').videoStatus); assert.ok(!retry.row('submissions', 'old').videoCleanupToken)
  retry.hooks.failFile = false; await executeCleanup(retry)
  assert.equal(retry.row('submissions', 'old').videoStatus, 'deleted'); assert.equal(retry.deleted.length, 1)
})
test('学生注销仅删本人新旧 users 和 submissions，移除本人身份但保留其他人', async () => {
  const f = fixture({ users: [{ _id: 's', role: 'student' }, { _id: 'legacy', _openid: 's', role: 'student' }, { _id: 'other', role: 'student' }], submissions: [sub('mine', DAY), sub('other', DAY, { studentId: 'other', fileID: file('checkins', 'other'), voiceFileID: '' })], videos: [{ _id: 'v', teacherId: 't', watchedBy: ['s', 'legacy', 'other'], likedBy: ['s', 'other'], targetIds: ['s', 'other'] }], logs: [{ _id: 'l', openid: 's', userId: 'legacy', relatedIds: ['s', 'other'] }] }, { OPENID: 's' })
  const result = await f.api.deleteAccount({ confirm: true }, { _id: 's', role: 'student' }, 's')
  assert.equal(result.ok, true); assert.equal(f.row('users', 's'), undefined); assert.equal(f.row('users', 'legacy'), undefined); assert.ok(f.row('users', 'other'))
  assert.equal(f.row('submissions', 'mine'), undefined); assert.ok(f.row('submissions', 'other'))
  assert.deepEqual(f.row('videos', 'v').watchedBy, ['other']); assert.deepEqual(f.row('videos', 'v').likedBy, ['other']); assert.deepEqual(f.row('videos', 'v').targetIds, ['other'])
  assert.equal(f.row('logs', 'l'), undefined); assert.equal(f.deleted.length, 2)
})
test('老师注销仅删可确认归属教学视频和本人语音，保留学生与任务文字', async () => {
  const ownVoice = file('voices', 't'), foreignVoice = file('voices', 'other'), unknown = 'cloud://test-env.bucket/voices/historical.aac'
  const f = fixture({ users: [{ _id: 't', role: 'teacher' }, { _id: 'other', role: 'teacher' }], videos: [{ _id: 'own', teacherId: 't', fileID: 'cloud://test-env.bucket/videos/historical.mp4' }, { _id: 'foreign', teacherId: 'other', fileID: file('videos', 'other') }, { _id: 'unknown', fileID: 'cloud://test-env.bucket/videos/unowned.mp4' }], tasks: [{ _id: 'task', createdBy: 't', title: '共享任务', targetIds: ['s'] }], submissions: [sub('path', DAY, { reviewedBy: 't', voiceFileID: ownVoice }), sub('owner', DAY, { reviewedBy: 't', voiceOwnerId: 't', voiceFileID: unknown }), sub('foreign', DAY, { reviewedBy: 't', voiceOwnerId: 'other', voiceFileID: foreignVoice }), sub('unknown', DAY, { reviewedBy: 't', voiceFileID: 'cloud://test-env.bucket/voices/unknown.aac' })] }, { OPENID: 't' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, { _id: 't', role: 'teacher' }, 't')).ok, true)
  assert.equal(f.row('videos', 'own'), undefined); assert.ok(f.row('videos', 'foreign')); assert.ok(f.row('videos', 'unknown'))
  assert.equal(f.row('tasks', 'task').title, '共享任务'); assert.ok(!f.row('tasks', 'task').createdBy)
  for (const id of ['path', 'owner', 'foreign', 'unknown']) { const row = f.row('submissions', id); assert.equal(row.textComment, '保留文字'); assert.ok(!row.reviewedBy); assert.ok(row.fileID) }
  assert.equal(f.row('submissions', 'path').voiceFileID, ''); assert.equal(f.row('submissions', 'owner').voiceFileID, '')
  assert.equal(f.row('submissions', 'foreign').voiceFileID, foreignVoice); assert.ok(f.row('submissions', 'unknown').voiceFileID)
  assert.deepEqual(new Set(f.deleted), new Set(['cloud://test-env.bucket/videos/historical.mp4', ownVoice, unknown]))
})
test('老师文件被其他老师引用不得物理删除，显式异人归属优先于路径', async () => {
  const shared = file('videos', 't'), voice = file('voices', 't')
  const f = fixture({ users: [{ _id: 't', role: 'teacher' }], videos: [{ _id: 'mine', teacherId: 't', fileID: shared }, { _id: 'other', teacherId: 'other', fileID: shared }, { _id: 'conflict', teacherId: 'other', fileID: file('videos', 't', 'conflict.mp4') }], submissions: [sub('s', DAY, { voiceOwnerId: 'other', voiceFileID: voice })] }, { OPENID: 't' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, { _id: 't' }, 't')).ok, true)
  assert.deepEqual(f.deleted, []); assert.ok(f.row('videos', 'other')); assert.ok(f.row('videos', 'conflict')); assert.equal(f.row('submissions', 's').voiceFileID, voice)
})
test('注销失败先 deleting，任务通过 OPENID 恢复且删用户在文件成功之后', async () => {
  const f = fixture(studentSeed({ submissions: [sub('mine', DAY)] }), { OPENID: 's' })
  f.hooks.failFile = true
  const first = await f.api.deleteAccount({ confirm: true }, { _id: 's' }, 's')
  assert.equal(first.ok, false); assert.equal(f.row('users', 's').status, 'deleting'); assert.ok(f.row('submissions', 'mine')); assert.equal(f.tables.deletionJobs.size, 1)
  f.hooks.failFile = false
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
  assert.equal(f.row('users', 's'), undefined)
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true); assert.equal(f.deleted.length, 2)
})
test('旧主键独立注销及伪造他人注销身份受保护', async () => {
  const f = fixture({ users: [{ _id: 'legacy', _openid: 's', role: 'student' }, { _id: 'other', role: 'teacher' }], submissions: [sub('mine', DAY, { studentId: 'legacy' })] }, { OPENID: 's' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, { _id: 'other', role: 'teacher' }, 'other')).ok, false)
  assert.equal((await f.api.deleteAccount({ confirm: true }, { _id: 'other', role: 'teacher' }, 's')).ok, true)
  assert.equal(f.row('users', 'legacy'), undefined); assert.ok(f.row('users', 'other')); assert.equal(f.row('submissions', 'mine'), undefined)
})
test('分页期间前页记录被删除仍不遗漏后面的文件引用', async () => {
  const f = fixture({ submissions: [sub('old', 60 * DAY)], videos: Array.from({ length: 101 }, (_, i) => ({ _id: String(i).padStart(4, '0'), fileID: i === 100 ? file('checkins', 's', 'old.mp4') : '' })) })
  f.hooks.beforeQuery = (name, offset) => { if (name === 'videos' && offset === 0) f.tables.videos.set('0000', { _id: '0000', fileID: '' }); if (name === 'videos' && offset === 100) f.tables.videos.delete('0000') }
  await executeCleanup(f); assert.equal(f.deleted.length, 0)
})
test('全量分页引用核验不会遗漏第 101 条之后引用', async () => {
  const f = fixture({ submissions: [sub('old', 60 * DAY)], videos: Array.from({ length: 205 }, (_, i) => ({ _id: String(i).padStart(4, '0'), fileID: i === 204 ? file('checkins', 's', 'old.mp4') : '' })) })
  await executeCleanup(f); assert.equal(f.deleted.length, 0)
})

test('并发注销任务只由一个 worker 删文件，其余保持可重试', async () => {
  const f = fixture(studentSeed({ submissions: [sub('mine', DAY)] }), { OPENID: 's' })
  const results = await Promise.all([1, 2].map(() => f.api.deleteAccount({ confirm: true }, null, 's')))
  assert.ok(results.some(result => result.ok)); assert.equal(f.deleted.length, 2); assert.equal([...f.tables.deletionJobs.values()][0].status, 'completed')
})
test('语音来自其他老师时 reviewedBy 不是其归属依据，旧路径不自动删', async () => {
  const unknown = 'cloud://test-env.bucket/voices/history.aac'
  const f = fixture({ users: [{ _id: 't', role: 'teacher' }], submissions: [sub('old', DAY, { voiceFileID: unknown, reviewedBy: 't' })] }, { OPENID: 't' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 't')).ok, true); assert.equal(f.row('submissions', 'old').voiceFileID, unknown); assert.ok(!f.deleted.includes(unknown))
})
test('新登记并发创建只写一次，同名但不同 owner 不允许覆写', async () => {
  const fileID = file('checkins', 's'), f = fixture(studentSeed(), { OPENID: 's' })
  await Promise.all([1, 2].map(() => f.api.registerUpload({ fileID, prefix: 'checkins' }, null, 's')))
  assert.equal(f.writes.filter(item => item.name === 'uploads' && item.set).length, 1)
  f.row('uploads', hash(fileID)).ownerId = 'other'
  assert.equal((await f.api.registerUpload({ fileID, prefix: 'checkins' }, null, 's')).ok, false)
})
test('注销必须先标本人登记文件 deleting，删除失败后不能被重新 attached', async () => {
  const fileID = file('checkins', 's', 'mine.mp4'), id = hash(fileID)
  const f = fixture(studentSeed({ submissions: [sub('mine', DAY)], uploads: [{ _id: id, fileID, prefix: 'checkins', ownerId: 's', status: 'attached', createdAt: new Date(1) }] }), { OPENID: 's' })
  f.hooks.onDelete = deletingFile => { if (deletingFile === fileID) assert.equal(f.row('uploads', id).status, 'deleting') }
  f.hooks.failFile = true; assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, false); assert.equal(f.row('uploads', id).status, 'deleting')
})
test('无效角色/disabled 用户不得登记新文件', async () => {
  for (const extra of [{ role: 'unknown' }, { status: 'disabled' }]) {
    const f = fixture(studentSeed({ users: [{ _id: 's', role: 'student', status: 'active', ...extra }] }), { OPENID: 's' })
    assert.equal((await f.api.registerUpload({ fileID: file('checkins', 's'), prefix: 'checkins' }, null, 's')).ok, false); assert.equal(f.writes.length, 0)
  }
})
test('注销引用扫描失败保持 deleting 与所有记录，恢复后才删用户', async () => {
  const f = fixture(studentSeed({ submissions: [sub('mine', DAY)] }), { OPENID: 's' })
  f.hooks.failScan = 'logs'
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, false); assert.equal(f.row('users', 's').status, 'deleting'); assert.ok(f.row('submissions', 'mine')); assert.equal(f.deleted.length, 0)
  f.hooks.failScan = ''; assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
})
test('活跃视频 claim 不得被后来的定时任务夺取，过期 claim 可恢复', async () => {
  for (const age of [0, 11 * 60000]) {
    const f = fixture({ submissions: [sub('old', 60 * DAY, { videoStatus: 'deleting', videoCleanupToken: 'live-worker', videoCleanupAt: new Date(NOW - age) })] })
    await executeCleanup(f); assert.equal(f.deleted.length, age === 0 ? 0 : 1)
  }
})
test('老师教学记录内明确属于别人的语音不能删除', async () => {
  const voiceFileID = file('voices', 'other')
  const f = fixture({ users: [{ _id: 't', role: 'teacher' }], videos: [{ _id: 'mine', teacherId: 't', fileID: file('videos', 't'), voiceOwnerId: 'other', voiceFileID }] }, { OPENID: 't' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 't')).ok, true)
  assert.ok(!f.deleted.includes(voiceFileID))
})
test('上传同一引用已 attached 后注销失败依旧可重试，不能清空他人 owner', async () => {
  const fileID = file('checkins', 's', 'mine.mp4')
  const f = fixture(studentSeed({ submissions: [sub('mine', DAY)], uploads: [{ _id: hash(fileID), ownerId: 's', fileID, prefix: 'checkins', status: 'attached', createdAt: new Date(1) }, { _id: hash(file('checkins', 'other')), ownerId: 'other', fileID: file('checkins', 'other'), prefix: 'checkins', status: 'attached' }] }), { OPENID: 's' })
  f.hooks.failFile = true; assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, false)
  assert.equal(f.row('uploads', hash(fileID)).ownerId, 's')
  f.hooks.failFile = false; assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
  assert.equal(f.row('uploads', hash(fileID)), undefined); assert.equal(f.row('uploads', hash(file('checkins', 'other'))).ownerId, 'other')
})
test('cleanup 核心拒绝伪造 timer 类型、带用户身份和非布尔 dryRun', async () => {
  const f = fixture({ submissions: [sub('old', 60 * DAY)] })
  const previous = process.env.CLEANUP_ENABLED; process.env.CLEANUP_ENABLED = 'true'; f.ctx.SOURCE = 'wx_trigger'
  try {
    assert.equal((await f.api.cleanup({ dryRun: false, now: NOW, triggerType: 'HTTP', triggerName: 'lifecycleCleanup' })).ok, false)
    assert.equal((await f.api.cleanup({ dryRun: 'false', now: NOW, triggerType: 'Timer', triggerName: 'lifecycleCleanup' })).ok, false)
    f.ctx.OPENID = 's'; assert.equal((await f.api.cleanup({ dryRun: false, now: NOW, triggerType: 'Timer', triggerName: 'lifecycleCleanup' })).ok, false)
    assert.equal(f.deleted.length, 0)
  } finally { if (previous === undefined) delete process.env.CLEANUP_ENABLED; else process.env.CLEANUP_ENABLED = previous }
})
test('首次 claim 原子检查字段不存在，并发任务不得抢占新 claim', async () => {
  const f = fixture({ submissions: [sub('old', 60 * DAY)] })
  f.hooks.beforeClaim = name => {
    if (name === 'submissions') { const row = f.row(name, 'old'); row.videoStatus = 'deleting'; row.videoCleanupToken = 'other-worker'; row.videoCleanupAt = new Date(NOW) }
  }
  await executeCleanup(f); assert.equal(f.deleted.length, 0); assert.equal(f.row('submissions', 'old').videoCleanupToken, 'other-worker')
})
test('注销进度写入失败后保留清单，重复云删除允许幂等恢复', async () => {
  const f = fixture(studentSeed({ submissions: [sub('mine', DAY)] }), { OPENID: 's' })
  let failed = false
  f.hooks.failUpdate = (name, id, data) => {
    if (!failed && name === 'deletionJobs' && data.files && data.files.some(item => item.status === 'deleted')) { failed = true; return true }
    return false
  }
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, false)
  f.hooks.failUpdate = null
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
  // SDK 的重复删除仍允许；文件状态必须留存，不能先删记录而丢掉重试清单。
  assert.ok(f.deleted.length >= 2); assert.equal([...f.tables.deletionJobs.values()][0].status, 'completed')
})
test('注销删除任务自身的历史文件引用保护，业务删除只排除具体文件字段', async () => {
  const fileID = file('checkins', 's', 'mine.mp4')
  const f = fixture(studentSeed({ submissions: [sub('mine', DAY)], tasks: [{ _id: 'shared', attachment: fileID }] }), { OPENID: 's' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
  assert.ok(!f.deleted.includes(fileID)); assert.ok(f.row('tasks', 'shared').attachment)
})
test('注销开始、恢复及 completed 重试必须严格确认，未确认零读取零副作用', async () => {
  const jobId = hash('account:s')
  for (const status of [null, 'deleting', 'completed']) {
    for (const event of [undefined, null, {}, { confirm: false }, { confirm: 'true' }, { confirm: 1 }]) {
      const seed = studentSeed({ deletionJobs: status ? [{ _id: jobId, openid: 's', userIds: ['s'], identityIds: ['s'], role: 'student', status, files: [] }] : [] })
      const f = fixture(seed, { OPENID: 's' }), before = clone(f.tables)
      f.hooks.beforeQuery = () => { throw new Error('未确认不得读取数据库') }
      f.hooks.beforeDoc = () => { throw new Error('未确认不得读取文档') }
      const result = await f.api.deleteAccount(event, null, 's')
      assert.equal(result.code, 'CONFIRM_REQUIRED'); assert.deepEqual(f.tables, before); assert.equal(f.writes.length, 0); assert.equal(f.deleted.length, 0)
    }
  }
})
test('完成注销任务只保留哈希主键、角色状态、计数与时间', async () => {
  const f = fixture(studentSeed({ submissions: [sub('private-sub', DAY)] }), { OPENID: 's' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
  const job = f.row('deletionJobs', hash('account:s'))
  for (const field of ['openid', 'userIds', 'identityIds', 'files', 'workerToken', 'workerAt', 'workerUntil']) assert.ok(!Object.hasOwn(job, field), field)
  assert.deepEqual(Object.keys(job).filter(key => !['_id', 'role', 'status', 'cycle', 'createdAt', 'updatedAt', 'completedAt', 'counters'].includes(key)), [])
  assert.equal(job.status, 'completed'); assert.equal(job.counters.deletedFiles, 2); assert.equal(job.counters.sharedFiles, 0)
  assert.ok(!JSON.stringify(job).includes('cloud://')); assert.ok(!JSON.stringify(job).includes('private-sub'))
  const writes = f.writes.length
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).data.duplicated, true); assert.equal(f.writes.length, writes)
})
test('同 OPENID 重新登记后启动新周期，不能由旧 completed 阻挡或复用旧 files', async () => {
  const f = fixture(studentSeed({ submissions: [sub('first', DAY)] }), { OPENID: 's' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
  f.tables.users.set('legacy-new', { _id: 'legacy-new', _openid: 's', role: 'teacher', status: 'active' })
  f.tables.videos.set('new-video', { _id: 'new-video', teacherId: 's', fileID: file('videos', 's', 'second.mp4') })
  const before = clone(f.tables), writes = f.writes.length
  assert.equal((await f.api.deleteAccount({ confirm: 'true' }, null, 's')).code, 'CONFIRM_REQUIRED'); assert.deepEqual(f.tables, before); assert.equal(f.writes.length, writes)
  const results = await Promise.all([1, 2].map(() => f.api.deleteAccount({ confirm: true }, null, 's')))
  assert.ok(results.some(result => result.ok)); assert.equal(f.row('users', 'legacy-new'), undefined); assert.equal(f.row('videos', 'new-video'), undefined)
  assert.equal(f.deleted.length, 3); const job = f.row('deletionJobs', hash('account:s')); assert.equal(job.cycle, 2); assert.equal(job.role, 'teacher'); assert.equal(job.counters.deletedFiles, 1); assert.ok(!Object.hasOwn(job, 'openid'))
})
test('事务内重读新周期 users：用户消失或角色不可确认时零写，不使用过时角色', async () => {
  for (const change of ['missing', 'invalid', 'teacher']) {
    const f = fixture(studentSeed(), { OPENID: 's' })
    f.hooks.beforeTransaction = () => { if (change === 'missing') f.tables.users.delete('s'); else f.row('users', 's').role = change === 'invalid' ? 'unknown' : 'teacher' }
    const result = await f.api.deleteAccount({ confirm: true }, { _id: 's', role: 'student' }, 's')
    if (change === 'teacher') { assert.equal(result.ok, true); assert.equal(f.row('deletionJobs', hash('account:s')).role, 'teacher') }
    else { assert.equal(result.ok, false); assert.equal(f.writes.length, 0); assert.equal(f.tables.deletionJobs.size, 0) }
  }
})
test('注销移除本人 uploads 全记录，包括共享、deleted 与未知路径，保留他人记录及共享文件', async () => {
  const shared = file('checkins', 's', 'shared.mp4'), own = file('checkins', 's', 'own.mp4'), unknown = 'cloud://test-env.bucket/checkins/history.mp4'
  const rows = [shared, own, unknown].map((fileID, i) => ({ _id: hash(fileID), fileID, ownerId: 's', prefix: 'checkins', status: i === 1 ? 'deleted' : 'attached' }))
  const foreign = { _id: hash(file('voices', 'other')), fileID: file('voices', 'other'), prefix: 'voices', ownerId: 'other', status: 'pending' }
  const f = fixture(studentSeed({ uploads: [...rows, foreign], videos: [{ _id: 'shared', teacherId: 't', fileID: shared }] }), { OPENID: 's' })
  const result = await f.api.deleteAccount({ confirm: true }, null, 's')
  assert.equal(result.ok, true); assert.equal(result.data.sharedFiles, 1); assert.equal(f.tables.uploads.size, 1); assert.deepEqual(f.row('uploads', foreign._id), foreign)
  assert.equal(f.deleted.length, 0); assert.equal(f.row('videos', 'shared').fileID, shared); assert.equal(f.row('deletionJobs', hash('account:s')).counters.sharedFiles, 1)
})
test('精确关联日志直接删除，正文含身份/部分匹配/他人日志不误删', async () => {
  const logs = [{ _id: 'own-openid', openid: 's', message: '完整异常' }, { _id: 'own-user', userId: 'legacy' }, { _id: 'other', openid: 'other', userId: 'other', message: 's', nested: { openid: 's' } }, { _id: 'substring', openid: 's-extra', userId: 'legacy-extra' }, { _id: 'unknown', relatedIds: ['s'], message: 's' }, { _id: 'other-openid', openid: 'legacy', userId: 'other' }]
  const f = fixture({ users: [{ _id: 'legacy', _openid: 's', role: 'student' }], logs }, { OPENID: 's' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
  assert.equal(f.row('logs', 'own-openid'), undefined); assert.equal(f.row('logs', 'own-user'), undefined)
  for (const row of logs.slice(2)) assert.deepEqual(f.row('logs', row._id), row)
})
test('uploads/logs/users 删除失败保留任务身份和文件清单，经确认恢复才清敏感字段', async () => {
  for (const collection of ['uploads', 'logs', 'users']) {
    const fileID = file('checkins', 's', 'mine.mp4')
    const f = fixture(studentSeed({ submissions: [sub('mine', DAY)], uploads: [{ _id: hash(fileID), fileID, prefix: 'checkins', ownerId: 's', status: 'attached' }], logs: [{ _id: 'l', openid: 's' }] }), { OPENID: 's' })
    f.hooks.failRemove = name => name === collection
    assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, false)
    const job = f.row('deletionJobs', hash('account:s')); assert.equal(job.status, 'deleting'); assert.equal(job.openid, 's'); assert.ok(job.files.length); assert.deepEqual(job.userIds, ['s'])
    const before = clone(f.tables), writes = f.writes.length
    assert.equal((await f.api.deleteAccount({}, null, 's')).code, 'CONFIRM_REQUIRED'); assert.deepEqual(f.tables, before); assert.equal(f.writes.length, writes)
    f.hooks.failRemove = null; assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
    assert.equal(f.tables.users.size, 0); assert.equal(f.tables.uploads.size, 0); assert.equal(f.tables.logs.size, 0); assert.equal(f.deleted.length, 2); assert.ok(!Object.hasOwn(f.row('deletionJobs', hash('account:s')), 'files'))
  }
})
test('新周期事务内状态不可用时不覆盖旧 completed，不产生注销写入', async () => {
  const jobId = hash('account:s'), completed = { _id: jobId, role: 'student', status: 'completed', cycle: 1, counters: { deletedFiles: 0, sharedFiles: 0 }, createdAt: new Date(1), completedAt: new Date(2) }
  const f = fixture(studentSeed({ deletionJobs: [completed] }), { OPENID: 's' })
  f.hooks.beforeTransaction = () => { f.row('users', 's').status = 'disabled' }
  const result = await f.api.deleteAccount({ confirm: true }, null, 's')
  assert.equal(result.ok, false); assert.equal(f.writes.length, 0); assert.deepEqual(f.row('deletionJobs', jobId), completed); assert.equal(f.deleted.length, 0)
})
test('前周期删除后重新登记同一文件路径不能沿用前周期 deleted 状态', async () => {
  const f = fixture(studentSeed({ submissions: [sub('same', DAY)] }), { OPENID: 's' })
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true)
  f.tables.users.set('s', { _id: 's', role: 'student', status: 'active' }); f.tables.submissions.set('same', sub('same', DAY))
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true); assert.equal(f.deleted.length, 4); assert.equal(f.row('deletionJobs', hash('account:s')).cycle, 2)
})
test('恢复阶段精确关联日志删除失败不得清理任务，文件进度仍保留', async () => {
  const f = fixture(studentSeed({ logs: [{ _id: 'owned', openid: 's' }], submissions: [sub('mine', DAY)] }), { OPENID: 's' })
  f.hooks.failFile = true; assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, false)
  f.hooks.failFile = false; f.hooks.failRemove = name => name === 'logs'
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, false); assert.equal(f.row('users', 's').status, 'deleting'); assert.equal(f.row('deletionJobs', hash('account:s')).status, 'deleting')
  f.hooks.failRemove = null; assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true); assert.equal(f.deleted.length, 2)
})
test('完成任务保存失败仍可用 OPENID 恢复，不重复删除已成功文件', async () => {
  const f = fixture(studentSeed({ submissions: [sub('mine', DAY)] }), { OPENID: 's' })
  const original = f.db.runTransaction
  f.db.runTransaction = callback => original(async transaction => {
    const collection = transaction.collection
    return callback({ collection(name) { const query = collection(name), originalDoc = query.doc; return { ...query, doc(id) { const ref = originalDoc(id), originalSet = ref.set; return { ...ref, async set({ data }) { if (name === 'deletionJobs' && data.status === 'completed') throw new Error('完成写入失败'); return originalSet({ data }) } } } } } })
  })
  assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, false)
  const job = f.row('deletionJobs', hash('account:s')); assert.equal(job.openid, 's'); assert.equal(job.status, 'deleting'); assert.equal(f.row('users', 's'), undefined)
  f.db.runTransaction = original; assert.equal((await f.api.deleteAccount({ confirm: true }, null, 's')).ok, true); assert.equal(f.deleted.length, 2); assert.ok(!Object.hasOwn(f.row('deletionJobs', hash('account:s')), 'openid'))
})
test('SDK 明确文档不存在 -502001/-1 可登记，权限错误绝不能被当作不存在覆盖', async () => {
  for (const code of [-502001, -1]) {
    for (const message of ['document does not exist', 'does not exist']) {
      const f = fixture(studentSeed(), { OPENID: 's' })
      f.hooks.docError = (name, id, row) => !row ? Object.assign(new Error(message), { errCode: code, errMsg: message }) : null
      assert.equal((await f.api.registerUpload({ fileID: file('checkins', 's'), prefix: 'checkins' }, null, 's')).ok, true)
    }
  }
  for (const error of [Object.assign(new Error('permission denied'), { errCode: -502001, errMsg: 'permission denied' }), Object.assign(new Error('permission denied, document not found'), { code: 'PERMISSION_DENIED', errCode: -1, errMsg: 'permission denied, document not found' })]) {
    const f = fixture(studentSeed(), { OPENID: 's' })
    f.hooks.docError = name => name === 'uploads' ? error : null
    assert.equal((await f.api.registerUpload({ fileID: file('checkins', 's'), prefix: 'checkins' }, null, 's')).ok, false); assert.equal(f.writes.length, 0)
  }
})

test('本地准备脚本测试失败阻止复制、测试通过只复制本地模块', () => {
  const script = path.join(__dirname, '../scripts/prepare-cloud.js')
  const source = fs.readFileSync(script, 'utf8'), module = { exports: {} }, copies = []
  const content = Buffer.from('已测试代码')
  vm.runInNewContext(source, { module, exports: module.exports, __dirname: path.dirname(script), process, console, require: name => {
    if (name === 'node:fs') return { statSync: () => ({ isDirectory: () => true }), readFileSync: () => content, copyFileSync: (a, b) => copies.push([a, b]) }
    if (name === 'node:path') return path
    if (name === 'node:child_process') return { spawnSync: () => ({ status: 0 }) }
    throw new Error(name)
  } })
  assert.throws(() => module.exports.prepareCloud({ testRunner: () => ({ status: 1 }) }), /测试失败/)
  assert.equal(copies.length, 0)
  assert.equal(module.exports.prepareCloud().deploymentEnabled, false); assert.equal(copies.length, 1); assert.ok(copies[0][1].endsWith(path.join('cleanup', 'lifecycle.js')))
})
test('触发配置与 SDK 版本符合已核验格式', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../cloudfunctions/cleanup/config.json')))
  assert.deepEqual(config.triggers, [{ name: 'lifecycleCleanup', type: 'timer', config: '0 0 3 * * * *' }])
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../cloudfunctions/cleanup/package.json')))
  assert.equal(pkg.dependencies['wx-server-sdk'], '~2.6.3')
})

test('独立 cleanup 包本地依赖、可信 timer 门禁以及禁止客户端伪装', async () => {
  const entry = path.join(__dirname, '../cloudfunctions/cleanup/index.js')
  assert.ok(fs.existsSync(entry), '缺少独立 cleanup 入口')
  const source = fs.readFileSync(entry, 'utf8')
  assert.ok(!source.includes("../api/"))
  const f = fixture({ submissions: [sub('old', 60 * DAY)] })
  const module = { exports: {} }
  vm.runInNewContext(source, { module, exports: module.exports, require: name => { if (name === './lifecycle') return { createLifecycle }; throw new Error('测试禁止加载 SDK：' + name) }, process, console })
  assert.equal(typeof module.exports.createHandler, 'function')
  const handler = module.exports.createHandler({ db: f.db, cloud: f.cloud })
  const previous = process.env.CLEANUP_ENABLED; process.env.CLEANUP_ENABLED = 'true'
  try {
    f.ctx.SOURCE = 'wx_client'; f.ctx.OPENID = 's'
    assert.equal((await handler({ Type: 'Timer', TriggerName: 'lifecycleCleanup', dryRun: false })).ok, false)
    f.ctx.SOURCE = 'wx_trigger'; delete f.ctx.OPENID
    assert.equal((await handler({ Type: 'Timer', TriggerName: 'lifecycleCleanup', OPENID: 's' })).ok, false)
    assert.equal((await handler({ Type: 'HTTP', dryRun: false })).ok, true); assert.equal(f.deleted.length, 0)
    assert.equal((await handler({ Type: 'Timer', TriggerName: 'wrong' })).ok, true); assert.equal(f.deleted.length, 0)
    assert.equal((await handler({ Type: 'Timer', TriggerName: 'lifecycleCleanup' })).ok, true); assert.equal(f.deleted.length, 1)
  } finally { if (previous === undefined) delete process.env.CLEANUP_ENABLED; else process.env.CLEANUP_ENABLED = previous }
})
