const store = require('../../services/store.js')

// 我的提交记录：列出本人全部打卡提交，点进可看本次提交详情与老师点评。
Page({
  data: {
    loading: true,
    error: '',
    records: []
  },

  async onShow() {
    const session = store.getSession()
    if (!session) {
      wx.reLaunch({ url: '/pages/login/login' })
      return
    }
    if (session.role !== 'student') {
      // 本页只服务学生查看自己的提交。
      wx.navigateBack()
      return
    }
    this.session = session
    await this.load()
  },

  async load() {
    const request = this.loadRequest = (this.loadRequest || 0) + 1
    const sessionKey = JSON.stringify(this.session)
    const isCurrent = () => request === this.loadRequest && !this.unloaded && JSON.stringify(store.getSession()) === sessionKey
    this.setData({ loading: true, error: '' })
    try {
      const [rows, tasks] = await Promise.all([store.listSubmissions(), store.listTasks()])
      if (!isCurrent()) return
      const titles = {}
      tasks.forEach(task => { titles[task.id] = task.title })
      this.setData({
        loading: false,
        records: rows.map(row => Object.assign({}, row, { taskTitle: titles[row.taskId] || '' }))
      })
    } catch (e) {
      if (!isCurrent()) return
      const error = (e && (e.message || e.errMsg)) || '提交记录加载失败，请重试'
      this.setData({ loading: false, error })
      wx.showToast({ title: error, icon: 'none' })
    }
  },

  goDetail(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (id) wx.navigateTo({ url: '/pages/submission-detail/submission-detail?id=' + id })
  },

  onHide() {
    this.loadRequest = (this.loadRequest || 0) + 1
  },

  onUnload() {
    this.unloaded = true
    this.onHide()
  }
})
