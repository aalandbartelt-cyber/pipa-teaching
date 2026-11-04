const store = require('../../services/store.js')

Page({
  data: {
    role: '',
    userId: '',
    tasks: [],
    taskIndex: 0,
    task: null,
    detailTask: null,
    // 老师端
    viewSubs: [],
    filter: 'all',
    unreadCount: 0,
    submittedCount: 0,
    totalStudents: 0,
    missingNames: [],
    lateCount: 0,
    exporting: false,
    exportError: '',
    exportFile: null,
    error: '',
    // 学生端
    taskCount: 0,
    myWeekCount: 0,
    calendar: [],
    monthLabel: '',
    calYear: 0,
    calMonth: 0,
    selectedDate: '',
    dayDetail: [],
    dayTasks: [],
    myRecords: [],
    mineList: [],
    mineIndex: 0,
    publicReviews: [],
    playingId: ''
  },

  async onShow() {
    const session = store.getSession()
    if (!session) {
      wx.reLaunch({ url: '/pages/login/login' })
      return
    }
    if (this.session && JSON.stringify(this.session) !== JSON.stringify(session)) {
      this.studentDataPromise = null
      this.allSubs = []
      this.setData({ task: null, viewSubs: [], myRecords: [], publicReviews: [], dayDetail: [], myWeekCount: 0, taskCount: 0, lateCount: 0 })
    }
    this.session = session
    const request = this.loadRequest = (this.loadRequest || 0) + 1
    const sessionKey = JSON.stringify(session)
    this.setData({ role: session.role, error: '' })
    let buildRequest
    try {
      const tasks = await store.listTasks()
      if (request !== this.loadRequest || JSON.stringify(store.getSession()) !== sessionKey) return
      const previousId = this.data.task && this.data.task.id
      let taskIndex = 0
      if (previousId) {
        const found = tasks.findIndex(t => t.id === previousId)
        if (found >= 0) taskIndex = found
      }
      this.setData({ tasks, taskIndex })
      buildRequest = (this.buildRequest || 0) + 1
      if (session.role === 'teacher') await this.buildTeacher()
      else await this.buildStudent()
    } catch (e) {
      if (request !== this.loadRequest || JSON.stringify(store.getSession()) !== sessionKey || (buildRequest && buildRequest !== this.buildRequest)) return
      const error = (e && (e.message || e.errMsg)) || '打卡数据加载失败，请重试'
      this.setData({ error })
      wx.showToast({ title: error, icon: 'none' })
    }
  },

  // 滑动切换任务
  async onTaskChange(e) {
    if (!this.session) return
    const taskIndex = e.detail.current
    const task = this.data.tasks[taskIndex] || null
    this.allSubs = []
    // 导出的 CSV 属于上一个任务，切换时清理，避免误保存旧任务数据。
    this.clearExportFile()
    this.setData({ taskIndex, task, error: '', viewSubs: [], submittedCount: 0, unreadCount: 0, lateCount: 0, missingNames: [], taskCount: 0 })
    const request = (this.buildRequest || 0) + 1
    const sessionKey = JSON.stringify(this.session)
    try {
      if (this.session.role === 'teacher') await this.buildTeacher()
      else await this.buildStudent(true)
    } catch (e) {
      if (request !== this.buildRequest || JSON.stringify(store.getSession()) !== sessionKey) return
      const error = (e && (e.message || e.errMsg)) || '任务加载失败，请重试'
      this.setData({ error })
      wx.showToast({ title: error, icon: 'none' })
    }
  },

  currentTaskObj() {
    return this.data.tasks[this.data.taskIndex] || null
  },

  async buildTeacher() {
    const request = this.buildRequest = (this.buildRequest || 0) + 1
    const sessionKey = JSON.stringify(this.session)
    const task = this.currentTaskObj()
    const subs = task ? await store.taskSubmissions(task.id) : []
    const students = await store.getStudents()
    if (request !== this.buildRequest || JSON.stringify(store.getSession()) !== sessionKey) return
    this.allSubs = subs
    const submittedIds = [...new Set(subs.map(s => s.studentId))]
    const missingNames = students
      .filter(s => !submittedIds.includes(s.id))
      .map(s => s.name)
    this.setData({
      role: 'teacher',
      task,
      unreadCount: subs.filter(s => s.status === 'unread').length,
      submittedCount: submittedIds.length,
      lateCount: new Set(subs.filter(s => s.late && s.studentId).map(s => s.studentId)).size,
      totalStudents: students.length,
      missingNames
    })
    this.applyFilter()
  },

  setFilter(e) {
    this.setData({ filter: e.currentTarget.dataset.f }, () => this.applyFilter())
  },

  applyFilter() {
    const f = this.data.filter
    let viewSubs = this.allSubs || []
    if (f === 'unread') viewSubs = viewSubs.filter(s => s.status === 'unread')
    if (f === 'read') viewSubs = viewSubs.filter(s => s.status === 'read')
    if (f === 'late') viewSubs = viewSubs.filter(s => s.late)
    this.setData({ viewSubs })
  },

  // keepMyData=true 时仅切换任务，不重新拉取提交记录（滑任务时减少请求）
  async buildStudent(keepMyData) {
    const request = this.buildRequest = (this.buildRequest || 0) + 1
    const sessionKey = JSON.stringify(this.session)
    let mySubs = this.data.myRecords
    let publicReviews = this.data.publicReviews
    let myWeekCount = this.data.myWeekCount
    if (!keepMyData || this.studentDataPromise) {
      if (!this.studentDataPromise) this.studentDataPromise = Promise.all([store.listSubmissions(), store.publicReviews(), store.studentStats()])
      const pending = this.studentDataPromise
      let results
      try { results = await pending } finally {
        if (this.studentDataPromise === pending) this.studentDataPromise = null
      }
      mySubs = results[0]
      publicReviews = results[1]
      myWeekCount = results[2].myWeekCount || 0
    }
    if (request !== this.buildRequest || JSON.stringify(store.getSession()) !== sessionKey) return
    const task = this.currentTaskObj()
    // 提交记录滑块只渲染最近 10 条，完整列表在「全部」页面查看。
    const mineList = mySubs.slice(0, 10)
    this.setData({
      role: 'student',
      userId: this.session.userId,
      task,
      taskCount: task ? mySubs.filter(s => s.taskId === task.id).length : 0,
      myWeekCount,
      myRecords: mySubs,
      mineList,
      mineIndex: Math.min(this.data.mineIndex || 0, Math.max(mineList.length - 1, 0)),
      publicReviews,
      calYear: this.data.calYear || Number(store.today().slice(0, 4)),
      calMonth: this.data.calMonth || Number(store.today().slice(5, 7)),
      selectedDate: this.data.selectedDate || store.today()
    })
    this.refreshCalendar()
  },

  refreshCalendar() {
    const { calYear: y, calMonth: m, selectedDate } = this.data
    const first = new Date(y, m - 1, 1)
    const days = new Date(y, m, 0).getDate()
    const todayStr = store.today()
    const dates = {}
    this.data.myRecords.forEach(s => { dates[s.date] = true })
    // 任务截止日期：日历上单独用蓝底标记，点日期后与提交记录一起展示。
    const due = {}
    ;(this.data.tasks || []).forEach(t => { if (t.deadline) due[t.deadline] = true })
    const cells = []
    for (let i = 0; i < first.getDay(); i++) cells.push({ day: '', key: '' })
    for (let d = 1; d <= days; d++) {
      const key = y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0')
      cells.push({ day: d, key, done: !!dates[key], due: !!due[key], isToday: key === todayStr })
    }
    const dayDetail = this.data.myRecords.filter(s => s.date === selectedDate)
    const dayTasks = (this.data.tasks || []).filter(t => t.deadline === selectedDate)
    this.setData({ calendar: cells, monthLabel: y + '年' + m + '月', dayDetail, dayTasks })
  },

  prevMonth() {
    let { calYear, calMonth } = this.data
    calMonth -= 1
    if (calMonth < 1) { calMonth = 12; calYear -= 1 }
    this.setData({ calYear, calMonth })
    this.refreshCalendar()
  },

  nextMonth() {
    let { calYear, calMonth } = this.data
    calMonth += 1
    if (calMonth > 12) { calMonth = 1; calYear += 1 }
    this.setData({ calYear, calMonth })
    this.refreshCalendar()
  },

  selectDay(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    this.setData({ selectedDate: key })
    this.refreshCalendar()
  },

  goCreateTask() {
    wx.navigateTo({ url: '/pages/task-create/task-create' })
  },

  // 打开任务详情弹窗：承载完整任务要求与附件，脱离卡片固定高度限制。
  openTaskDetail(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    const task = (this.data.tasks || []).find(t => t.id === id)
    if (!task) return
    this.setData({ detailTask: task })
  },

  // 关闭任务详情弹窗。
  closeTaskDetail() {
    this.setData({ detailTask: null })
  },

  // 详情弹窗内的「提交作业」：关闭弹窗后进入提交页面。
  submitFromDetail() {
    const id = this.data.detailTask && this.data.detailTask.id
    if (!id) return
    this.setData({ detailTask: null })
    wx.navigateTo({ url: '/pages/checkin-upload/checkin-upload?taskId=' + id })
  },

  // 全部作业列表：选择要提交的作业。
  goTaskList() {
    wx.navigateTo({ url: '/pages/task-list/task-list' })
  },

  // data-url 通用跳转（如「全部」提交记录）。
  go(e) {
    const url = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.url
    if (url) wx.navigateTo({ url })
  },

  // 提交记录滑块切换
  onMineChange(e) {
    this.setData({ mineIndex: Number(e.detail.current) || 0 })
  },

  // 查看某条提交的详情（含老师点评）
  goSubmission(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (id) wx.navigateTo({ url: '/pages/submission-detail/submission-detail?id=' + id })
  },

  goReview(e) {
    if (this.data.role !== 'teacher') return
    wx.navigateTo({ url: '/pages/review/review?id=' + e.currentTarget.dataset.id })
  },

  goUpload(e) {
    const taskId = e && e.currentTarget.dataset.taskId
      ? e.currentTarget.dataset.taskId
      : (this.data.task && this.data.task.id)
    if (!taskId) {
      wx.showToast({ title: '请先选择任务', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pages/checkin-upload/checkin-upload?taskId=' + taskId })
  },

  async exportCsv() {
    const session = store.getSession()
    const task = this.data.task
    if (!session || session.role !== 'teacher' || !task || this.data.exporting) return
    const sessionKey = JSON.stringify(session)
    const isCurrent = () => !this.unloaded && JSON.stringify(store.getSession()) === sessionKey && this.data.task && this.data.task.id === task.id
    this.setData({ exporting: true, exportError: '' })
    let pendingPath = ''
    try {
      const confirmed = await new Promise((resolve, reject) => wx.showModal({
        title: '导出当前任务 CSV',
        content: '导出数据含学生个人信息，仅用于教学管理。请妥善保管，不要公开传播。确认导出「' + (task.title || '当前任务') + '」？',
        confirmText: '确认导出', success: res => resolve(res.confirm), fail: reject
      }))
      if (!confirmed || !isCurrent()) return
      // 已分享过的文件交给延迟清理（微信发送需要异步读取，不能立即删除）；未分享的直接清理。
      const recentlyShared = this.sharedAt && Date.now() - this.sharedAt < 60000
      if (this.exportFilePath && !recentlyShared) await this.removeExportFile(this.exportFilePath)
      const result = await store.exportTaskCsv(task.id)
      if (!isCurrent()) return
      if (!result || typeof result.csv !== 'string') throw new Error('导出内容无效，请重试')
      if (typeof wx.shareFileMessage !== 'function') {
        const copy = await new Promise((resolve, reject) => wx.showModal({
          title: '当前微信不支持 CSV 文件分享',
          content: '可复制 CSV 内容后粘贴到文本编辑器，手动保存为 UTF-8 的 .csv 文件。复制不是文件分享，请妥善保管学生个人信息。',
          confirmText: '复制 CSV', success: res => resolve(res.confirm), fail: reject
        }))
        if (copy && isCurrent()) {
          await new Promise((resolve, reject) => wx.setClipboardData({ data: result.csv, success: resolve, fail: reject }))
          wx.showToast({ title: 'CSV 已复制，请手动保存', icon: 'none' })
        }
        return
      }
      const safeId = String(task.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'task'
      pendingPath = wx.env.USER_DATA_PATH + '/' + safeId + '.csv'
      await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({ filePath: pendingPath, data: result.csv, encoding: 'utf8', success: resolve, fail: reject }))
      if (!isCurrent()) return
      // 微信要求 shareFileMessage 由用户点击直接触发：这里只准备文件，由「保存/分享」按钮完成最后一步。
      const titleText = String(task.title || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 24)
      this.exportFilePath = pendingPath
      this.setData({ exportFile: { path: pendingPath, name: (titleText || safeId) + '.csv' }, exportError: '' })
      pendingPath = ''
    } catch (e) {
      if (isCurrent()) {
        const exportError = (e && (e.message || e.errMsg)) || 'CSV 导出失败，请重试'
        this.setData({ exportError })
        wx.showToast({ title: exportError, icon: 'none' })
      }
    } finally {
      if (pendingPath) {
        try { await this.removeExportFile(pendingPath) } catch (e) {
          if (!this.unloaded) this.setData({ exportError: '临时 CSV 清理失败，请重试导出以清理；文件仅在小程序沙盒内' })
        }
      }
      if (!this.unloaded) this.setData({ exporting: false })
    }
  },

  // 必须保持同步调用：在真实点击手势内直接唤起微信保存/转发面板，前面不能有 await。
  shareExport() {
    const file = this.data.exportFile
    if (!file || this.sharing) return
    if (typeof wx.shareFileMessage !== 'function') return
    this.sharing = true
    wx.shareFileMessage({
      filePath: file.path,
      fileName: file.name,
      success: () => {
        this.sharing = false
        this.setData({ exportFile: null, exportError: '' })
        wx.showToast({ title: 'CSV 分享完成', icon: 'success' })
        // 不能立即删除：微信发送文件是异步读取，提前删除会导致对方收到损坏文件。
        this.scheduleExportCleanup(file.path)
      },
      fail: e => {
        this.sharing = false
        // 文件保留，用户可再次点击重试。
        this.setData({ exportError: (e && e.errMsg) ? '保存未完成，请再次点击：' + e.errMsg : '保存未完成，请再次点击按钮重试' })
      },
      complete: () => { this.sharing = false }
    })
  },

  // 分享完成后延迟清理临时文件，留足微信读取发送的时间。
  scheduleExportCleanup(filePath) {
    this.sharedAt = Date.now()
    if (this.exportCleanupTimer != null) clearTimeout(this.exportCleanupTimer)
    this.exportCleanupTimer = setTimeout(() => {
      this.exportCleanupTimer = null
      if (this.unloaded) return
      this.removeExportFile(filePath).catch(() => {})
    }, 60000)
  },

  // 切换任务或离开页面时清理与本任务绑定的临时导出文件；已分享的文件交给延迟清理。
  async clearExportFile() {
    if (!this.data.exportFile || !this.exportFilePath) return
    const filePath = this.exportFilePath
    this.setData({ exportFile: null })
    try { await this.removeExportFile(filePath) } catch (e) {
      if (!this.unloaded) this.setData({ exportError: '临时 CSV 清理失败，请重试导出以清理；文件仅在小程序沙盒内' })
    }
  },

  async removeExportFile(filePath) {
    await new Promise((resolve, reject) => wx.getFileSystemManager().unlink({ filePath, success: resolve, fail: e => {
      if (e && /no such file|not exist/i.test(e.errMsg || '')) resolve()
      else reject(e)
    } }))
    if (this.exportFilePath === filePath) this.exportFilePath = ''
  },

  // 播放老师的语音评语
  playVoice(e) {
    const { url, id } = e.currentTarget.dataset
    if (this.data.playingId === id) {
      this.stopVoice()
      return
    }
    if (!url) {
      wx.showToast({ title: '语音不可用', icon: 'none' })
      return
    }
    this.stopVoice()
    const audio = wx.createInnerAudioContext()
    audio.src = url
    audio.onEnded(() => this.stopVoice())
    audio.onError(e => {
      this.stopVoice()
      wx.showToast({ title: (e && e.errMsg) || '语音加载失败，请重试', icon: 'none' })
    })
    audio.play()
    this.audio = audio
    this.setData({ playingId: id })
  },

  stopVoice() {
    if (this.audio) {
      this.audio.stop()
      this.audio.destroy()
      this.audio = null
    }
    if (this.data.playingId) this.setData({ playingId: '' })
  },

  onHide() {
    this.loadRequest = (this.loadRequest || 0) + 1
    this.buildRequest = (this.buildRequest || 0) + 1
    this.stopVoice()
  },

  onUnload() {
    this.onHide()
    this.unloaded = true
    if (this.exportCleanupTimer != null) { clearTimeout(this.exportCleanupTimer); this.exportCleanupTimer = null }
    if (this.exportFilePath) this.removeExportFile(this.exportFilePath).catch(() => {})
  }
})
