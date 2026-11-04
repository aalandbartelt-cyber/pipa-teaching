const store = require('../../services/store.js')

// 提交详情：本次提交的作业是什么 + 我的提交内容 + 老师点评（未点评时明确提示）。
Page({
  data: {
    sub: null,
    task: null,
    detailTask: null,
    playing: false,
    error: ''
  },

  async onLoad(options) {
    this.alive = true
    this.hidden = false
    const session = store.getSession()
    if (!session) {
      wx.reLaunch({ url: '/pages/login/login' })
      return
    }
    if (session.role !== 'student') {
      wx.navigateBack()
      return
    }
    this.sessionKey = JSON.stringify(session)
    this.submissionId = options && options.id
    await this.load()
  },

  isCurrent() {
    return this.alive === true && !this.hidden && !!this.sessionKey && JSON.stringify(store.getSession()) === this.sessionKey
  },

  async load() {
    if (!this.submissionId) {
      this.setData({ error: '缺少提交记录标识，请返回重试' })
      return
    }
    this.setData({ error: '' })
    try {
      const sub = await store.getSubmission(this.submissionId)
      if (!this.isCurrent()) return
      if (!sub) {
        this.setData({ error: '这条提交记录不存在或无权查看' })
        return
      }
      this.setData({ sub })
      if (sub.taskId) {
        // 作业信息失败不遮挡点评与提交内容。
        const task = await store.getTask(sub.taskId).catch(() => null)
        if (this.isCurrent() && task) this.setData({ task })
      }
    } catch (e) {
      if (!this.isCurrent()) return
      const error = (e && (e.message || e.errMsg)) || '提交详情加载失败，请重试'
      this.setData({ error })
      wx.showToast({ title: error, icon: 'none' })
    }
  },

  // 查看所属作业的完整要求与图片/视频资料
  openTaskDetail() {
    if (!this.data.task) return
    this.setData({ detailTask: this.data.task })
  },

  closeTaskDetail() {
    this.setData({ detailTask: null })
  },

  playVoice() {
    const url = this.data.sub && this.data.sub.voiceFileIDUrl
    if (!url) {
      wx.showToast({ title: '语音不可用', icon: 'none' })
      return
    }
    if (this.data.playing) {
      this.stopVoice()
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
    this.setData({ playing: true })
  },

  stopVoice() {
    if (this.audio) {
      this.audio.stop()
      this.audio.destroy()
      this.audio = null
    }
    if (this.data.playing) this.setData({ playing: false })
  },

  onShow() { if (this.alive) this.hidden = false },

  onHide() {
    this.hidden = true
    this.stopVoice()
  },

  onUnload() {
    this.alive = false
    this.onHide()
  }
})
