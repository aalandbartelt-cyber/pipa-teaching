// 身份云函数：微信可信身份与首次角色登记。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const crypto = require('crypto')
const deletionJobId = openid => crypto.createHash('sha256').update('account:' + openid).digest('hex')
const TEACHER_CODE = String(process.env.TEACHER_CODE || '').trim().toUpperCase()
const STUDENT_CODE = String(process.env.STUDENT_CODE || '').trim().toUpperCase()

function fail(code, msg) { return { ok: false, code, msg } }

async function logError(action, openid, code, detail, cause) {
  try {
    await db.collection('logs').add({ data: {
      action, openid: String(openid || ''),
      code: String(code || 'INTERNAL'),
      // detail 只记错误码；cause 记 SDK 原始异常文案（不含用户输入正文），便于定位。
      detail: String(detail || '').slice(0, 60),
      cause: String(cause || '').slice(0, 200),
      message: '身份服务操作失败', createdAt: db.serverDate()
    } })
  } catch (_) { console.error('身份服务错误日志写入失败') }
}

// 主键直读只是快速命中：任何失败（文档不存在、旧格式、瞬时错误）都回退到 _openid 查询，不能因此阻断登录。
async function getUser(openid) {
  if (!openid) return null
  try {
    const result = await db.collection('users').doc(openid).get()
    if (result && result.data) return result.data
  } catch (_) { /* 回退到 _openid 查询 */ }
  const result = await db.collection('users').where({ _openid: openid }).limit(1).get()
  return (result.data && result.data[0]) || null
}

async function getDeletionJob(openid, database = db) {
  try { return (await database.collection('deletionJobs').doc(deletionJobId(openid)).get()).data || null }
  catch (error) {
    const detail = [error.code, error.errCode, error.errMsg || error.message].filter(Boolean).join(' ')
    if (/permission|unauthori[sz]ed|forbidden|access.?denied|权限|无权/i.test(detail)) throw error
    // 文档/集合不存在一律按“没有注销任务”处理。主键是 64 位哈希，不能限制错误文案里的字符距离（2026-10-14 实机故障回归）。
    if (['DOCUMENT_NOT_FOUND', 'DATABASE_DOCUMENT_NOT_EXIST'].includes(error.code)) return null
    if (/does not exist|not.?found|not.?exist|不存在|COLLECTION_NOT_EXIST|-50200[0-9]/i.test(detail)) return null
    throw error
  }
}

function ensureRegistrationAllowed(job) {
  if (job && job.status !== 'completed') throw Object.assign(new Error('账号注销尚未完成，请先恢复注销流程'), { code: 'ACCOUNT_DELETING' })
}

async function checkName(name, openid) {
  let result
  try {
    result = await cloud.openapi.security.msgSecCheck({ openid, scene: 1, version: 2, content: name })
  } catch (_) {
    throw Object.assign(new Error('姓名检测暂不可用，请保留输入后重试'), { code: 'CONTENT_CHECK_UNAVAILABLE' })
  }
  const suggest = result && result.result && result.result.suggest
  const sdkCode = result && (result.errCode ?? result.errcode)
  if (sdkCode !== undefined && Number(sdkCode) !== 0) throw Object.assign(new Error('姓名检测暂不可用，请保留输入后重试'), { code: 'CONTENT_CHECK_UNAVAILABLE' })
  if (suggest === 'pass') return
  if (suggest === 'risky') throw Object.assign(new Error('姓名未通过内容检测'), { code: 'CONTENT_REJECTED' })
  if (suggest === 'review') throw Object.assign(new Error('姓名检测待确认，请稍后重试'), { code: 'CONTENT_CHECK_RETRY' })
  throw Object.assign(new Error('姓名检测暂不可用，请保留输入后重试'), { code: 'CONTENT_CHECK_UNAVAILABLE' })
}

