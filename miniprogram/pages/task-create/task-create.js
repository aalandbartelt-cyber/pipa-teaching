const store = require('../../services/store.js')

function requestId(prefix) {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

Page({
  data: {
    title: '',
    desc: '',
    count: 3,
    start: '',
    deadline: '',
    submitting: false,
    // 任务图片（最多6张，选择后自动上传）
    images: [],
    // 任务示范视频（可选1条，选择后自动上传）
    video: null,
    // 关联技法视频
    linkOpen: false,
    videoOptions: [],
    loadingVideos: false,
    videoLoadFailed: false,
    checkedVideos: {},
    videoCheckedCount: 0
  },

  onLoad() {
    this.alive = true
    this.items = { images: [], video: null }
    const session = store.getSession()
    if (!session || session.role !== 'teacher') {
      this.alive = false
      wx.navigateBack()
      return
    }
    this.sessionKey = JSON.stringify(session)
    const start = store.today()
    const d = new Date(Date.now() + 7 * 86400000)
    const p = n => String(n).padStart(2, '0')
    this.setData({
      start,
      deadline: d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    })
  },

  onUnload() { this.alive = false },

  isCurrent() {
    return this.alive && !!this.sessionKey && JSON.stringify(store.getSession()) === this.sessionKey
  },

  onTitle(e) { if (this.isCurrent() && !this.data.submitting) this.setData({ title: e.detail.value }) },
  onDesc(e) { if (this.isCurrent() && !this.data.submitting) this.setData({ desc: e.detail.value }) },
  onCount(e) { if (this.isCurrent() && !this.data.submitting) this.setData({ count: Number(e.detail.value) + 1 }) },
  onStart(e) { if (this.isCurrent() && !this.data.submitting) this.setData({ start: e.detail.value }) },
  onDeadline(e) { if (this.isCurrent() && !this.data.submitting) this.setData({ deadline: e.detail.value }) },

  renderImages() {
    if (!this.isCurrent()) return
    this.setData({
      images: this.items.images.map(item => ({
        id: item.id, path: item.path, status: item.status, progress: item.progress, error: item.error, durationSec: item.durationSec
      }))
    })
  },

  // 图片：选择后逐张自动上传，失败可单独重试。
  async chooseImages() {
    if (!this.isCurrent() || this.data.submitting) return
    const remain = 6 - this.items.images.length
    if (remain <= 0) {
      wx.showToast({ title: '任务图片最多6张', icon: 'none' })
      return
    }
    try {
      const files = await store.chooseImages(remain)
      if (!this.isCurrent()) return
      const added = files.slice(0, remain).map(file => ({
        id: requestId('taskimg'), path: file.tempFilePath, fileID: '', status: 'uploading', progress: 0, error: '', uploading: false
      }))
      this.items.images.push(...added)
      this.renderImages()
      for (const item of added) this.uploadImage(item)
    } catch (e) {
      if (this.isCurrent() && !(e.errMsg && e.errMsg.includes('cancel'))) {
        wx.showToast({ title: e.message || '选择图片失败', icon: 'none' })
      }
    }
  },

  uploadImage(item) {
    if (!this.isCurrent() || item.fileID || item.uploading) return
    item.uploading = true
    item.status = 'uploading'
    item.progress = 0
    item.error = ''
    this.renderImages()
    const request = item.requestId || (item.requestId = requestId('taskimg'))
    store.uploadFile(item.path, 'tasks', progress => {
      if (!this.isCurrent() || item.status !== 'uploading') return
      item.progress = progress
      this.renderImages()
    }, request).then(fileID => {
      item.uploading = false
      if (!this.isCurrent()) return
      item.fileID = fileID
      item.progress = 100
      item.status = 'uploaded'
      this.renderImages()
    }).catch(e => {
      item.uploading = false
      if (!this.isCurrent()) return
      item.status = 'failed'
      item.error = (e && e.message) || '上传失败'
      this.renderImages()
    })
  },

  retryImage(e) {
    const item = this.items.images.find(row => row.id === e.currentTarget.dataset.id)
    if (item && item.status === 'failed') this.uploadImage(item)
  },

  removeImage(e) {
    if (!this.isCurrent() || this.data.submitting) return
    this.items.images = this.items.images.filter(item => item.id !== e.currentTarget.dataset.id)
    this.renderImages()
  },

  previewImage(e) {
    const urls = this.items.images.map(item => item.path).filter(Boolean)
    if (!urls.length) return
    const current = e.currentTarget.dataset.path || urls[0]
    wx.previewImage({ current, urls })
  },

  // 示范视频：选择并压缩后自动上传。
  async chooseTaskVideo() {
    if (!this.isCurrent() || this.data.submitting || this.items.video) return
    try {
      const files = await store.chooseVideo(1)
      if (!this.isCurrent()) return
      const file = files[0]
      if (!file) return
      this.items.video = { id: requestId('taskvideo'), path: file.tempFilePath, fileID: '', status: 'preparing', progress: 0, error: '', durationSec: 0, uploading: false }
      this.renderVideo()
      const video = await store.prepareVideo(file)
      if (!this.isCurrent() || !this.items.video) return
      this.items.video.path = video.path
      this.items.video.durationSec = video.durationSec
      this.uploadTaskVideo(this.items.video)
    } catch (e) {
      if (!this.isCurrent()) return
      if (e && e.errMsg && e.errMsg.includes('cancel')) {
        if (this.items.video && this.items.video.status === 'preparing') this.items.video = null
        this.renderVideo()
        return
      }
      if (this.items.video) {
        this.items.video.status = 'failed'
        this.items.video.error = (e && e.message) || '视频准备失败'
      }
      this.renderVideo()
    }
  },

  uploadTaskVideo(item) {
    if (!this.isCurrent() || item.fileID || item.uploading) return
    item.uploading = true
    item.status = 'uploading'
    item.progress = 0
    item.error = ''
    this.renderVideo()
    const request = item.requestId || (item.requestId = requestId('taskvideo'))
    store.uploadFile(item.path, 'tasks', progress => {
      if (!this.isCurrent() || item.status !== 'uploading') return
      item.progress = progress
      this.renderVideo()
    }, request).then(fileID => {
      item.uploading = false
      if (!this.isCurrent()) return
      item.fileID = fileID
      item.progress = 100
      item.status = 'uploaded'
      this.renderVideo()
    }).catch(e => {
      item.uploading = false
      if (!this.isCurrent()) return
      item.status = 'failed'
      item.error = (e && e.message) || '上传失败'
      this.renderVideo()
    })
  },

  retryTaskVideo() {
    const item = this.items.video
    if (!item || item.fileID) return
    this.uploadTaskVideo(item)
  },

  removeTaskVideo() {
    if (!this.isCurrent() || this.data.submitting) return
    this.items.video = null
    this.renderVideo()
  },

  renderVideo() {
    if (!this.isCurrent()) return
    const item = this.items.video
    this.setData({ video: item ? {
      id: item.id, path: item.path, status: item.status, progress: item.progress, error: item.error, durationSec: item.durationSec
    } : null })
  },

  previewTaskVideo() {
    const item = this.items.video
    if (item && item.path) wx.previewMedia({ sources: [{ url: item.path, type: 'video' }] })
  },

  async loadVideos() {
    if (!this.isCurrent() || this.data.loadingVideos) return
    this.setData({ loadingVideos: true, videoLoadFailed: false })
    try {
      const all = await store.listVideos({ force: true })
      if (!this.isCurrent()) return
      this.setData({
        videoOptions: all.map(video => ({ id: video.id, title: video.title, technique: video.technique, track: video.track, date: video.date })),
        loadingVideos: false
      })
    } catch (e) {
      if (!this.isCurrent()) return
      this.setData({ loadingVideos: false, videoLoadFailed: true })
      wx.showToast({ title: (e && e.message) || '技法视频加载失败，点击重试', icon: 'none' })
    }
  },

  toggleLink(e) {
    if (!this.isCurrent() || this.data.submitting) return
    const linkOpen = e.detail.value === true
    this.setData({ linkOpen })
    if (linkOpen && !this.data.videoOptions.length) this.loadVideos()
  },

  toggleVideo(e) {
    if (!this.isCurrent() || this.data.submitting) return
    const id = e.currentTarget.dataset.id
    const checkedVideos = Object.assign({}, this.data.checkedVideos, { [id]: !this.data.checkedVideos[id] })
    const count = Object.keys(checkedVideos).filter(key => checkedVideos[key]).length
    if (count > 9) {
      wx.showToast({ title: '关联技法视频最多9条', icon: 'none' })
      return
    }
    this.setData({ checkedVideos, videoCheckedCount: count })
  },

  async submit() {
    const { title, desc, count, start, deadline, submitting, linkOpen, checkedVideos } = this.data
    if (submitting || !this.isCurrent()) return
    if (!title.trim()) {
      wx.showToast({ title: '请填写任务名称', icon: 'none' })
      return
    }
    if (start && deadline && start > deadline) {
      wx.showToast({ title: '开始日期不能晚于截止日期', icon: 'none' })
      return
    }
    const images = this.items.images
    if (images.some(item => item.status === 'uploading' || item.status === 'preparing')) {
      wx.showToast({ title: '图片上传中，请稍候再发布', icon: 'none' })
      return
    }
    const imageFailed = images.filter(item => item.status === 'failed')
    if (imageFailed.length) {
      wx.showToast({ title: '有 ' + imageFailed.length + ' 张图片上传失败，请重试或移除', icon: 'none' })
      return
    }
    const videoItem = this.items.video
    if (videoItem && (videoItem.status === 'uploading' || videoItem.status === 'preparing')) {
      wx.showToast({ title: '示范视频上传中，请稍候再发布', icon: 'none' })
      return
    }
    if (videoItem && videoItem.status === 'failed') {
      wx.showToast({ title: '示范视频上传失败，请重试或移除', icon: 'none' })
      return
    }
    const videoIds = Object.keys(checkedVideos).filter(id => checkedVideos[id])
    if (linkOpen && !videoIds.length) {
      wx.showToast({ title: '请选择要关联的技法视频，或关闭关联', icon: 'none' })
      return
    }
    this.setData({ submitting: true })
    try {
      await store.addTask({
        title: title.trim(),
        requirement: desc.trim() || ('本周至少提交 ' + count + ' 条练习视频，按周布置，期限内完成即可'),
        start,
        deadline,
        targetCount: count,
        images: images.filter(item => item.status === 'uploaded').map(item => item.fileID),
        videoFileID: videoItem && videoItem.status === 'uploaded' ? videoItem.fileID : '',
        videoIds: linkOpen ? videoIds : []
      })
      wx.showToast({ title: '任务已布置', icon: 'success' })
      const timer = setTimeout(() => { if (this.isCurrent()) wx.navigateBack() }, 600)
      this.backTimer = timer
    } catch (e) {
      if (!this.isCurrent()) return
      // 明确未写入时保留全部输入与附件（含已上传文件），可直接重试。
      wx.showToast({ title: (e && e.message) || '发布失败，可点击重试', icon: 'none' })
      this.setData({ submitting: false })
    }
  },

  onHide() {
    if (this.backTimer != null) { clearTimeout(this.backTimer); this.backTimer = null }
  }
})
