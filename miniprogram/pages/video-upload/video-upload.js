const store = require('../../services/store.js')
const utils = require('../../services/video-utils.js')

Page({
  data: {
    title: '', techniques: [], techniqueIndex: 0, customTechnique: '',
    tracks: [], trackIndex: 0, customTrack: '', date: '',
    targetType: 'all', students: [], checked: {},
    submitting: false, choosing: false, queue: []
  },

  async onLoad() {
    this.alive = true
    this.sequence = 0
    this.items = []
    const session = store.getSession()
    if (!session || session.role !== 'teacher') {
      this.alive = false
      wx.navigateBack()
      return
    }
    this.session = session
    this.owner = utils.sessionKey(session)
    this.setData({
      techniques: store.getTechniques().concat(['自定义技法']),
      tracks: ['不关联曲目'].concat(store.getTracks(), ['自定义曲目']),
      date: store.today()
    })
    try {
      const students = await store.getStudents()
      if (this.isCurrent()) this.setData({ students })
    } catch (e) {
      if (this.isCurrent()) wx.showToast({ title: e.message || '学生列表加载失败', icon: 'none' })
    }
  },

  onUnload() { this.alive = false },

  isCurrent() {
    return this.alive && this.owner === utils.sessionKey(store.getSession())
  },

  changeInput(values) {
    if (this.isCurrent() && !this.data.submitting) this.setData(values)
  },
  onTitle(e) { this.changeInput({ title: e.detail.value }) },
  onTechnique(e) { this.changeInput({ techniqueIndex: Number(e.detail.value) }) },
  onTrack(e) { this.changeInput({ trackIndex: Number(e.detail.value) }) },
  onCustomTechnique(e) { this.changeInput({ customTechnique: e.detail.value }) },
  onCustomTrack(e) { this.changeInput({ customTrack: e.detail.value }) },
  onDate(e) { this.changeInput({ date: e.detail.value }) },
  setTarget(e) { this.changeInput({ targetType: e.currentTarget.dataset.type }) },
  toggleStudent(e) {
    const id = e.currentTarget.dataset.id
    this.changeInput({ checked: Object.assign({}, this.data.checked, { [id]: !this.data.checked[id] }) })
  },

  renderQueue() {
    if (!this.isCurrent()) return
    const labels = { preparing: '准备中', ready: '待上传', uploading: '上传中', uploaded: '待发布', publishing: '发布确认中', success: '已发布', failed: '失败' }
    this.setData({ queue: this.items.map(item => ({
      id: item.id, requestId: item.requestId, sequence: item.sequence,
      title: item.payload ? item.payload.title : '视频 ' + item.sequence,
      status: item.status, statusText: labels[item.status], progress: item.progress,
      error: item.error, retryHint: item.retryHint || '', fileID: item.fileID, durationSec: item.video ? item.video.durationSec : 0
    })) })
  },

  async prepareItem(item) {
    item.status = 'preparing'
    item.error = ''
    this.renderQueue()
    try {
      const video = await store.prepareVideo(item.file)
      if (!this.isCurrent()) return
      item.video = video
      item.status = 'ready'
      this.renderQueue()
      // 选择后立即后台上传；发布时复用同一 requestId 的上传结果，无须等待点击。
      this.startUpload(item)
    } catch (e) {
      if (!this.isCurrent()) return
      item.status = 'failed'
      item.error = e.message || '视频准备失败，可重试或移除'
      this.renderQueue()
    }
  },

  async chooseVideo() {
    if (!this.isCurrent() || this.data.submitting || this.data.choosing) return
    const count = 9 - this.items.length
    if (count <= 0) {
      wx.showToast({ title: '每批最多选择 9 条视频', icon: 'none' })
      return
    }
    this.setData({ choosing: true })
    try {
      const files = await store.chooseVideo(count)
      if (!this.isCurrent()) return
      const added = files.slice(0, count).map(file => {
        const sequence = ++this.sequence
        const requestId = utils.requestId(sequence)
        return { id: requestId, requestId, sequence, file, video: null, payload: null, fileID: '', status: 'preparing', progress: 0, error: '' }
      })
      this.items.push(...added)
      this.renderQueue()
      for (const item of added) {
        if (!this.isCurrent()) break
        await this.prepareItem(item)
      }
    } catch (e) {
      if (this.isCurrent() && !(e.errMsg && e.errMsg.includes('cancel'))) {
        wx.showToast({ title: e.message || '选择视频失败', icon: 'none' })
      }
    } finally {
      if (this.isCurrent()) this.setData({ choosing: false })
    }
  },

  removeItem(e) {
    if (!this.isCurrent() || this.data.submitting || this.data.choosing) return
    // 发布结果未知的条目保留云文件，由服务端管理生命周期。
    this.items = this.items.filter(item => item.id !== e.currentTarget.dataset.id)
    this.renderQueue()
  },

  batchFields() {
    const { title, techniques, techniqueIndex, customTechnique, tracks, trackIndex, customTrack, date, targetType, checked } = this.data
    const technique = techniqueIndex === techniques.length - 1 ? customTechnique.trim() : techniques[techniqueIndex]
    const track = trackIndex === 0 ? '' : trackIndex === tracks.length - 1 ? customTrack.trim() : tracks[trackIndex]
    const targetIds = targetType === 'all' ? [] : Object.keys(checked).filter(id => checked[id])
    if (!technique || (trackIndex === tracks.length - 1 && !track)) {
      wx.showToast({ title: '请填写自定义技法或曲目', icon: 'none' })
      return null
    }
    if (technique.length > 20 || track.length > 50) {
      wx.showToast({ title: '技法最多20字，曲目最多50字', icon: 'none' })
      return null
    }
    if (targetType === 'part' && !targetIds.length) {
      wx.showToast({ title: '请选择要分发的学生', icon: 'none' })
      return null
    }
    if (targetIds.length > 100) {
      wx.showToast({ title: '指定学生最多100人，请减少选择后重试', icon: 'none' })
      return null
    }
    return { title: title.trim(), technique, track, date, targetType, targetIds }
  },

  // 后台上传：同一条只启动一次；失败后清除 promise，重试复用同一 requestId 的存储路径。
  uploadFor(item) {
    if (item.uploadPromise) return item.uploadPromise
    if (!this.isCurrent() || !item.video || item.fileID) return Promise.resolve(item.fileID)
    item.status = 'uploading'
    item.progress = 0
    item.error = ''
    this.renderQueue()
    const promise = (async () => {
      const fileID = await store.uploadFile(item.video.path, 'videos', progress => {
        // 迟到进度不得回退已完成或已发布的状态。
        if (!this.isCurrent() || item.status !== 'uploading') return
        item.progress = progress
        this.renderQueue()
      }, item.requestId)
      if (!this.isCurrent()) return fileID
      item.fileID = fileID
      item.progress = 100
      item.status = 'uploaded'
      this.renderQueue()
      return fileID
    })()
    item.uploadPromise = promise
    promise.catch(e => {
      item.uploadPromise = null
      if (!this.isCurrent()) return
      item.status = 'failed'
      item.error = (e && e.message) || '上传失败，点击重试'
      this.renderQueue()
    })
    return promise
  },

  startUpload(item) {
    if (!this.isCurrent() || !item.video || item.fileID) return
    this.uploadFor(item) // 失败由 uploadFor 内部记录，不阻塞其他条目
  },

  async ensureUploaded(item) {
    if (item.fileID) return true
    if (!item.video) return false
    try {
      await this.uploadFor(item)
      return !!item.fileID
    } catch (_) { return false }
  },

  async publishItem(item) {
    if (!this.isCurrent()) return
    if (!await this.ensureUploaded(item)) return
    if (!this.isCurrent()) return
    try {
      item.payload.fileID = item.fileID
      item.progress = 100
      item.status = 'publishing'
      this.renderQueue()
      // 结果未知时冻结 payload；仅明确未写入才允许使用修改后的统一字段。
      await store.addVideo(Object.assign({}, item.payload, { targetIds: item.payload.targetIds.slice() }))
      if (!this.isCurrent()) return
      item.status = 'success'
      item.error = ''
      item.retryHint = ''
    } catch (e) {
      if (!this.isCurrent()) return
      if (item.status === 'publishing' && ['CONTENT_REJECTED', 'CONTENT_CHECK_RETRY', 'CONTENT_CHECK_UNAVAILABLE', 'BAD_REQUEST'].includes(e.code)) {
        item.payload = null
        item.retryHint = '本次未写入，可修改统一字段后重试；已上传文件和请求标识会保留'
      }
      item.status = 'failed'
      item.error = e.message || (item.fileID ? '发布结果未确认，请重试确认' : '上传失败，请重试')
    }
    this.renderQueue()
  },

  async runBatch(id) {
    if (!this.isCurrent() || this.data.submitting || this.data.choosing) return
    const pending = this.items.filter(item => item.status !== 'success' && (!id || item.id === id))
    if (!pending.length) return
    const fields = pending.some(item => !item.payload) ? this.batchFields() : null
    if (pending.some(item => !item.payload) && !fields) return
    this.setData({ submitting: true })
    try {
      for (const item of pending) {
        if (!this.isCurrent()) break
        if (!item.video) {
          // 初次发布跳过准备失败项；点击该条重试才重新准备。
          if (!id) continue
          await this.prepareItem(item)
          if (!this.isCurrent() || !item.video) continue
        }
        if (!item.payload) {
          const seconds = item.video.durationSec
          item.payload = Object.assign({}, fields, {
            title: fields.title || fields.technique + '·' + item.sequence,
            targetIds: fields.targetIds.slice(), durationSec: seconds,
            duration: utils.durationText(seconds), requestId: item.requestId
          })
        }
        item.error = ''
        item.retryHint = ''
        await this.publishItem(item)
      }
      if (this.isCurrent()) {
        const failed = this.items.filter(item => item.status === 'failed').length
        wx.showToast({ title: failed ? failed + ' 条失败，可逐条重试' : '所选视频已发布', icon: failed ? 'none' : 'success' })
      }
    } finally {
      if (this.isCurrent()) this.setData({ submitting: false })
    }
  },

  submit() {
    if (!this.items || !this.items.length) {
      if (this.isCurrent()) wx.showToast({ title: '请选择视频文件', icon: 'none' })
      return
    }
    return this.runBatch()
  },
  retryItem(e) { return this.runBatch(e.currentTarget.dataset.id) }
})
