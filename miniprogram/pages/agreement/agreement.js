const legal = require('../../services/legal.js')

// 协议与政策展示页：type=user 用户协议 / type=privacy 隐私政策
Page({
  data: {
    title: '',
    updatedAt: '',
    intro: '',
    sections: []
  },

  onLoad(options) {
    const type = (options && options.type) === 'privacy' ? 'privacy' : 'user'
    const doc = type === 'privacy' ? legal.PRIVACY_POLICY : legal.USER_AGREEMENT
    this.setData({
      title: doc.title,
      updatedAt: doc.updatedAt,
      intro: doc.intro,
      sections: doc.sections
    })
    wx.setNavigationBarTitle({ title: doc.title })
  }
})
