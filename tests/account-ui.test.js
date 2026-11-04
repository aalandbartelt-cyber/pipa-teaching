const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
function loadPage(name, options = {}) {
  const file = path.join(root, 'miniprogram/pages', name, name + '.js')
  assert.ok(fs.existsSync(file), name + ' 页面应存在')
  let definition
  const calls = { modal: [], toast: [], launch: [], navigate: [], clear: 0 }
  let session = options.session || { userId: 'teacher-1', role: 'teacher', name: '老师' }
  const answers = [...(options.answers || [true, true])]
  const store = Object.assign({
    getSession: () => session,
    clearSession: () => { calls.clear++; session = null },
    deleteAccount: async () => ({ ok: true })
  }, options.store)
  const wx = Object.assign({
    showModal: args => { calls.modal.push(args); args.success({ confirm: answers.shift() === true }) },
    showToast: args => calls.toast.push(args),
    reLaunch: args => calls.launch.push(args),
    navigateTo: args => calls.navigate.push(args)
  }, options.wx)
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Page: value => { definition = value }, require: () => store, wx,
    console, setTimeout: () => 0, clearTimeout, Date
  }, { filename: file })
  const page = Object.assign({}, definition, { data: structuredClone(definition.data), setData(values, done) { Object.assign(this.data, values); if (done) done() } })
  return { page, calls, setSession: value => { session = value } }
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

for (const role of ['teacher', 'student']) {
  test(role + ' 注销必须两次确认且成功后才清会话', async () => {
    let received
    const { page, calls } = loadPage('settings', { session: { userId: role, role }, store: { deleteAccount: async args => { received = args; return {} } } })
    page.onShow()
    await page.deleteAccount()
    assert.equal(calls.modal.length, 2)
    assert.match(calls.modal[0].content, /不可恢复/)
    assert.match(calls.modal[1].content, role === 'teacher' ? /不删除学生作业/ : /观看.*点赞/)
    if (role === 'teacher') {
      assert.match(calls.modal[1].content, /任务文字.*保留/)
      assert.match(calls.modal[1].content, /教学视频.*语音/)
    }
    assert.equal(received.confirm, true)
    assert.equal(calls.clear, 1)
    assert.equal(calls.launch[0].url, '/pages/login/login')
  })
}

for (const answers of [[false], [true, false]]) {
  test('取消第 ' + answers.length + ' 次确认不调用注销接口', async () => {
    let deleted = 0
    const { page, calls } = loadPage('settings', { answers, store: { deleteAccount: async () => { deleted++; return {} } } })
    page.onShow()
    await page.deleteAccount()
    assert.equal(deleted, 0)
    assert.equal(calls.clear, 0)
    assert.equal(calls.launch.length, 0)
  })
}

test('注销失败保留会话和具体错误，可重新确认后重试', async () => {
  let attempts = 0
  const { page, calls } = loadPage('settings', { answers: [true, true, true, true], store: { deleteAccount: async () => { if (++attempts === 1) throw new Error('关联文件删除失败'); return {} } } })
  page.onShow()
  await page.deleteAccount()
  assert.equal(calls.clear, 0)
  assert.equal(calls.launch.length, 0)
  assert.match(page.data.error, /关联文件删除失败/)
  assert.equal(page.data.deleting, false)
  await page.deleteAccount()
  assert.equal(attempts, 2)
  assert.equal(calls.clear, 1)
})

for (const result of [{ ok: false, msg: '删除失败' }, { deleting: true }, { status: 'deleting' }, null]) {
  test('未完成的注销结果不能退出：' + JSON.stringify(result), async () => {
    const { page, calls } = loadPage('settings', { store: { deleteAccount: async () => result } })
    page.onShow()
    await page.deleteAccount()
    assert.equal(calls.clear, 0)
    assert.equal(calls.launch.length, 0)
    assert.ok(page.data.error)
    assert.equal(page.data.deleting, false)
  })
}

test('注销等待期间防双击，后端未成功前不清会话', async () => {
  const pending = deferred()
  let requests = 0
  const { page, calls } = loadPage('settings', { store: { deleteAccount: () => { requests++; return pending.promise } } })
  page.onShow()
  const first = page.deleteAccount()
  await new Promise(resolve => setImmediate(resolve))
  await page.deleteAccount()
  assert.equal(requests, 1)
  assert.equal(calls.clear, 0)
  pending.resolve({})
  await first
  assert.equal(calls.clear, 1)
})

test('注销途中更换会话，旧请求不能退出新账号', async () => {
  const pending = deferred()
  const { page, calls, setSession } = loadPage('settings', { store: { deleteAccount: () => pending.promise } })
  page.onShow()
  const first = page.deleteAccount()
  await new Promise(resolve => setImmediate(resolve))
  setSession({ userId: 'teacher-2', role: 'teacher' })
  pending.resolve({})
  await first
  assert.equal(calls.clear, 0)
  assert.equal(calls.launch.length, 0)
})

test('未登录 settings 返回登录，不注销', async () => {
  const { page, calls, setSession } = loadPage('settings')
  setSession(null)
  page.onShow()
  await page.deleteAccount()
  assert.equal(calls.clear, 0)
  assert.equal(calls.modal.length, 0)
  assert.equal(calls.launch[0].url, '/pages/login/login')
})

test('首页退出登录只清本地会话，设置使用原生导航', () => {
  const { page, calls } = loadPage('home')
  page.goSettings()
  page.logout()
  assert.equal(calls.navigate[0].url, '/pages/settings/settings')
  assert.equal(calls.clear, 1)
  assert.equal(calls.launch[0].url, '/pages/login/login')
})

test('settings 使用原生导航并注册，首页不再承诺切换身份', () => {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'))
  assert.equal(app.pages.filter(p => p === 'pages/settings/settings').length, 1)
  const home = fs.readFileSync(path.join(root, 'miniprogram/pages/home/home.wxml'), 'utf8')
  assert.doesNotMatch(home, /切换身份|bindtap="switchRole"/)
  assert.match(home, /bindtap="logout"/)
  assert.match(home, /bindtap="goSettings"/)
  const config = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/pages/settings/settings.json'), 'utf8'))
  assert.notEqual(config.navigationStyle, 'custom')
  const settings = fs.readFileSync(path.join(root, 'miniprogram/pages/settings/settings.wxml'), 'utf8')
  assert.match(settings, /注销账号/)
  assert.doesNotMatch(settings, /checkbox|监护人已同意|<web-view/)
})
