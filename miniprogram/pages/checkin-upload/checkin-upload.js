const store = require('../../services/store.js')

Page({
  data: {
    task: null,
    detailTask: null,
    tempFilePath: '',
    seconds: '',
    note: '',
    submitting: false,
    progress: 0,
    error: '',
    choosing: false
  },

  async onLoad(options) {
    this.alive = true
    this.hidden = false
    const session = store.getSession()
    if (!session || session.role !== 'student') {
      wx.navigateBack()
      return
    }
    this.sessionKey = JSON.stringify(session)
    try {
      const task = options.taskId ? await store.getTask(options.taskId) : await store.currentTask()
      if (!this.isCurrentSession()) return
      if (!task) {
        if (this.hidden) return
        wx.showToast({ title: '老师还没有布置任务', icon: 'none' })
        this.scheduleBack(800)
        return
      }
      this.setData({ task })
    } catch (e) {
      if (!this.isCurrentSession() || this.hidden) return
      const error = (e && (e.message || e.errMsg)) || '任务加载失败，请返回重试'
      this.setData({ error })
      wx.showToast({ title: error, icon: 'none' })
    }
  },

  isCurrentSession() {
    return this.alive === true && !!this.sessionKey && JSON.stringify(store.getSession()) === this.sessionKey
  },

  // 顶部「查看作业详情」：展示当前作业的完整要求与图片/视频资料（不离开提交页）。
  openTaskDetail() {
    if (!this.data.task) return
    this.setData({ detailTask: this.data.task })
  },

  closeTaskDetail() {
    this.setData({ detailTask: null })
  },

  scheduleBack(delay) {
    if (!this.isCurrentSession() || this.hidden) return
    if (this.backTimer != null) clearTimeout(this.backTimer)
    const timer = setTimeout(() => {
      if (this.backTimer !== timer) return
      this.backTimer = null
      if (this.isCurrentSession() && !this.hidden) wx.navigateBack()
    }, delay)
    this.backTimer = timer
  },

  finishLoading() {
    if (!this.loadingOwned) return
    this.loadingOwned = false
    wx.hideLoading()
  },

  async chooseVideo() {
    if (!this.isCurrentSession() || this.hidden || this.data.submitting || this.data.choosing) return
    this.setData({ choosing: true })
    try {
      const files = await store.chooseVideo()
      if (!this.isCurrentSession()) return
      const file = files[0]
      if (!file) return
      this.rawVideo = file
      this.video = null
      this.uploadedFileID = ''
      this.requestId = ''
      this.setData({ tempFilePath: file.tempFilePath, seconds: Math.round(file.duration || 0), progress: 0, error: '' })
      if (!this.hidden) {
        this.loadingOwned = true
        wx.showLoading({ title: '正在压缩…', mask: true })
      }
      const video = await store.prepareVideo(file)
      if (!this.isCurrentSession()) return
      this.video = video
      this.setData({ tempFilePath: video.path, seconds: video.durationSec })
    } catch (e) {
      if (!this.isCurrentSession()) return
      if (e && e.errMsg && e.errMsg.includes('cancel')) return
      const error = (e && (e.message || e.errMsg)) || '选择视频失败，请重试'
      this.setData({ error })
      if (!this.hidden) wx.showToast({ title: error, icon: 'none' })
    } finally {
      if (this.isCurrentSession()) {
        this.finishLoading()
        this.setData({ choosing: false })
      }
    }
  },

  onSeconds(e) { if (this.isCurrentSession()) this.setData({ seconds: e.detail.value }) },
  onNote(e) { if (this.isCurrentSession()) this.setData({ note: e.detail.value }) },

  async submit() {
    if (!this.isCurrentSession() || this.hidden) return
    const { task, tempFilePath, seconds, note, submitting } = this.data
    if (submitting || this.data.choosing) return
    if (!task) {
      wx.showToast({ title: '任务未加载，请返回重试', icon: 'none' })
      return
    }
    if (!tempFilePath) {
      wx.showToast({ title: '请先选择练琴视频', icon: 'none' })
      return
    }
    this.setData({ submitting: true, progress: 0, error: '' })
    this.loadingOwned = true
    wx.showLoading({ title: '提交中…', mask: true })
    if (!this.requestId) this.requestId = Date.now() + Math.random().toString(36).slice(2)
    const requestId = this.requestId
    try {
      if (!this.video && this.rawVideo) {
        const video = await store.prepareVideo(this.rawVideo)
        if (!this.isCurrentSession()) return
        this.video = video
        this.setData({ tempFilePath: video.path, seconds: video.durationSec })
      }
      const path = this.video ? this.video.path : tempFilePath
      const durationSec = this.video ? this.video.durationSec : parseInt(seconds, 10) || 0
      const duration = Math.floor(durationSec / 60) + "'" + String(durationSec % 60).padStart(2, '0') + '"'
      if (!this.uploadedFileID) {
        const fileID = await store.uploadFile(path, 'checkins', p => {
          if (this.isCurrentSession()) this.setData({ progress: p })
        }, requestId)
        if (!this.isCurrentSession()) return
        this.uploadedFileID = fileID
      }
      // 隐藏允许继续当前业务，卸载或换会话必须在绑定文件前终止。
      if (!this.isCurrentSession()) return
      const result = await store.addSubmission({
        taskId: task.id,
        date: store.today(),
        duration,
        durationSec,
        note: note.trim(),
        fileID: this.uploadedFileID,
        requestId
      })
      if (!this.isCurrentSession() || this.hidden) return
      const points = result && result.awardedPoints
      if (points > 0) {
        const pop = this.selectComponent('#scorePop')
        if (pop) pop.pop(points, '打卡成功')
      } else {
        wx.showToast({ title: points === 0 ? '本日积分已计，本条任务仍计' : '提交成功，任务已记录', icon: 'none' })
      }
      this.scheduleBack(1700)
    } catch (e) {
      if (!this.isCurrentSession()) return
      const error = (e && (e.message || e.errMsg)) || '提交失败，可点击按钮重试'
      if (!this.hidden) wx.showToast({ title: error, icon: 'none' })
      this.setData({ submitting: false, error })
    } finally {
      if (this.isCurrentSession()) this.finishLoading()
    }
  },

  onShow() { if (this.alive) this.hidden = false },

  onHide() {
    this.hidden = true
    if (this.backTimer != null) clearTimeout(this.backTimer)
    this.backTimer = null
    this.finishLoading()
  },

  onUnload() {
    this.alive = false
    this.onHide()
  }
})
