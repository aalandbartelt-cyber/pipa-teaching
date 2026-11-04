const store = require('../../services/store.js')
const utils = require('../../services/video-utils.js')

Page({
  data: { role: '', userId: '', chips: [], activeChip: '全部', videos: [], groups: [] },

  async onShow() {
    const session = store.getSession()
    this.visible = true
    this.generation = (this.generation || 0) + 1
    const owner = utils.sessionKey(session)
    if (owner !== this.owner) {
      this.allVideos = []
      this.students = []
      this.setData({ role: '', userId: '', activeChip: '全部', chips: [], videos: [], groups: [] })
    }
    this.owner = owner
    if (!session) {
      wx.reLaunch({ url: '/pages/login/login' })
      return
    }
    this.setData({ role: session.role, userId: session.userId })
    const cached = store.getCached('videos')
    if (cached !== null) this.allVideos = cached
    this.renderVideos()
    await this.refresh()
  },

  onHide() { this.visible = false; this.generation = (this.generation || 0) + 1 },
  onUnload() { this.onHide() },

  isCurrent(generation, owner) {
    return this.visible && this.generation === generation && this.owner === owner && utils.sessionKey(store.getSession()) === owner
  },

  async refresh() {
    const generation = this.generation = (this.generation || 0) + 1
    const owner = this.owner
    const teacher = this.data.role === 'teacher'
    try {
      const [videos, students] = await Promise.all([
        store.listVideos({ force: true }),
        teacher ? store.getStudents() : Promise.resolve([])
      ])
      if (!this.isCurrent(generation, owner)) return
      this.allVideos = videos
      this.students = students
      this.renderVideos()
    } catch (e) {
      if (this.isCurrent(generation, owner)) wx.showToast({ title: '加载失败，保留已有视频', icon: 'none' })
    }
  },

  renderVideos() {
    const all = this.allVideos || []
    const { role, userId } = this.data
    const chips = utils.videoChips(store.getTechniques(), store.getTracks(), all)
    const activeChip = chips.includes(this.data.activeChip) ? this.data.activeChip : '全部'
    // 学生的可见范围由服务端过滤，不能用被隐藏的 targetIds 再次过滤。
    const videos = utils.filterVideos(all, activeChip, store.today()).map(video => {
      const teacher = role === 'teacher'
      const targetCount = video.targetCount ?? (video.targetType === 'all' ? (this.students || []).length : (video.targetIds || []).length)
      const watchCount = video.watchCount ?? (video.watchedBy || []).length
      return Object.assign({}, video, {
        coverClass: utils.coverClass(video.technique),
        watched: (video.watchedBy || []).includes(userId),
        watchText: teacher ? watchCount + '/' + targetCount : '',
        likeCount: teacher ? (video.likeCount ?? (video.likedBy || []).length) : 0
      })
    })
    this.setData({ chips, activeChip, videos, groups: utils.groupVideos(videos) })
  },

  pickChip(e) {
    this.setData({ activeChip: e.currentTarget.dataset.chip })
    this.renderVideos()
  },
  goDetail(e) { wx.navigateTo({ url: '/pages/video-detail/video-detail?id=' + encodeURIComponent(e.currentTarget.dataset.id) }) },
  goUpload() { wx.navigateTo({ url: '/pages/video-upload/video-upload' }) }
})
