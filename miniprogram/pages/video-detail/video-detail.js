const store = require('../../services/store.js')
const utils = require('../../services/video-utils.js')

Page({
  data: {
    role: '', userId: '', video: null, coverClass: 'cover-1', watched: false,
    liked: false, likeCount: 0, watchedNames: [], unwatchedNames: [], targetText: '',
    watchCount: 0, targetCount: 0, hasTargets: false, watchError: '', reporting: false
  },

  onLoad(options) {
    this.videoId = options.id
    this.alive = true
    this.visible = false
    this.generation = 0
    this.watchGeneration = 0
    this.lastTime = null
    this.playedSec = 0
    this.reported = false
    this.reporting = false
    this.watchDuration = 0
  },
  onReady() { this.videoCtx = wx.createVideoContext('player', this) },
  onHide() {
    this.visible = false
    this.lastTime = null
    this.generation++
    if (this.videoCtx) this.videoCtx.pause()
  },
  onUnload() {
    this.onHide()
    this.alive = false
    this.watchGeneration++
  },

  async onShow() {
    const session = store.getSession()
    const owner = utils.sessionKey(session)
    this.visible = true
    this.generation++
    if (this.owner !== owner) {
      this.watchGeneration++
      this.reported = false
      this.reporting = false
      this.liking = false
      this.lastTime = null
      this.playedSec = 0
      this.watchDuration = 0
      this.setData({ video: null, role: '', userId: '', watched: false, liked: false, likeCount: 0,
        watchedNames: [], unwatchedNames: [], targetText: '', watchCount: 0, targetCount: 0, hasTargets: false, watchError: '', reporting: false })
    }
    this.owner = owner
    this.session = session
    if (!session) {
      wx.reLaunch({ url: '/pages/login/login' })
      return
    }
    this.setData({ role: session.role, userId: session.userId })
    await this.refresh()
  },

  isOwner(owner) {
    return this.alive && this.owner === owner && utils.sessionKey(store.getSession()) === owner
  },

  async refresh() {
    const generation = ++this.generation
    const owner = this.owner
    const session = this.session
    const current = () => this.visible && generation === this.generation && this.isOwner(owner)
    try {
      const video = await store.getVideo(this.videoId)
      if (!current() || !video) return
      const teacher = session.role === 'teacher'
      const targets = teacher ? await store.videoTargets(video) : []
      if (!current()) return
      const watchedBy = video.watchedBy || []
      const watched = this.reported || watchedBy.includes(session.userId)
      this.reported = watched
      const targetCount = video.targetCount ?? targets.length
      this.setData({
        role: session.role, userId: session.userId, video, coverClass: utils.coverClass(video.technique),
        watched, liked: (video.likedBy || []).includes(session.userId),
        likeCount: teacher ? (video.likeCount ?? (video.likedBy || []).length) : 0,
        watchedNames: targets.filter(target => watchedBy.includes(target.id)).map(target => target.name),
        unwatchedNames: targets.filter(target => !watchedBy.includes(target.id)).map(target => target.name),
        targetCount: teacher ? targetCount : 0,
        watchCount: teacher ? (video.watchCount ?? watchedBy.length) : 0,
        hasTargets: teacher ? targetCount > 0 : false,
        targetText: !teacher ? '指定学生' : (targetCount === 0 ? '还没有学生' : (video.targetType === 'all' ? '全班学生' : '指定 ' + targetCount + ' 名学生'))
      })
    } catch (e) {
      if (current()) wx.showToast({ title: '加载失败', icon: 'none' })
    }
  },

  onTimeUpdate(e) {
    if (!this.visible || !this.isOwner(this.owner) || !this.session || this.session.role !== 'student') return
    const currentTime = Number(e.detail.currentTime) || 0
    const duration = Number(e.detail.duration) || 0
    if (duration > 0) this.watchDuration = duration
    if (this.lastTime !== null && currentTime >= this.lastTime) {
      const delta = currentTime - this.lastTime
      // 沿用累计正常播放规则，不增加强反作弊。
      if (delta > 0 && delta <= 2.5) this.playedSec += delta
    }
    this.lastTime = currentTime
    if (!this.reported && this.watchDuration > 0 && this.playedSec >= this.watchDuration * 0.8) return this.recordWatch()
  },

  onEnded() { this.lastTime = null },
  retryWatch() { return this.recordWatch() },

  async recordWatch() {
    if (!this.visible || !this.isOwner(this.owner) || !this.session || this.session.role !== 'student' ||
      this.data.watched || this.reported || this.reporting || this.watchDuration <= 0 || this.playedSec < this.watchDuration * 0.8) return
    const owner = this.owner
    const generation = this.watchGeneration
    this.reporting = true
    this.setData({ reporting: true, watchError: '' })
    try {
      const result = await store.markWatched(this.videoId)
      if (!this.isOwner(owner) || generation !== this.watchGeneration) return
      this.reported = true
      this.setData({ watched: true, watchError: '' })
      if (this.visible && result && !result.duplicate && result.awardedPoints > 0) {
        const pop = this.selectComponent('#scorePop')
        if (pop) pop.pop(result.awardedPoints, '达到观看标准奖励')
      }
    } catch (e) {
      if (this.isOwner(owner) && generation === this.watchGeneration) {
        this.setData({ watchError: e.message || '观看记录失败，请重试' })
      }
    } finally {
      if (generation === this.watchGeneration || !this.alive) this.reporting = false
      if (this.isOwner(owner) && generation === this.watchGeneration) this.setData({ reporting: false })
    }
  },

  async toggleLike() {
    if (!this.visible || !this.isOwner(this.owner) || !this.session || this.session.role !== 'student' || this.liking) return
    const owner = this.owner
    const generation = this.watchGeneration
    const previous = this.data.liked
    const liked = !previous
    this.liking = true
    this.setData({ liked })
    try {
      const confirmed = await store.toggleVideoLike(this.videoId, liked)
      if (this.isOwner(owner) && generation === this.watchGeneration) this.setData({ liked: confirmed })
    } catch (e) {
      if (this.isOwner(owner) && generation === this.watchGeneration) {
        this.setData({ liked: previous })
        wx.showToast({ title: '操作失败', icon: 'none' })
      }
    } finally {
      if (generation === this.watchGeneration) this.liking = false
    }
  }
})
