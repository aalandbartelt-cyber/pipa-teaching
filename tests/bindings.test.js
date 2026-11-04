const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const root = path.resolve(__dirname, '..')
const mini = path.join(root, 'miniprogram')

// 用假 Page/Component 载入定义，只取结构与事件方法，不执行页面逻辑。
function definition(file) {
  let value
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Page: page => { value = page },
    Component: component => { value = component },
    require: () => ({}),
    wx: new Proxy({}, { get: () => () => ({}) }),
    console, Date,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}
  }, { filename: file })
  return value
}

function bindings(text) {
  const names = new Set()
  const re = /\b(?:bind|catch)[:a-zA-Z]*="([^"{}\s]+)"/g
  let match
  while ((match = re.exec(text))) names.add(match[1])
  return [...names]
}

function includes(text) {
  const names = []
  const re = /<include\s+src="([^"]+)"/g
  let match
  while ((match = re.exec(text))) names.push(match[1])
  return names
}

function units() {
  const list = []
  for (const kind of ['pages', 'components']) {
    for (const name of fs.readdirSync(path.join(mini, kind))) {
      const dir = path.join(mini, kind, name)
      if (!fs.statSync(dir).isDirectory()) continue
      const js = path.join(dir, name + '.js')
      const wxml = path.join(dir, name + '.wxml')
      if (fs.existsSync(js) && fs.existsSync(wxml)) list.push({ kind, name, js, wxml, dir })
    }
  }
  return list
}

test('所有页面/组件的事件绑定方法存在，data-url 指向已注册页面', () => {
  const app = JSON.parse(fs.readFileSync(path.join(mini, 'app.json'), 'utf8'))
  const registered = new Set(app.pages)
  const problems = []
  for (const unit of units()) {
    const def = definition(unit.js)
    assert.ok(def, unit.name + ' 应导出定义')
    const methods = unit.kind === 'components' ? Object.keys(def.methods || {}) : Object.keys(def)
    const texts = [fs.readFileSync(unit.wxml, 'utf8')]
    for (const src of includes(texts[0])) {
      const target = path.resolve(unit.dir, src)
      assert.ok(fs.existsSync(target), unit.name + ' 引用的 ' + src + ' 应存在')
      texts.push(fs.readFileSync(target, 'utf8'))
    }
    for (const text of texts) {
      for (const name of bindings(text)) {
        if (!methods.includes(name)) problems.push(`${unit.kind}/${unit.name}: 缺少事件方法 ${name}`)
      }
      const urlRe = /data-url="(\/pages\/[^"?{}]+)/g
      let match
      while ((match = urlRe.exec(text))) {
        if (!registered.has(match[1].replace(/^\//, ''))) problems.push(`${unit.kind}/${unit.name}: data-url ${match[1]} 未在 app.json 注册`)
      }
    }
  }
  assert.deepEqual(problems, [])
})

test('任务详情组件：关闭/提交事件、图片预览、关联视频跳转自包含', () => {
  const file = path.join(mini, 'components/task-detail/task-detail.js')
  let def
  const calls = { events: [], preview: [], navigate: [] }
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Component: value => { def = value },
    wx: {
      previewImage: args => calls.preview.push(args),
      navigateTo: args => calls.navigate.push(args)
    },
    console
  }, { filename: file })
  const component = Object.assign({}, def.methods, { triggerEvent: name => calls.events.push(name) })
  component.close()
  component.submit()
  component.noop()
  assert.deepEqual(calls.events, ['close', 'submit'])
  component.previewImage({ currentTarget: { dataset: { path: 'b', paths: ['a', 'b'] } } })
  assert.equal(calls.preview[0].current, 'b')
  assert.deepEqual([...calls.preview[0].urls], ['a', 'b'])
  component.previewImage({ currentTarget: { dataset: {} } })
  assert.equal(calls.preview.length, 1)
  component.openVideo({ currentTarget: { dataset: { id: 'v9' } } })
  assert.equal(calls.navigate[0].url, '/pages/video-detail/video-detail?id=v9')
  component.openVideo({ currentTarget: { dataset: {} } })
  assert.equal(calls.navigate.length, 1)
})
