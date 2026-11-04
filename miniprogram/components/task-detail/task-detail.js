// 任务详情弹窗组件：老师/学生共用。
// 学生视角底部固定「提交作业」按钮（页面已在提交页时可传 showSubmit=false 关闭），
// 点击只抛事件，由页面负责跳转提交页。
Component({
  properties: {
    task: { type: Object, value: null },
    role: { type: String, value: '' },
    // 提交页只需要看详情，不再重复出现「提交作业」。
    showSubmit: { type: Boolean, value: true }
  },

  methods: {
    close() { this.triggerEvent('close') },

    submit() { this.triggerEvent('submit') },

    // 阻止弹窗内部点击穿透到遮罩层（catchtap 占位）。
    noop() {},

    previewImage(e) {
      const urls = e.currentTarget.dataset.paths || []
      const current = e.currentTarget.dataset.path || urls[0]
      if (urls.length) wx.previewImage({ current, urls })
    },

    openVideo(e) {
      const id = e.currentTarget.dataset.id
      if (id) wx.navigateTo({ url: '/pages/video-detail/video-detail?id=' + id })
    }
  }
})
