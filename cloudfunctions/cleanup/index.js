'use strict'
// 部署前由 scripts/prepare-cloud.js 复制同一份已通过测试的实现。
const { createLifecycle } = require('./lifecycle')
const TRIGGER_NAME = 'lifecycleCleanup'

function createHandler({ db, cloud }) {
  const lifecycle = createLifecycle({ db, cloud })
  return async (event = {}) => {
    const wx = cloud.getWXContext() || {}
    // 不能信任客户端传入的 Type/SOURCE；调用源只读取 SDK 提供的上下文。
    if (wx.OPENID || wx.FROM_OPENID || event.OPENID || event.openid || event.userInfo && event.userInfo.openId) return { ok: false, code: 'FORBIDDEN', msg: '客户端不能调用清理入口' }
    const trusted = wx.SOURCE === 'wx_trigger' && event.Type === 'Timer' && event.TriggerName === TRIGGER_NAME
    return lifecycle.cleanup({
      dryRun: !trusted || process.env.CLEANUP_ENABLED !== 'true' || event.dryRun === true,
      triggerType: trusted ? 'Timer' : undefined,
      triggerName: trusted ? TRIGGER_NAME : undefined
    })
  }
}

let handler
exports.createHandler = createHandler
exports.main = async event => {
  if (!handler) {
    const cloud = require('wx-server-sdk')
    cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
    handler = createHandler({ db: cloud.database(), cloud })
  }
  return handler(event)
}
