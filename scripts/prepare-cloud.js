'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

function prepareCloud({ root = path.resolve(__dirname, '..'), node = process.execPath, testRunner = spawnSync } = {}) {
  const source = path.join(root, 'cloudfunctions/api/lifecycle.js')
  const target = path.join(root, 'cloudfunctions/cleanup/lifecycle.js')
  const tests = path.join(root, 'tests/lifecycle.test.js')
  if (!fs.statSync(path.dirname(source)).isDirectory() || !fs.statSync(path.dirname(target)).isDirectory()) throw new Error('云函数父目录不存在')
  // 测试前后校验源码，避免复制另一个 agent 同时改动的未测试版本。
  const before = fs.readFileSync(source)
  const result = testRunner(node, ['--test', tests], { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('生命周期测试失败，禁止准备部署包')
  const after = fs.readFileSync(source)
  if (!before.equals(after)) throw new Error('测试期间源码变化，请重新测试')
  fs.copyFileSync(source, target)
  if (!fs.readFileSync(target).equals(after)) throw new Error('生命周期复制校验失败')
  return { source, target, deploymentEnabled: false }
}

module.exports = { prepareCloud }
if (require.main === module) {
  try {
    const result = prepareCloud()
    console.log('仅完成本地部署包准备，不安装 SDK，不部署，不连接云端：' + result.target)
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
}
