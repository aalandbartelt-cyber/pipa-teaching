'use strict'
// 把小程序内的协议文本导出为对外文档，保证「小程序内展示」与 docs/ 完全一致。
// 用法：node scripts/export-legal.js
const fs = require('node:fs')
const path = require('node:path')
const legal = require('../miniprogram/services/legal.js')

const outDir = path.resolve(__dirname, '../docs')

function render(doc) {
  const lines = []
  lines.push('# ' + doc.title)
  lines.push('')
  lines.push('> 更新日期：' + doc.updatedAt + '　|　本文与小程序内展示内容一致（源文本：`miniprogram/services/legal.js`，改动后重新运行 `node scripts/export-legal.js`）')
  lines.push('')
  lines.push(doc.intro)
  lines.push('')
  for (const section of doc.sections) {
    lines.push('## ' + section.heading)
    lines.push('')
    for (const paragraph of section.paragraphs) {
      lines.push(paragraph)
      lines.push('')
    }
  }
  return lines.join('\n').trimEnd() + '\n'
}

fs.writeFileSync(path.join(outDir, legal.USER_AGREEMENT.title + '.md'), render(legal.USER_AGREEMENT))
fs.writeFileSync(path.join(outDir, legal.PRIVACY_POLICY.title + '.md'), render(legal.PRIVACY_POLICY))
console.log('已导出：docs/' + legal.USER_AGREEMENT.title + '.md、docs/' + legal.PRIVACY_POLICY.title + '.md')
