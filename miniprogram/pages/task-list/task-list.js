const store = require('../../services/store.js')

// 全部作业列表（学生端）：点击作业查看详情，详情里再进入提交页面。
Page({
  data: {
    role: '',
    loading: true,
    error: '',
    tasks: [],
    detailTask: null
  },

  async onShow() {
    const session = store.getSession()
    if (!session) {
      wx.reLaunch({ url: '/pages/login/login' })
      return
    }
    if (session.role !== 'student') {
      // 本页只服务学生提交作业，老师误入直接返回。
      wx.navigateBack()
      return
    }
    this.session = session
    this.setData({ role: session.role })
    await this.load()
  },

  async load() {
    const request = this.loadRequest = (this.loadRequest || 0) + 1
    const sessionKey = JSON.stringify(this.session)
    const isCurrent = () => request === this.loadRequest && !this.unloaded && JSON.stringify(store.getSession()) === sessionKey
    this.setData({ loading: true, error: '' })
    try {
      const [tasks, counts] = await Promise.all([store.listTasks(), store.taskSubmitCounts()])
      if (!isCurrent()) return
      const today = store.today()
      this.setData({
        loading: false,
        tasks: tasks.map(task => Object.assign({}, task, {
          myCount: counts[task.id] || 0,
          isCurrent: store.isTaskCurrent(task, today)
        }))
      })
    } catch (e) {
      if (!isCurrent()) return
      const error = (e && (e.message || e.errMsg)) || '作业列表加载失败，请重试'
      this.setData({ loading: false, error })
      wx.showToast({ title: error, icon: 'none' })
    }
  },

  openTaskDetail(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    const task = (this.data.tasks || []).find(t => t.id === id)
    if (!task) return
    this.setData({ detailTask: task })
  },

  closeTaskDetail() {
    this.setData({ detailTask: null })
  },

  // 详情弹窗里的「提交作业」：先关弹窗再进入提交页面。
  submitFromDetail() {
    const id = this.data.detailTask && this.data.detailTask.id
    if (!id) return
    this.setData({ detailTask: null })
    wx.navigateTo({ url: '/pages/checkin-upload/checkin-upload?taskId=' + id })
  },

  onHide() {
    this.loadRequest = (this.loadRequest || 0) + 1
  },

  onUnload() {
    this.unloaded = true
    this.onHide()
  }
})
