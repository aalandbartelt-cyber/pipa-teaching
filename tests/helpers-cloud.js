const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.resolve(__dirname, '..')
const clone = value => value === undefined ? undefined : structuredClone(value)

function createCloud(seed = {}, options = {}) {
  const tables = new Map(Object.entries(seed).map(([name, rows]) => [name, new Map(rows.map(row => [row._id, clone(row)]))]))
  const calls = []
  let serial = 0
  let lock = Promise.resolve()
  const op = (kind, value) => ({ __op: kind, value })
  const command = {
    eq: v => op('eq', v), neq: v => op('neq', v), in: v => op('in', v), nin: v => op('nin', v),
    gt: v => op('gt', v), gte: v => op('gte', v), lt: v => op('lt', v), lte: v => op('lte', v),
    exists: v => op('exists', v), and: v => op('and', v), or: v => op('or', v),
    addToSet: v => op('addToSet', v), pull: v => op('pull', v), inc: v => op('inc', v),
    set: v => op('set', v), remove: () => op('remove')
  }
  function matches(value, expected) {
    if (expected && expected.__op) {
      const v = expected.value
      switch (expected.__op) {
        case 'eq': return matches(value, v)
        case 'neq': return !matches(value, v)
        case 'in': return v.some(item => matches(value, item))
        case 'nin': return !v.some(item => matches(value, item))
        case 'exists': return (value !== undefined) === v
        case 'gt': return value > v
        case 'gte': return value >= v
        case 'lt': return value < v
        case 'lte': return value <= v
        case 'and': return v.every(item => matches(value, item))
        case 'or': return v.some(item => matches(value, item))
        default: throw new Error('未实现查询命令 ' + expected.__op)
      }
    }
    if (Array.isArray(value) && !Array.isArray(expected)) return value.includes(expected)
    // Date 按时间值比较，与云数据库对 serverDate 的相等语义一致。
    if (value instanceof Date && expected instanceof Date) return value.getTime() === expected.getTime()
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      return Object.entries(expected).every(([key, val]) => matches(value && value[key], val))
    }
    return value === expected
  }
  function table(name) {
    if (!tables.has(name)) tables.set(name, new Map())
    return tables.get(name)
  }
  async function before(kind, collection, detail) {
    calls.push({ kind, collection, detail: clone(detail) })
    if (options.fail) await options.fail(kind, collection, detail)
  }
  function apply(row, data) {
    for (const [field, v] of Object.entries(data)) {
      const parts = field.split('.')
      const key = parts.pop()
      let target = row
      for (const part of parts) { if (!target[part]) target[part] = {}; target = target[part] }
      if (!v || !v.__op) target[key] = clone(v)
      else if (v.__op === 'remove') delete target[key]
      else if (v.__op === 'set') target[key] = clone(v.value)
      else if (v.__op === 'inc') target[key] = (target[key] || 0) + v.value
      else if (v.__op === 'addToSet') target[key] = [...new Set([...(target[key] || []), ...(Array.isArray(v.value) ? v.value : [v.value])])]
      else if (v.__op === 'pull') target[key] = (target[key] || []).filter(item => !matches(item, v.value))
      else throw new Error('未实现更新命令 ' + v.__op)
    }
  }
  class Query {
    constructor(name, state = {}) { this.name = name; this.state = state }
    next(patch) { return new Query(this.name, { ...this.state, ...patch }) }
    where(filter) { return this.next({ filters: [...(this.state.filters || []), filter] }) }
    field(fields) { return this.next({ fields }) }
    orderBy(key, direction) { return this.next({ order: [...(this.state.order || []), [key, direction]] }) }
    skip(skip) { return this.next({ skip }) }
    limit(limit) { return this.next({ limit }) }
    rows() {
      let rows = [...table(this.name).values()].filter(row => (this.state.filters || []).every(f => matches(row, f)))
      rows.sort((a, b) => {
        for (const [key, direction] of this.state.order || []) {
          if (a[key] !== b[key]) return (a[key] > b[key] ? 1 : -1) * (direction === 'desc' ? -1 : 1)
        }
        return 0
      })
      return rows
    }
    async get() {
      await before('get', this.name, this.state)
      const rows = this.rows().slice(this.state.skip || 0, (this.state.skip || 0) + (this.state.limit ?? options.defaultLimit ?? 100))
      return { data: rows.map(row => {
        if (!this.state.fields) return clone(row)
        const result = { _id: row._id }
        const inclusive = Object.values(this.state.fields).some(Boolean)
        if (inclusive) for (const [key, include] of Object.entries(this.state.fields)) { if (include && key in row) result[key] = clone(row[key]) }
        else { Object.assign(result, clone(row)); for (const key of Object.keys(this.state.fields)) delete result[key] }
        return result
      }) }
    }
    async count() { await before('count', this.name, this.state); return { total: this.rows().length } }
    async update({ data }) { await before('update', this.name, data); const rows = this.rows(); rows.forEach(row => apply(row, data)); return { stats: { updated: rows.length } } }
    async remove() { await before('remove', this.name); const rows = this.rows(); rows.forEach(row => table(this.name).delete(row._id)); return { stats: { removed: rows.length } } }
    doc(id) {
      const name = this.name
      return {
        async get() { await before('doc.get', name, id); const row = table(name).get(id); return { data: clone(row) || null } },
        async update({ data }) { await before('doc.update', name, { id, data }); const row = table(name).get(id); if (!row) throw Object.assign(new Error('文档不存在'), { code: 'DOCUMENT_NOT_FOUND' }); apply(row, data); return { stats: { updated: 1 } } },
        async set({ data }) { await before('doc.set', name, { id, data }); table(name).set(id, { ...clone(data), _id: id }); return { _id: id } },
        async remove() { await before('doc.remove', name, id); return { stats: { removed: Number(table(name).delete(id)) } } }
      }
    }
    async add({ data }) {
      await before('add', this.name, data)
      const id = data._id || 'memory-' + (++serial)
      if (table(this.name).has(id)) throw Object.assign(new Error('重复文档'), { code: 'DATABASE_DOCUMENT_ALREADY_EXIST' })
      table(this.name).set(id, { ...clone(data), _id: id })
      return { _id: id }
    }
  }
  const db = {
    command, collection: name => new Query(name), serverDate: () => new Date(options.now || '2026-10-13T04:00:00Z'),
    async runTransaction(work) {
      const previous = lock
      let release
      lock = new Promise(resolve => { release = resolve })
      await previous
      const snapshot = clone(tables)
      try { return await work({ collection(name) {
        if (options.strictTransactions === false) return db.collection(name)
        const query = db.collection(name)
        return { doc: id => query.doc(id), add: data => query.add(data) }
      } }) }
      catch (error) { tables.clear(); for (const [name, rows] of snapshot) tables.set(name, rows); throw error }
      finally { release() }
    }
  }
  const cloud = {
    DYNAMIC_CURRENT_ENV: 'memory', init() {}, database: () => db,
    getWXContext: () => ({ OPENID: options.openid === undefined ? 'student-a' : options.openid, ENV: options.env || 'memory', SOURCE: options.source, FROM_OPENID: options.fromOpenid }),
    openapi: { security: { async msgSecCheck(data) { calls.push({ kind: 'msgSecCheck', detail: clone(data) }); if (options.security) return options.security(data); return { result: { suggest: options.suggest || 'pass' } } } } },
    async deleteFile(data) { calls.push({ kind: 'deleteFile', detail: clone(data) }); return { fileList: [] } }
  }
  return { cloud, db, calls, rows: name => clone([...table(name).values()]), options }
}

function loadCloudFunction(name, harness, env = {}) {
  const cache = new Map()
  function load(filename) {
    filename = path.resolve(filename)
    if (cache.has(filename)) return cache.get(filename).exports
    const module = { exports: {} }
    cache.set(filename, module)
    const context = vm.createContext({
      module, exports: module.exports, __filename: filename, __dirname: path.dirname(filename),
      process: { env: { ...env } }, Buffer, setTimeout, clearTimeout,
      console: { error() {}, log() {}, warn() {} },
      require(specifier) {
        if (specifier === 'wx-server-sdk') return harness.cloud
        if (specifier.startsWith('.')) return load(require.resolve(path.resolve(path.dirname(filename), specifier)))
        return require(specifier)
      }
    })
    new vm.Script(fs.readFileSync(filename, 'utf8'), { filename }).runInContext(context)
    return module.exports
  }
  const filename = name.endsWith('.js') ? name : path.join(ROOT, 'cloudfunctions', name, 'index.js')
  const exported = load(filename)
  return { ...exported, async main(event, ...args) { return clone(await exported.main(event, ...args)) } }
}

module.exports = { ROOT, createCloud, createMemoryCloud: createCloud, loadCloudFunction }
