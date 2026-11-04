const store = require('../../services/store.js')

Page({
  data: {
    needProfile: false,
    role: 'student',
    name: '',
    code: '',
    agreed: false,
    loading: false
  },

  onShow() {
    const s = store.getSession()
    if (s && s.role) {
      wx.switchTab({ url: '/pages/home/home' })
    }
  },

  async onLogin() {
    if (this.data.loading) return
    this.setData({ loading: true })
    try {
      const r = await store.login()
      if (!r.isNew && r.user.role) {
        this.enter(r.user)
      } else {
        this.openid = r.user.openid
        this.setData({ needProfile: true })
      }
    } catch (e) {
      console.error(e)
      const msg = e && e.code === 'NO_USER'
        ? '还没有登记身份，请填写资料'
        : (e && e.errMsg && e.errMsg.includes('network')
          ? '网络不太稳定，请稍后重试'
          : (e && e.message) || '登录失败，请稍后重试')
      wx.showToast({ title: msg.slice(0, 20), icon: 'none' })
    }
    this.setData({ loading: false })
  },

  pickRole(e) {
    this.setData({ role: e.currentTarget.dataset.r })
  },

  onName(e) {
    this.setData({ name: e.detail.value })
  },

  onCode(e) {
    this.setData({ code: e.detail.value })
  },

  // 查看《用户协议》《隐私政策》
  openDoc(e) {
    const type = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.type === 'privacy' ? 'privacy' : 'user'
    wx.navigateTo({ url: '/pages/agreement/agreement?type=' + type })
  },

  toggleAgree() {
    this.setData({ agreed: !this.data.agreed })
  },

  async finish() {
    const { role, name, code, loading } = this.data
    if (loading) return
    if (!name.trim()) {
      wx.showToast({ title: '请填写姓名', icon: 'none' })
      return
    }
    if (!code.trim()) {
      wx.showToast({ title: role === 'teacher' ? '请输入老师邀请码' : '请输入班级码', icon: 'none' })
      return
    }
    // 未成年人（学生含儿童）须获监护人同意；未勾选不允许提交登记。
    if (!this.data.agreed) {
      wx.showToast({ title: role === 'student' ? '请先勾选已获监护人同意' : '请先勾选同意协议', icon: 'none' })
      return
    }
    this.setData({ loading: true })
    try {
      await store.setRole(role, name.trim(), code.trim())
      this.enter({ openid: this.openid, role, name: name.trim() })
    } catch (e) {
      wx.showToast({ title: e.message || '登记失败', icon: 'none' })
    }
    this.setData({ loading: false })
  },

  enter(user) {
    store.setSession({ role: user.role, userId: user.openid, name: user.name })
    wx.switchTab({ url: '/pages/home/home' })
  }
})
