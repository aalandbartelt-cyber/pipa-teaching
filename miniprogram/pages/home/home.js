const store = require('../../services/store.js')

const EMPTY_SUMMARY = {
  videoCount: 0, weekSubmitted: 0, totalStudents: 0, missingCount: 0, unreadCount: 0,
  lateCount: 0, recent: [], task: null, tasks: [], taskIndex: 0, detailTask: null,
  myWeekCount: 0, taskCount: 0, unwatched: 0, streak: 0, score: 0, myRecords: [], reviews: []
}

Page({
  data: Object.assign({ role: '', name: '', error: '' }, EMPTY_SUMMARY),

  async onShow() {
    const request = this.refreshRequest = (this.refreshRequest || 0) + 1
    const session = store.getSession()
    if (!session) {
      this.setData(Object.assign({ role: '', name: '', error: '' }, EMPTY_SUMMARY))
      wx.reLaunch({ url: '/pages/login/login' })
      return
    }
    const sessionKey = JSON.stringify(session)
    if (this.sessionKey !== sessionKey) this.setData(EMPTY_SUMMARY)
    this.sessionKey = sessionKey
    const h = new Date().getHours()
    this.setData({
      role: session.role, name: session.name || '', error: '',
      greeting: h < 6 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : '晚上好'
    })
    const isCurrent = () => request === this.refreshRequest && JSON.stringify(store.getSession()) === sessionKey
    try {
      const cached = store.getCached('home')
      if (cached) this.renderSummary(cached)
      const summary = await store.homeSummary({ force: true })
      if (isCurrent()) this.renderSummary(summary)
    } catch (e) {
      if (!isCurrent()) return
      const error = (e && (e.message || e.errMsg)) || '首页加载失败，请重试'
      this.setData({ error })
      wx.showToast({ title: error, icon: 'none' })
    }
  },

  renderSummary(summary) {
    // 学生端把全部作业（含各自已交条数）放进 swiper，可滑动选择、点开详情、进详情提交。
    const counts = summary.taskCounts || {}
    const today = store.today()
    const tasks = (Array.isArray(summary.tasks) ? summary.tasks : []).map(task => Object.assign({}, task, {
      myCount: counts[task.id] || 0,
      isCurrent: store.isTaskCurrent(task, today)
    }))
    const totalStudents = summary.totalStudents || 0
    const weekSubmitted = (summary.submittedIds || []).length
    this.setData({
      videoCount: summary.videoCount || 0,
      weekSubmitted,
      totalStudents,
      // 未交人数 = 学生总数 - 本周已交；数据异常（如提交记录的学生已不在名单）时不为负。
      missingCount: Math.max(0, totalStudents - weekSubmitted),
      unreadCount: summary.unreadCount || 0,
      lateCount: summary.lateCount || 0,
      recent: summary.recent || [],
      task: summary.task || null,
      tasks,
      taskIndex: Math.min(this.data.taskIndex || 0, Math.max(tasks.length - 1, 0)),
      myWeekCount: summary.myWeekCount || 0,
      taskCount: summary.taskCount || 0,
      unwatched: summary.unwatched || 0,
      streak: summary.streak || 0,
      score: summary.score || 0,
      myRecords: summary.myRecords || [],
      // 老师最新点评：最近几条已点评记录，可点进看详情。
      reviews: Array.isArray(summary.reviews) ? summary.reviews : [],
      error: ''
    })
  },

  // 打开某条提交的详情（含老师点评）
  goSubmission(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (id) wx.navigateTo({ url: '/pages/submission-detail/submission-detail?id=' + id })
  },

  onTaskChange(e) {
    this.setData({ taskIndex: Number(e.detail.current) || 0 })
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

  // 详情弹窗里的「提交作业」：关闭弹窗后进入提交页面。
  submitFromDetail() {
    const id = this.data.detailTask && this.data.detailTask.id
    if (!id) return
    this.setData({ detailTask: null })
    wx.navigateTo({ url: '/pages/checkin-upload/checkin-upload?taskId=' + id })
  },

  logout() {
    this.refreshRequest = (this.refreshRequest || 0) + 1
    store.clearSession()
    wx.reLaunch({ url: '/pages/login/login' })
  },

  goSettings() {
    wx.navigateTo({ url: '/pages/settings/settings' })
  },

  onHide() { this.refreshRequest = (this.refreshRequest || 0) + 1 },
  onUnload() { this.onHide() },

  go(e) {
    const { url, tab } = e.currentTarget.dataset
    if (tab) wx.switchTab({ url })
    else wx.navigateTo({ url })
  }
})
