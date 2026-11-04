const config = require('./config.js')

App({
  onLaunch() {
    if (!wx.cloud) {
      console.error('当前微信基础库不支持云开发，请升级基础库')
      return
    }
    wx.cloud.init({
      env: config.ENV_ID,
      traceUser: true
    })
    if (wx.setInnerAudioOption) wx.setInnerAudioOption({ obeyMuteSwitch: false })
    this.checkUpdate()
  },

  checkUpdate() {
    if (!wx.getUpdateManager) return
    const um = wx.getUpdateManager()
    um.onUpdateReady(() => {
      wx.showModal({
        title: '有新版本',
        content: '新版本已准备好，重启后即可使用。',
        showCancel: false,
        confirmText: '立即重启',
        success: () => um.applyUpdate()
      })
    })
  },

  onError(msg) {
    console.error('appError', msg)
  },

  onUnhandledRejection(res) {
    console.error('unhandledRejection', res && res.reason)
  }
})
