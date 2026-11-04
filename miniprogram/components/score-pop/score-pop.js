// 得分动效组件：调用 this.selectComponent('#scorePop').pop(分数, 说明)
Component({
  data: {
    show: false,
    points: 0,
    label: ''
  },

  methods: {
    pop(points, label) {
      if (this.timer) clearTimeout(this.timer)
      this.setData({ show: false }, () => {
        this.setData({ show: true, points, label: label || '' })
        this.timer = setTimeout(() => {
          this.setData({ show: false })
        }, 1600)
      })
    }
  }
})