exports.main = async (event = {}) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action
  try {
    if (!OPENID) return fail('NO_USER', '无法确认微信身份')
    if (action === 'login') {
      const user = await getUser(OPENID)
      let job = null
      try { job = await getDeletionJob(OPENID) }
      catch (error) {
        // 注销状态读取失败不阻断登录：写入拦截与登记入口另有严格校验。
        await logError('login', OPENID, 'ACCOUNT_STATUS_UNKNOWN', String((error && (error.errCode ?? error.code)) || ''), (error && (error.errMsg || error.message)) || '')
      }
      if (job && job.status !== 'completed') return { ok: true, data: { isNew: false, user: {
        openid: OPENID, role: job.role || (user && user.role) || '', name: user && user.name || '', status: 'deleting'
      } } }
      if (user) return { ok: true, data: { isNew: false, user: {
        openid: OPENID, role: user.role, name: user.name, status: user.status || 'active'
      } } }
      return { ok: true, data: { isNew: true, user: { openid: OPENID, role: '', name: '' } } }
    }
    if (action !== 'setRole') return fail('UNKNOWN_ACTION', '未知操作')
    const role = event.role
    const name = typeof event.name === 'string' ? event.name.trim().slice(0, 20) : ''
    const code = typeof event.code === 'string' ? event.code.trim().toUpperCase() : ''
    if (!['teacher', 'student'].includes(role)) return fail('BAD_ROLE', '身份不合法')
    if (!name) return fail('BAD_NAME', '姓名不能为空')
    ensureRegistrationAllowed(await getDeletionJob(OPENID))
    const existing = await getUser(OPENID)
    if (existing && existing.status && existing.status !== 'active') return fail('ACCOUNT_INACTIVE', '账号当前不可登记')
    if (existing && existing.role) return fail('ROLE_SET', '身份已确定，不能重复登记')
    const configured = role === 'teacher' ? TEACHER_CODE : STUDENT_CODE
    if (!configured) return fail('CONFIG_UNAVAILABLE', '身份登记配置暂不可用，请联系管理员')
    if (code !== configured) return fail('BAD_CODE', role === 'teacher' ? '老师邀请码不正确' : '班级码不正确，请向老师索取')
    await checkName(name, OPENID)
    await db.runTransaction(async transaction => {
      ensureRegistrationAllowed(await getDeletionJob(OPENID, transaction))
      const id = existing ? existing._id : OPENID
      let current
      try { current = (await transaction.collection('users').doc(id).get()).data }
      catch (error) {
        if (!/not.?found|not.?exist|不存在/i.test(String(error.code || '') + ' ' + String(error.errMsg || error.message || ''))) throw error
      }
      if (current && current.status && current.status !== 'active') throw Object.assign(new Error('账号当前不可登记'), { code: 'ACCOUNT_INACTIVE' })
      if (current && current.role) throw Object.assign(new Error('身份已确定，不能重复登记'), { code: 'ROLE_SET' })
      if (existing) await transaction.collection('users').doc(id).update({ data: { role, name, status: 'active', updatedAt: db.serverDate() } })
      else await transaction.collection('users').add({ data: { _id: OPENID, role, name, status: 'active', createdAt: db.serverDate() } })
    })
    return { ok: true }
  } catch (error) {
    const safeCodes = ['CONTENT_REJECTED', 'CONTENT_CHECK_RETRY', 'CONTENT_CHECK_UNAVAILABLE', 'ACCOUNT_INACTIVE', 'ACCOUNT_DELETING', 'ROLE_SET']
    const code = safeCodes.includes(error.code) ? error.code : 'INTERNAL'
    await logError(['login', 'setRole'].includes(action) ? action : 'unknown', OPENID, code, String((error && (error.errCode ?? error.code)) || ''), (error && (error.errMsg || error.message)) || '')
    return fail(code, code === 'INTERNAL' ? '身份服务暂时不可用，请稍后再试' : error.message)
  }
}
