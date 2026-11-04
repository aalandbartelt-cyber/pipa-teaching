const store = require('../../services/store.js')

Page({
  data: {
    sub: null, rating: 0, textComment: '', voiceDuration: 0, recording: false,
    visibility: 'private', liked: false, submitting: false, loading: false,
    playing: false, error: ''
  },

  async onLoad(options) {
    const session = store.getSession()
    if (!session || session.role !== 'teacher') {
      wx.navigateBack()
      return
    }
    this.sessionKey = JSON.stringify(session)
    this.subId = options.id
    this.voiceAction = 'keep'
    this.uploadedVoiceFileID = ''
    this.hidden = false
    this.recorder = wx.getRecorderManager()
    this.recordStopHandler = res => this.onRecordStop(res)
    this.recordErrorHandler = e => {
      if (!this.ownsRecording || this.hidden || this.unloaded) return
      this.ownsRecording = false
      this.setData({ recording: false })
      wx.showToast({ title: (e && e.errMsg) || '录音失败，请检查麦克风权限', icon: 'none' })
    }
    this.recorder.onStop(this.recordStopHandler)
    this.recorder.onError(this.recordErrorHandler)
    this.setData({ loading: true })
    try {
      const sub = await store.getSubmission(this.subId)
      if (this.unloaded || JSON.stringify(store.getSession()) !== this.sessionKey) return
      if (!sub) throw new Error('作业不存在')
      this.setData({
        sub, rating: sub.rating || 0, textComment: sub.textComment || '',
        voiceDuration: sub.voiceDuration || 0, visibility: sub.visibility || 'private',
        liked: !!sub.likedByTeacher
      })
    } catch (e) {
      if (this.unloaded || JSON.stringify(store.getSession()) !== this.sessionKey) return
      const error = (e && (e.message || e.errMsg)) || '作业加载失败，请返回重试'
      this.setData({ error })
      wx.showToast({ title: error, icon: 'none' })
    } finally {
      if (!this.unloaded) this.setData({ loading: false })
    }
  },

  onShow() { this.hidden = false },

  // 页面仍存活且仍属于同一登录会话时才允许写界面。
  isActive() {
    return !this.hidden && !this.unloaded && !!this.sessionKey && JSON.stringify(store.getSession()) === this.sessionKey
  },

  setRating(e) {
    if (!this.data.submitting) this.setData({ rating: Number(e.currentTarget.dataset.n) })
  },

  onTextInput(e) { this.setData({ textComment: e.detail.value }) },

  onRecordStop(res) {
    if (!this.ownsRecording || this.hidden || this.unloaded) return
    this.ownsRecording = false
    this.recordStopping = false
    const sec = Math.round((res.duration || 0) / 1000)
    if (sec < 1 || !res.tempFilePath) {
      this.setData({ recording: false })
      wx.showToast({ title: '录音无效或说话时间太短，请重录', icon: 'none' })
      return
    }
    this.voiceFilePath = res.tempFilePath
    this.uploadedVoiceFileID = ''
    this.voiceRequestId = 'voice-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    this.voiceAction = 'replace'
    this.setData({ recording: false, voiceDuration: sec })
  },

  // 录音回调只交给本页发起的录音，隐藏后放弃未完成录音。
  async startRecord() {
    if (!this.recorder || this.hidden || this.unloaded || this.data.submitting || this.ownsRecording || this.recordStarting) return
    this.recordStarting = true
    this.recordPressed = true
    const request = this.recordRequest = (this.recordRequest || 0) + 1
    try {
      const auth = await wx.getSetting()
      if (auth.authSetting['scope.record'] === false) {
        const open = await wx.openSetting()
        if (!open.authSetting['scope.record']) throw new Error('需要麦克风权限才能录评语')
      }
      if (auth.authSetting['scope.record'] === undefined) {
        await new Promise((resolve, reject) => wx.authorize({ scope: 'scope.record', success: resolve, fail: reject }))
      }
      if (request !== this.recordRequest || !this.recordPressed || this.hidden || this.unloaded || JSON.stringify(store.getSession()) !== this.sessionKey) return
      this.stopVoice()
      this.ownsRecording = true
      this.recordStopping = false
      this.setData({ recording: true })
      this.recorder.start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1 })
    } catch (e) {
      this.ownsRecording = false
      if (!this.hidden && !this.unloaded && JSON.stringify(store.getSession()) === this.sessionKey) {
        this.setData({ recording: false })
        wx.showToast({ title: (e && (e.message || e.errMsg)) || '录音失败，请重试', icon: 'none' })
      }
    } finally {
      this.recordStarting = false
    }
  },

  stopRecord() {
    this.recordPressed = false
    if (this.ownsRecording && !this.recordStopping) {
      this.recordStopping = true
      this.recorder.stop()
    }
  },

  deleteVoice() {
    if (this.data.submitting || this.ownsRecording) return
    this.stopVoice()
    this.voiceFilePath = ''
    this.uploadedVoiceFileID = ''
    this.voiceAction = 'delete'
    this.setData({ voiceDuration: 0 })
  },

  playVoice() {
    if (this.data.playing) { this.stopVoice(); return }
    if (this.data.recording || this.voiceAction === 'delete') return
    const url = this.voiceFilePath || (this.data.sub && this.data.sub.voiceFileIDUrl)
    if (!url) { if (!this.hidden && !this.unloaded) wx.showToast({ title: '语音暂不可用，请重试', icon: 'none' }); return }
    const audio = wx.createInnerAudioContext()
    this.audio = audio
    audio.src = url
    // 回调只作用于仍属于本页的音频实例，旧音频的迟到事件不得停止新音频。
    audio.onEnded(() => { if (this.audio === audio) this.stopVoice() })
    audio.onError(e => {
      if (this.audio !== audio) return
      this.stopVoice()
      if (this.isActive()) wx.showToast({ title: (e && e.errMsg) || '语音播放失败，请重试', icon: 'none' })
    })
    audio.play()
    this.setData({ playing: true })
  },

  stopVoice() {
    if (this.audio) {
      this.audio.stop()
      this.audio.destroy()
      this.audio = null
    }
    if (this.data.playing && !this.unloaded) this.setData({ playing: false })
  },

  setVisibility(e) {
    if (!this.data.submitting) this.setData({ visibility: e.detail.value ? 'public' : 'private' })
  },

  async toggleLike() {
    const liked = !this.data.liked
    if (!this.isActive()) return
    this.setData({ liked })
    try {
      await store.toggleSubmissionLike(this.subId, liked)
    } catch (e) {
      // 迟到失败不回滚或提示已卸载、已切换账号的页面。
      if (!this.isActive()) return
      this.setData({ liked: !liked })
      wx.showToast({ title: (e && (e.message || e.errMsg)) || '操作失败', icon: 'none' })
    }
  },

  async submit() {
    const { rating, textComment, voiceDuration, visibility, submitting } = this.data
    if (submitting || this.data.recording || this.ownsRecording || this.recordStarting) return
    if (!rating) { wx.showToast({ title: '请先打星', icon: 'none' }); return }
    const session = store.getSession()
    if (!session || session.role !== 'teacher' || JSON.stringify(session) !== this.sessionKey) return
    const voiceAction = this.voiceAction
    if (voiceAction === 'replace' && !this.voiceFilePath && !this.uploadedVoiceFileID) {
      wx.showToast({ title: '录音不可用，请重新录音', icon: 'none' })
      return
    }
    this.setData({ submitting: true, error: '' })
    wx.showLoading({ title: '提交中…', mask: true })
    try {
      if (voiceAction === 'replace' && !this.uploadedVoiceFileID) {
        this.uploadedVoiceFileID = await store.uploadFile(this.voiceFilePath, 'voices/' + session.userId, null, this.voiceRequestId)
      }
      if (JSON.stringify(store.getSession()) !== this.sessionKey || this.unloaded) return
      await store.saveReview(this.subId, {
        rating, textComment: textComment.trim(), visibility, voiceAction,
        voiceFileID: voiceAction === 'replace' ? this.uploadedVoiceFileID : '', voiceDuration
      })
      if (JSON.stringify(store.getSession()) !== this.sessionKey || this.unloaded) return
      wx.showToast({ title: '点评完成', icon: 'success' })
      const timer = setTimeout(() => {
        if (this.backTimer !== timer) return
        this.backTimer = null
        if (!this.unloaded && !this.hidden && JSON.stringify(store.getSession()) === this.sessionKey) wx.navigateBack()
      }, 600)
      this.backTimer = timer
    } catch (e) {
      if (this.unloaded || JSON.stringify(store.getSession()) !== this.sessionKey) return
      const error = (e && (e.message || e.errMsg)) || '提交失败，可重试'
      wx.showToast({ title: error, icon: 'none' })
      this.setData({ submitting: false, error })
    } finally {
      if (!this.unloaded && !this.hidden && JSON.stringify(store.getSession()) === this.sessionKey) wx.hideLoading()
    }
  },

  onHide() {
    this.hidden = true
    this.recordPressed = false
    this.recordRequest = (this.recordRequest || 0) + 1
    if (this.backTimer != null) { clearTimeout(this.backTimer); this.backTimer = null }
    const owned = this.ownsRecording
    this.ownsRecording = false
    if (owned && this.recorder && !this.recordStopping) {
      this.recordStopping = true
      this.recorder.stop()
    }
    this.setData({ recording: false })
    this.stopVoice()
  },

  onUnload() {
    this.onHide()
    this.unloaded = true
    if (this.recorder) {
      if (this.recorder.offStop) this.recorder.offStop(this.recordStopHandler)
      if (this.recorder.offError) this.recorder.offError(this.recordErrorHandler)
    }
  }
})
