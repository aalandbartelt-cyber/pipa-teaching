const store = require('../../services/store.js')

const TABS = [
  { key: 'score', label: '总积分', unit: '分' },
  { key: 'week', label: '本周打卡', unit: '天' },
  { key: 'streak', label: '连续天数', unit: '天' }
]

Page({
  data: {
    tabs: TABS,
    activeTab: 'score',
    podium: [],
    list: [],
    userId: '',
    unit: '分',
    error: ''
  },

  async onShow() {
    const session = store.getSession()
    if (!session) {
      wx.reLaunch({ url: '/pages/login/login' })
      return
    }
    const sessionKey = JSON.stringify(session)
    if (this.sessionKey && this.sessionKey !== sessionKey) {
      this.rankList = null
      this.setData({ podium: [], list: [] })
    }
    this.sessionKey = sessionKey
    this.setData({ userId: session.userId, error: '' })
    return this.refresh()
  },

  async refresh() {
    const request = this.refreshRequest = (this.refreshRequest || 0) + 1
    const sessionKey = this.sessionKey
    try {
      const list = await store.rankList()
      if (request !== this.refreshRequest || JSON.stringify(store.getSession()) !== sessionKey) return
      this.rankList = list
      this.setData({ error: '' })
      this.renderRank()
    } catch (e) {
      if (request !== this.refreshRequest || JSON.stringify(store.getSession()) !== sessionKey) return
      const error = (e && (e.message || e.errMsg)) || '排行加载失败，请重试'
      this.setData({ error })
      wx.showToast({ title: error, icon: 'none' })
    }
  },

  renderRank() {
      const key = this.data.activeTab
      const sorted = (this.rankList || [])
        .slice()
        .sort((a, b) => b[key] - a[key] || b.score - a.score)
      let prev = null
      let rankNo = 0
      const list = sorted.map((item, i) => {
        if (item[key] !== prev) {
          rankNo = i + 1
          prev = item[key]
        }
        return Object.assign({}, item, { value: item[key], rank: rankNo })
      })
      const unit = TABS.find(t => t.key === key).unit
      const top = list.slice(0, 3)
      const podium = []
      if (top[1]) podium.push(Object.assign({ place: 2 }, top[1]))
      if (top[0]) podium.push(Object.assign({ place: 1 }, top[0]))
      if (top[2]) podium.push(Object.assign({ place: 3 }, top[2]))
      // 领奖台只做前三名的高亮展示，下方列表始终列出全部学生（含前三名），方便每个人找到自己。
      this.setData({ podium, list, unit })
  },

  pickTab(e) {
    const key = e.currentTarget.dataset.key
    if (!TABS.some(tab => tab.key === key)) return
    this.setData({ activeTab: key })
    this.renderRank()
  },

  onHide() { this.refreshRequest = (this.refreshRequest || 0) + 1 },
  onUnload() { this.onHide() }
})
