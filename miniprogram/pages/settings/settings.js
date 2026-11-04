const store = require('../../services/store.js')

Page({
  data: { role: '', name: '', deleting: false, error: '' },

  onShow() {
    const session = store.getSession()
    if (!session) {
      wx.reLaunch({ url: '/pages/login/login' })
      return
    }
    this.setData({ role: session.role, name: session.name || '' })
  },

  // 查看《用户协议》《隐私政策》
  openDoc(e) {
    const type = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.type === 'privacy' ? 'privacy' : 'user'
    wx.navigateTo({ url: '/pages/agreement/agreement?type=' + type })
  },

  confirmDeletion(title, content) {
    return new Promise((resolve, reject) => {
      wx.showModal({ title, content, confirmText: '继续注销', confirmColor: '#8C3B2E', success: res => resolve(res.confirm), fail: reject })
    })
  },

  async deleteAccount() {
    if (this.data.deleting) return
    const session = store.getSession()
    if (!session) return
    const sessionKey = JSON.stringify(session)
    const isCurrent = () => !this.unloaded && JSON.stringify(store.getSession()) === sessionKey
    this.setData({ deleting: true, error: '' })
    try {
      if (!await this.confirmDeletion('确认注销账号', '注销不可恢复。成功后无法恢复账号及本次删除的数据。仅退出登录请返回首页。是否继续？')) return
      const scope = session.role === 'teacher'
        ? '将删除本人老师身份，以及可确认归属本人的教学视频和语音；任务文字去除本人身份后保留，不删除学生作业。注销不可恢复，确认删除？'
        : '将删除本人账号、作业、关联文件，以及观看和点赞痕迹。注销不可恢复，确认删除？'
      if (!await this.confirmDeletion('再次确认删除范围', scope)) return
      if (!isCurrent()) return
      const result = await store.deleteAccount({ confirm: true })
      if (!isCurrent()) return
      if (!result || result.ok === false) throw new Error((result && (result.message || result.msg)) || '注销未完成，请重试')
      if (result.deleting || result.status === 'deleting') throw new Error('删除进行中，请稍后重试；当前会话保留')
      store.clearSession()
      wx.reLaunch({ url: '/pages/login/login' })
    } catch (e) {
      if (!isCurrent()) return
      const error = (e && (e.message || e.errMsg)) || '注销失败，当前会话保留，请重试'
      this.setData({ error })
      wx.showToast({ title: error, icon: 'none' })
    } finally {
      if (!this.unloaded) this.setData({ deleting: false })
    }
  },

  onUnload() { this.unloaded = true }
})
