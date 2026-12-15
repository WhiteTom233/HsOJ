import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let worker, db, env

class MemoryBucket {
  objects = new Map()
  async put(key, value) {
    this.objects.set(key, typeof value === 'string' ? value : new Uint8Array(value))
  }
  async get(key) {
    if (!this.objects.has(key)) return null
    const value = this.objects.get(key)
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
    const text = typeof value === 'string' ? value : new TextDecoder().decode(bytes)
    return { body: bytes, size: bytes.byteLength, text: async () => text, json: async () => JSON.parse(text), arrayBuffer: async () => bytes.slice().buffer }
  }
  async head(key) { return this.objects.has(key) ? {} : null }
  async delete(key) { this.objects.delete(key) }
}
function d1(database) {
  return {
    prepare(sql) {
      let values = []
      return {
        bind(...args) { values = args; return this },
        async first(column) { const row = database.prepare(sql).get(...values) || null; return column && row ? (row[column] ?? null) : row },
        async all() { return { results: database.prepare(sql).all(...values), success: true } },
        async run() { const result = database.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } } },
      }
    },
    async batch(statements) { return Promise.all(statements.map((statement) => statement.run())) },
  }
}
const migration = async (file) => {
  const source = await readFile(path.join(root, 'drizzle', file), 'utf8')
  for (const statement of source.split(/--> statement-breakpoint/g).map((item) => item.trim()).filter(Boolean)) db.exec(statement)
}
const request = (url, { method = 'GET', user, owner = false, body, headers = {} } = {}) => new Request(`https://hsoj.test${url}`, {
  method,
  headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(user ? { 'oai-authenticated-user-id': user } : {}), ...(owner ? { 'oai-authenticated-user-email': 'owner@example.test' } : {}), ...headers },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
})
const call = async (url, options) => { const response = await worker.fetch(request(url, options), env); let data = {}; try { data = await response.json() } catch {} return { response, data } }
const nodeToken = 'integration-native-node-token'
const sha256 = async (value) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map((x) => x.toString(16).padStart(2, '0')).join('')
const nativeCall = (route, body) => call(`/api/native/${route}`, { method: 'POST', body, headers: { 'X-HsOJ-Node': nodeToken } })
const pollBody = { protocolVersion: 1, capabilities: { profiles: [{ compiler: 'g++', standard: 'c++17', optimization: '-O2' }, { compiler: 'g++', standard: 'c++23', optimization: '-O2' }] } }
const assetPollBody = { ...pollBody, capabilities: { ...pollBody.capabilities, features: ['testdata-assets-v1', 'case-limits-v1', 'memory-usage-v1'] } }
const makeTestdata = (input = 'x\n', output = 'private-answer-token') => ({
  files: [{ path: 'cases/1.in', content: input }, { path: 'cases/1.out', content: output }],
  groups: [{ id: 'g1', name: 'Basic cases', score: 100, mode: 'sum', dependsOn: [], cases: [{ input: 'cases/1.in', output: 'cases/1.out' }] }],
  subtasks: false,
})
const problemBody = (slug, title = 'Test problem') => ({ slug, title, statement: 'Read and print one line.\n\n### Example\n\nInput: `x`\n\nOutput: `x`', testdata: makeTestdata() })
const editProblemBody = (title = 'Test problem') => { const { slug, ...body } = problemBody('author-problem', title); return body }
const batchBody = (name, entrant, stem) => ({ name, problems: [{ slug: 'a-plus-b', label: 'A' }, { slug: 'echo-line', label: 'B' }], programs: [{ name: entrant, label: 'A', path: stem.endsWith('.cpp') ? stem : `${stem}.cpp`, source: '#include <iostream>\nint main(){int a,b;std::cin>>a>>b;std::cout<<a+b<<"\\n";}' }], skipped: [] })

before(async () => {
  const result = await build({
    absWorkingDir: root, entryPoints: ['server/index.ts'], bundle: true, write: false,
    format: 'esm', platform: 'browser', target: 'es2022',
    plugins: [{ name: 'test-asset-map', setup(buildApi) {
      buildApi.onResolve({ filter: /dist\/server\/asset-map\.js$/ }, () => ({ path: 'asset-map', namespace: 'test' }))
      buildApi.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export default {};', loader: 'js' }))
    } }],
  })
  worker = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default
  db = new DatabaseSync(':memory:')
  const files = (await readdir(path.join(root, 'drizzle'))).filter((file) => /^\d+_.*\.sql$/.test(file)).sort()
  for (const file of files) {
    if (file === '0019_retire.sql') {
      db.prepare('INSERT INTO users(id,auth_id,display_name) VALUES(?,?,?)').run('migration-user','migration-auth','Migration User')
      db.prepare(`INSERT INTO problems(id,slug,title,statement,samples_json,cases_key,created_by,created_at) VALUES('migration-problem','migration-problem','Migration Problem','Statement','[]','cases/migration','migration-auth','2026-01-01')`).run()
      for (const [id,scope] of [['migration-practice','practice'],['migration-contest','contest']]) db.prepare('INSERT INTO submissions(id,user_id,problem_id,language,source_key,status,created_at,updated_at,scope,contest_id) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,'migration-auth','migration-problem','cpp-native',`source/${id}`,'queued','2026-01-01','2026-01-01',scope,scope==='contest'?'old-contest':null)
    }
    await migration(file)
  }
  env = { DB: d1(db), BUCKET: new MemoryBucket(), OWNER_ID: 'site-owner', OWNER_EMAIL: 'owner@example.test', NATIVE_NODE_SHA256: await sha256(nodeToken) }
})
after(() => db?.close())

test('retirement migration preserves practice data schema and removes retired tables and auth fields', async () => {
  const userColumns = db.prepare('PRAGMA table_info(users)').all().map((x) => x.name)
  const submissionColumns = db.prepare('PRAGMA table_info(submissions)').all().map((x) => x.name)
  assert.deepEqual(userColumns.sort(), ['id', 'auth_id', 'display_name', 'created_at', 'updated_at'].sort())
  assert.equal(submissionColumns.includes('contest_id'), false)
  assert.equal(submissionColumns.includes('scope'), true)
  assert.equal(submissionColumns.includes('batch_id'), true)
  const problemColumns = db.prepare('PRAGMA table_info(problems)').all().map((x) => x.name)
  assert.equal(problemColumns.includes('hidden_at'), false)
  assert.equal(problemColumns.includes('hidden_by'), false)
  for (const table of ['contests', 'contest_batches', 'drive_entries', 'drive_shares', 'drive_uploads', 'personal_pastes', 'access_defaults'])
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table), undefined)
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='problems'").get())
  assert.ok(db.prepare("SELECT 1 FROM submissions WHERE id=? AND scope='practice'").get('migration-practice'))
  assert.ok(db.prepare("SELECT 1 FROM submissions WHERE id=? AND scope='contest'").get('migration-contest'))
  db.prepare('DELETE FROM submissions WHERE id IN (?,?)').run('migration-practice','migration-contest')
  db.prepare('DELETE FROM problems WHERE id=?').run('migration-problem')
  db.prepare('DELETE FROM users WHERE id=?').run('migration-user')
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='batches'").get())
})

test('the five seeded problems expose statement examples and preserve their hidden test data', async () => {
  await call('/api/problems')
  const expectedCases = { 'a-plus-b': 3, 'echo-line': 3, 'minimum-of-three': 3, 'even-or-odd': 3, 'capital-answer': 1 }
  for (const [slug, count] of Object.entries(expectedCases)) {
    const publicDetail = await call(`/api/problems/${slug}`)
    assert.equal(publicDetail.response.status, 200)
    assert.equal(typeof publicDetail.data.problem.statement, 'string')
    assert.match(publicDetail.data.problem.statement, /## 示例/)
    assert.equal('sampleCases' in publicDetail.data.problem, false)
    assert.equal('testdata' in publicDetail.data.problem, false)
    const privateEdit = await call(`/api/problems/${slug}/edit`, { user: 'site-owner', owner: true })
    assert.equal(privateEdit.response.status, 200)
    assert.ok(Array.isArray(privateEdit.data.problem.testdata.files))
    assert.ok(Array.isArray(privateEdit.data.problem.testdata.groups))
    assert.equal(privateEdit.data.problem.testdata.groups.reduce((n, group) => n + group.cases.length, 0), count)
  }
})

test('owner actor, author restrictions, discussion and problem moderation follow the owner model', async () => {
  assert.equal((await call('/api/me')).response.status, 401)
  const owner = await call('/api/me', { user: 'site-owner', owner: true })
  assert.equal(owner.response.status, 200)
  assert.deepEqual(Object.keys(owner.data).sort(), ['displayName', 'isOwner', 'userId'].sort())
  assert.equal(owner.data.isOwner, true)
  await call('/api/problems')
  const user = 'author-a'
  const createdPost = await call('/api/discussions', { method: 'POST', user, body: { title: 'Question', content: 'Discussion body' } })
  assert.equal(createdPost.response.status, 201)
  const postId = createdPost.data.post.id
  const reply = await call(`/api/discussions/${postId}/replies`, { method: 'POST', user, body: { content: 'Reply' } })
  assert.equal(reply.response.status, 201)
  const replyId = reply.data.reply.id
  assert.equal((await call(`/api/discussions/${postId}/edit`, { method: 'POST', user, body: { title: 'Author edit', content: 'No' } })).response.status, 403)
  assert.equal((await call(`/api/discussions/${postId}/delete`, { method: 'POST', user, body: {} })).response.status, 403)
  assert.equal((await call(`/api/discussions/${postId}/replies/${replyId}/delete`, { method: 'POST', user, body: {} })).response.status, 403)
  assert.equal((await call(`/api/discussions/${postId}/edit`, { method: 'POST', user: 'site-owner', owner: true, body: { title: 'Owner edit', content: 'Updated' } })).response.status, 200)

  const createdProblem = await call('/api/problems', { method: 'POST', user, body: problemBody('author-problem') })
  assert.equal(createdProblem.response.status, 201)
  const publicProblem = await call('/api/problems/author-problem')
  assert.equal(JSON.stringify(publicProblem.data).includes('private-answer-token'), false)
  assert.equal('testdata' in publicProblem.data.problem, false)
  assert.equal('sampleCases' in publicProblem.data.problem, false)
  assert.equal('samples' in publicProblem.data.problem, false)
  assert.equal(publicProblem.data.problem.hasTestdata, true)
  assert.equal(createdProblem.data.problem.canEdit, true)
  assert.equal((await call('/api/problems/author-problem/edit', { user })).response.status, 200)
  const editView = await call('/api/problems/author-problem/edit', { user: 'site-owner', owner: true })
  assert.equal(editView.response.status, 200)
  assert.deepEqual(editView.data.problem.testdata, makeTestdata())
  assert.equal((await call('/api/problems/author-problem/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 1, created_by: 'site-owner', shared_with: ['stranger'] } })).response.status, 400)
  assert.equal((await call('/api/problems/author-problem/delete', { method: 'POST', user, body: {} })).response.status, 403)
  const oldKey = db.prepare('SELECT cases_key FROM problems WHERE slug=?').get('author-problem').cases_key
  const edited = await call('/api/problems/author-problem/edit', { method: 'POST', user, body: { ...editProblemBody('Author title'), revision: 1, testdata: makeTestdata('y\n', 'new-private-answer') } })
  assert.equal(edited.response.status, 200)
  assert.equal(edited.data.problem.title, 'Author title')
  assert.equal(edited.data.problem.revision, 2)
  assert.equal('testdata' in edited.data.problem, false)
  assert.equal(JSON.stringify((await call('/api/problems/author-problem')).data).includes('new-private-answer'), false)
  assert.equal(env.BUCKET.objects.has(oldKey), false)
  assert.deepEqual((await call('/api/problems/author-problem/edit', { user: 'site-owner', owner: true })).data.problem.testdata, makeTestdata('y\n', 'new-private-answer'))
  assert.equal((await call('/api/problems/author-problem/edit', { method: 'POST', user: 'site-owner', owner: true, body: { ...editProblemBody('Stale title'), revision: 1 } })).response.status, 409)
  const malformed = await call('/api/problems/author-problem/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 2, testdata: { ...makeTestdata(), groups: [] } } })
  assert.equal(malformed.response.status, 400)
  for (const invalidTestdata of [
    { ...makeTestdata(), files: [{ path: '../escape.in', content: 'x' }, { path: 'cases/1.out', content: 'y' }] },
    { ...makeTestdata(), files: [{ path: 'cases/1.in', content: 'x' }, { path: 'cases/1.IN', content: 'y' }] },
    { ...makeTestdata(), files: Array.from({ length: 1101 }, (_, i) => ({ path: `c/${i}.in`, content: '' })) },
    { ...makeTestdata(), files: [{ path: 'cases/1.in', content: '', chunks: Array.from({ length: 256 }, () => ({ id: '123e4567-e89b-42d3-a456-426614174000', bytes: 4 * 1024 * 1024 })) }, { path: 'cases/1.out', content: 'x' }] },
    { ...makeTestdata(), files: [{ path: 'cases/1.in', content: 'x' }, { path: 'cases/1.out', content: 'y' }], groups: [{ ...makeTestdata().groups[0], cases: Array.from({ length: 501 }, () => ({ input: 'cases/1.in', output: 'cases/1.out' })) }] },
    { ...makeTestdata(), groups: [{ ...makeTestdata().groups[0], timeMs: 49 }] },
    { ...makeTestdata(), groups: [{ ...makeTestdata().groups[0], cases: [{ input: 'cases/1.in', output: 'cases/1.out', memoryMb: 513 }] }] },
  ]) {
    assert.equal((await call('/api/problems', { method: 'POST', user, body: { ...problemBody(`bad-${Math.random().toString(36).slice(2, 10)}`), testdata: invalidTestdata } })).response.status, 400)
  }
  assert.equal((await call('/api/problems', { method: 'POST', user, body: { ...problemBody('split-format'), samples: [{ input: 'example', output: 'example' }], cases: [{ input: 'x', output: 'y' }] } })).response.status, 400)
  assert.equal((await call('/api/problems', { method: 'POST', user, body: { ...problemBody('attachment-format'), attachments: [{ name: 'sample.in', content: 'x' }] } })).response.status, 400)
  const noCases = { files: [], groups: [{ id: 'g1', name: 'Empty', score: 100, mode: 'sum', dependsOn: [], cases: [] }], subtasks: false }
  const emptied = await call('/api/problems/author-problem/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 2, testdata: noCases } })
  assert.equal(emptied.response.status, 200)
  assert.equal(emptied.data.problem.hasTestdata, false)
  assert.equal((await call('/api/submissions', { method: 'POST', user, body: { problem: 'author-problem', language: 'cpp-native', source: 'int main(){}' } })).response.status, 400)
  assert.equal((await call('/api/problems/author-problem/delete', { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
  assert.equal((await call('/api/problems/author-problem')).response.status, 404)
  assert.equal((await call('/api/problems/author-problem/edit', { user: 'site-owner', owner: true })).response.status, 404)
  assert.equal((await call(`/api/discussions/${postId}/delete`, { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
})


test('problem edit permissions follow creator and owner without sharing or visibility controls', async () => {
  const slug = 'permission-regression'
  const testdata = { ...makeTestdata(), folders: ['cases', 'empty'] }
  const spoofedCreate = await call('/api/problems', { method: 'POST', user: 'perm-author', body: { ...problemBody(slug), testdata, created_by: 'site-owner', shared_with: ['perm-stranger'] } })
  assert.equal(spoofedCreate.response.status, 400)
  const created = await call('/api/problems', { method: 'POST', user: 'perm-author', body: { ...problemBody(slug), testdata } })
  assert.equal(created.response.status, 201)
  assert.equal(created.data.problem.canEdit, true)
  assert.equal('hidden' in created.data.problem, false)
  assert.equal((await call('/api/problems')).data.problems.some((problem) => problem.slug === slug), true)
  assert.equal((await call(`/api/problems/${slug}`, { user: 'perm-stranger' })).data.problem.canEdit, false)
  assert.equal((await call(`/api/problems/${slug}/edit`, { user: 'perm-stranger' })).response.status, 404)
  assert.equal((await call(`/api/problems/${slug}/edit`, { method: 'POST', user: 'perm-stranger', body: { ...editProblemBody(), revision: 1 } })).response.status, 403)
  assert.equal((await call(`/api/problems/${slug}/edit`)).response.status, 404)
  assert.equal((await call(`/api/problems/${slug}/edit`, { method: 'POST', body: { ...editProblemBody(), revision: 1 } })).response.status, 401)
  const creatorView = await call(`/api/problems/${slug}/edit`, { user: 'perm-author' })
  assert.equal(creatorView.response.status, 200)
  assert.deepEqual(creatorView.data.problem.testdata.folders, ['cases', 'empty'])
  const invalidFolders = { ...testdata, folders: ['cases', 'cases/1.in/subdir'] }
  assert.equal((await call(`/api/problems/${slug}/edit`, { method: 'POST', user: 'perm-author', body: { ...editProblemBody(), revision: 1, testdata: invalidFolders } })).response.status, 400)
  const invalidTimestamp = { ...testdata, files: testdata.files.map((file, index) => index ? file : { ...file, createdAt: 'not-a-timestamp' }) }
  assert.equal((await call(`/api/problems/${slug}/edit`, { method: 'POST', user: 'perm-author', body: { ...editProblemBody(), revision: 1, testdata: invalidTimestamp } })).response.status, 400)
  const spoof = await call(`/api/problems/${slug}/edit`, { method: 'POST', user: 'perm-author', body: { ...editProblemBody('Spoof attempt'), revision: 1, created_by: 'site-owner', shared_with: ['perm-stranger'] } })
  assert.equal(spoof.response.status, 400)
  const authorEdit = await call(`/api/problems/${slug}/edit`, { method: 'POST', user: 'perm-author', body: { ...editProblemBody('Creator edit'), revision: 1, testdata } })
  assert.equal(authorEdit.response.status, 200)
  assert.equal(authorEdit.data.problem.title, 'Creator edit')
  assert.equal((await call(`/api/problems/${slug}/edit`, { user: 'site-owner', owner: true })).response.status, 200)
  assert.equal((await call(`/api/problems/${slug}/delete`, { method: 'POST', user: 'perm-author', body: {} })).response.status, 403)
  assert.equal((await call(`/api/problems/${slug}/visibility`, { method: 'POST', user: 'site-owner', owner: true, body: { hidden: true } })).response.status, 404)
  assert.equal((await call('/api/problems/a-plus-b/edit', { user: 'perm-author' })).response.status, 404)
  assert.equal((await call(`/api/problems/${slug}/delete`, { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
})

test('problem edits repoint pending practice and batch data before old objects are removed; hard delete cleans dependents', async () => {
  await call('/api/problems')
  const created = await call('/api/problems', { method: 'POST', user: 'cleanup-author', body: problemBody('cleanup-problem') })
  assert.equal(created.response.status, 201)
  const problemId = db.prepare('SELECT id,cases_key FROM problems WHERE slug=?').get('cleanup-problem').id
  const oldKey = db.prepare('SELECT cases_key FROM problems WHERE id=?').get(problemId).cases_key

  const practice = await call('/api/submissions', { method: 'POST', user: 'cleanup-practice', body: { problem: 'cleanup-problem', language: 'cpp-native', source: 'int main(){}' } })
  assert.equal(practice.response.status, 201)
  assert.equal(practice.data.submission.status, 'queued')
  assert.equal(db.prepare('SELECT cases_key FROM submissions WHERE id=?').get(practice.data.submission.id).cases_key, oldKey)

  const batch = await call('/api/batches', { method: 'POST', user: 'cleanup-batch-author', body: {
    name: 'Cleanup batch',
    problems: [{ slug: 'cleanup-problem', label: 'A' }],
    programs: [{ name: 'Cleanup entrant', label: 'A', path: 'cleanup.cpp', source: 'int main(){}' }],
    skipped: [],
  } })
  assert.equal(batch.response.status, 201, JSON.stringify(batch.data))
  const batchId = batch.data.batch.id
  assert.equal(db.prepare('SELECT cases_key FROM batch_problems WHERE batch_id=? AND problem_id=?').get(batchId, problemId).cases_key, oldKey)
  const programSubmission = db.prepare('SELECT submission_id FROM batch_programs WHERE batch_id=?').get(batchId).submission_id
  assert.equal(db.prepare('SELECT cases_key FROM submissions WHERE id=?').get(programSubmission).cases_key, oldKey)

  const updated = await call('/api/problems/cleanup-problem/edit', { method: 'POST', user: 'site-owner', owner: true, body: { ...editProblemBody('Updated cleanup problem'), revision: 1, testdata: makeTestdata('3 4\n', '7\n') } })
  assert.equal(updated.response.status, 200)
  const newKey = db.prepare('SELECT cases_key FROM problems WHERE id=?').get(problemId).cases_key
  assert.notEqual(newKey, oldKey)
  assert.equal(db.prepare('SELECT cases_key FROM submissions WHERE id=?').get(practice.data.submission.id).cases_key, newKey)
  assert.equal(db.prepare('SELECT cases_key FROM submissions WHERE id=?').get(programSubmission).cases_key, newKey)
  assert.equal(db.prepare('SELECT cases_key FROM batch_problems WHERE batch_id=? AND problem_id=?').get(batchId, problemId).cases_key, newKey)
  assert.equal(env.BUCKET.objects.has(oldKey), false)
  assert.equal(env.BUCKET.objects.has(newKey), true)

  assert.equal((await call('/api/problems/cleanup-problem/delete', { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
  assert.equal(db.prepare('SELECT 1 FROM problems WHERE id=?').get(problemId), undefined)
  assert.equal(db.prepare('SELECT 1 FROM submissions WHERE problem_id=?').get(problemId), undefined)
  assert.equal(db.prepare('SELECT 1 FROM batch_problems WHERE problem_id=?').get(problemId), undefined)
  assert.equal(db.prepare('SELECT 1 FROM batch_programs WHERE batch_id=?').get(batchId), undefined)
  assert.equal(env.BUCKET.objects.has(newKey), false)
  assert.equal((await call('/api/problems/a-plus-b')).response.status, 200)
})

test('batch creation validates aliases, isolates actors, exposes private source only to its owner and owner', async () => {
  await call('/api/problems')
  const invalid = await call('/api/batches', { method: 'POST', user: 'batch-author', body: { ...batchBody('invalid', 'Alice', '../escape.cpp') } })
  assert.equal(invalid.response.status, 400)
  const duplicate = await call('/api/batches', { method: 'POST', user: 'batch-author', body: { ...batchBody('duplicate', 'Alice', 'same'), programs: [{ name: 'Alice', label: 'A', path: 'same.cpp', source: 'int main(){}' }, { name: 'Bob', label: 'A', path: 'SAME.CPP', source: 'int main(){}' }] } })
  assert.equal(duplicate.response.status, 400)
  const aliasCollision = await call('/api/batches', { method: 'POST', user: 'batch-author', body: { name: 'bad aliases', problems: [{ slug: 'a-plus-b', label: 'Q1' }, { slug: 'echo-line', label: 'q1' }], programs: [{ name: 'Alice', label: 'Q1', path: 'alice.cpp', source: 'int main(){}' }], skipped: [] } })
  assert.equal(aliasCollision.response.status, 400)
  const first = await call('/api/batches', { method: 'POST', user: 'batch-author', body: { name: 'Author batch', problems: [{ slug: 'a-plus-b', label: 'A' }, { slug: 'echo-line', label: 'B' }], programs: [{ name: '张三', label: 'A', path: '12月 训练.zip/模拟/张三/SUM.CPP', source: 'int main(){}' }, { name: '李四', label: 'B', path: '12月 训练.zip/李四/tree/tree.cpp', source: 'int main(){}' }], skipped: [] } })
  assert.equal(first.response.status, 201, JSON.stringify(first.data))
  const batchId = first.data.batch.id
  const programId = db.prepare('SELECT id FROM batch_programs WHERE batch_id=?').get(batchId).id
  const second = await call('/api/batches', { method: 'POST', user: 'second-author', body: batchBody('Second batch', 'Bob', 'bob') })
  assert.equal(second.response.status, 201)
  assert.equal((await call(`/api/batches/${batchId}`, { user: 'second-author' })).response.status, 404)
  assert.equal((await call(`/api/batches/${batchId}/programs/${programId}`, { user: 'second-author' })).response.status, 404)
  const privateDetail = await call(`/api/batches/${batchId}/programs/${programId}`, { user: 'batch-author' })
  assert.equal(privateDetail.response.status, 200)
  assert.match(privateDetail.data.program.source, /int main/)
  assert.equal((await call(`/api/batches/${batchId}`, { user: 'site-owner', owner: true })).response.status, 200)

  const poll = await nativeCall('poll', pollBody)
  assert.equal(poll.response.status, 200)
  assert.ok(poll.data.job)
  const job = poll.data.job
  const report = await nativeCall('finish', { id: job.id, leaseToken: job.leaseToken, result: { verdict: 'AC', score: 100, cases: job.tests.map(() => ({ verdict: 'AC', timeMs: 1 })) } })
  assert.equal(report.response.status, 200)
  const nextJob = (await nativeCall('poll', pollBody)).data.job
  assert.ok(nextJob)
  assert.notEqual(nextJob.id, job.id)
  assert.equal((await nativeCall('finish', { id: nextJob.id, leaseToken: nextJob.leaseToken, result: { verdict: 'AC', score: 100, cases: nextJob.tests.map(() => ({ verdict: 'AC', timeMs: 1 })) } })).response.status, 200)
  const detail = await call(`/api/batches/${batchId}`, { user: 'batch-author' })
  assert.equal(detail.response.status, 200)
  assert.equal(detail.data.rows.length, 2)
  assert.deepEqual(new Set(db.prepare('SELECT path FROM batch_programs WHERE batch_id=?').all(batchId).map((row) => row.path)), new Set(['12月 训练.zip/模拟/张三/SUM.CPP', '12月 训练.zip/李四/tree/tree.cpp']))
  assert.deepEqual(new Set(detail.data.rows.map((row) => row.name)), new Set(['张三', '李四']))
  assert.equal(detail.data.rows[0].score, 100)

  assert.equal((await call(`/api/batches/${batchId}/rename`, { method: 'POST', user: 'batch-author', body: { name: 'forbidden' } })).response.status, 403)
  assert.equal((await call(`/api/batches/${batchId}/rename`, { method: 'POST', user: 'site-owner', owner: true, body: { name: 'Renamed' } })).response.status, 200)
  const submissions = await call('/api/submissions')
  assert.ok(!submissions.data.submissions.some((row) => db.prepare('SELECT 1 FROM batch_programs WHERE submission_id=?').get(row.id)))
  assert.equal((await call(`/api/batches/${second.data.batch.id}/stop`, { method: 'POST', user: 'second-author', body: {} })).response.status, 403)
  assert.equal((await call(`/api/batches/${second.data.batch.id}/delete`, { method: 'POST', user: 'second-author', body: {} })).response.status, 403)
  const stopped = await call(`/api/batches/${second.data.batch.id}/stop`, { method: 'POST', user: 'site-owner', owner: true, body: {} })
  assert.equal(stopped.response.status, 200)
  const afterStop = await nativeCall('poll', pollBody)
  assert.ok(!afterStop.data.job || afterStop.data.job.id !== db.prepare('SELECT submission_id FROM batch_programs WHERE batch_id=?').get(second.data.batch.id).submission_id)
  assert.equal((await call(`/api/batches/${second.data.batch.id}/delete`, { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
  assert.equal((await call(`/api/batches/${second.data.batch.id}`, { user: 'site-owner', owner: true })).response.status, 404)
})

test('practice submissions reject scope selectors and remain separate from batch work', async () => {
  await call('/api/problems')
  const rejected = await call('/api/submissions', { method: 'POST', user: 'practice-user', body: { problem: 'a-plus-b', language: 'cpp-native', source: 'int main(){}', scope: 'batch' } })
  assert.equal(rejected.response.status, 400)
  const accepted = await call('/api/submissions', { method: 'POST', user: 'practice-user', body: { problem: 'a-plus-b', language: 'cpp-native', source: '#include <iostream>\nint main(){int a,b;std::cin>>a>>b;std::cout<<a+b;}' } })
  assert.equal(accepted.response.status, 201, JSON.stringify(accepted.data))
  const sid = accepted.data.submission.id
  const detail = await call(`/api/submissions/${sid}`)
  assert.equal(detail.response.status, 200)
  assert.equal(detail.data.submission.source.includes('iostream'), true)
  const concurrent = await Promise.all([nativeCall('poll', pollBody), nativeCall('poll', pollBody)])
  const claimed = concurrent.map((result) => result.data.job).filter(Boolean)
  assert.equal(claimed.length, 1)
  const poll = { data: { job: claimed[0] } }
  assert.equal(poll.data.job.id, sid)
  db.prepare('UPDATE submissions SET lease_until=1 WHERE id=?').run(sid)
  const reclaimed = await nativeCall('poll', pollBody)
  assert.equal(reclaimed.data.job.id, sid)
  assert.notEqual(reclaimed.data.job.leaseToken, poll.data.job.leaseToken)
  assert.equal((await nativeCall('finish', { id: sid, leaseToken: poll.data.job.leaseToken, result: { verdict: 'WA', score: 0, cases: poll.data.job.tests.map(() => ({ verdict: 'WA', timeMs: 2 })) } })).response.status, 409)
  assert.equal((await nativeCall('finish', { id: sid, leaseToken: reclaimed.data.job.leaseToken, result: { verdict: 'WA', score: 0, cases: reclaimed.data.job.tests.map(() => ({ verdict: 'WA', timeMs: 2 })) } })).response.status, 200)
  const listed = await call('/api/submissions')
  assert.ok(listed.data.submissions.some((row) => row.id === sid))
  assert.equal((await call('/api/submissions?scope=contest', { user: 'practice-user' })).response.status, 400)
})

test('output-only answers are judged offline and idempotent practice submissions replay safely', async () => {
  await call('/api/problems')
  const body = { problem: 'capital-answer', language: 'output-only', source: JSON.stringify('Paris\n') }
  const first = await call('/api/submissions', { method: 'POST', user: 'output-user', headers: { 'idempotency-key': 'offline-answer' }, body })
  assert.equal(first.response.status, 201)
  assert.equal(first.data.submission.verdict, 'AC')
  const replay = await call('/api/submissions', { method: 'POST', user: 'output-user', headers: { 'idempotency-key': 'offline-answer' }, body })
  assert.equal(replay.response.status, 200)
  assert.equal(replay.data.submission.id, first.data.submission.id)
  const conflict = await call('/api/submissions', { method: 'POST', user: 'output-user', headers: { 'idempotency-key': 'offline-answer' }, body: { ...body, source: JSON.stringify('Lyon\n') } })
  assert.equal(conflict.response.status, 409)
  assert.equal((await nativeCall('poll', pollBody)).data.job, null)
})

test('per-user native queue cap rejects excess queued submissions', async () => {
  await call('/api/problems')
  await call('/api/me', { user: 'queue-cap-user' })
  const uid = db.prepare('SELECT auth_id FROM users WHERE auth_id=?').get('queue-cap-user').auth_id
  const problem = db.prepare('SELECT id,cases_key FROM problems WHERE slug=?').get('a-plus-b')
  for (let i = 0; i < 10; i++) db.prepare('INSERT INTO submissions(id,user_id,problem_id,language,source_key,status,created_at,updated_at,scope,batch_id,cases_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(`queue-cap-${i}`, uid, problem.id, 'cpp-native', `source/queue-cap-${i}`, 'queued', new Date().toISOString(), new Date().toISOString(), 'practice', null, problem.cases_key)
  const capped = await call('/api/submissions', { method: 'POST', user: 'queue-cap-user', body: { problem: 'a-plus-b', language: 'cpp-native', source: 'int main(){}' } })
  assert.equal(capped.response.status, 429)
  db.prepare("DELETE FROM submissions WHERE id LIKE 'queue-cap-%'").run()
})

test('retired API routes return not found', async () => {
  assert.equal((await call('/api/admin/users', { user: 'route-check' })).response.status, 404)
  for (const url of ['/api/contests', '/api/contests/00000000-0000-0000-0000-000000000001/submissions', '/api/statistics', '/api/scoreboard', '/api/drive', '/api/drive/uploads', '/api/drive-shares', '/api/pastebin', '/api/me/pastebin', '/api/blogs'])
    assert.equal((await call(url, { user: 'route-check' })).response.status, 404, url)
})

test('deleting a seeded problem is permanent and later seeding does not restore it', async () => {
  await call('/api/problems')
  assert.equal((await call('/api/problems/a-plus-b')).response.status, 200)
  assert.equal((await call('/api/problems/a-plus-b/delete', { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
  await call('/api/problems')
  assert.equal((await call('/api/problems/a-plus-b')).response.status, 404)
  assert.equal(db.prepare('SELECT 1 FROM problems WHERE slug=?').get('a-plus-b'), undefined)
})


test('hard deleting one problem preserves unrelated batch entries, submissions, and sources', async () => {
  await call('/api/problems')
  const suffix = Math.random().toString(36).slice(2, 10)
  const slugs = [`delete-isolation-a-${suffix}`, `delete-isolation-b-${suffix}`]
  for (const slug of slugs) {
    const created = await call('/api/problems', { method: 'POST', user: `delete-owner-${suffix}`, body: problemBody(slug) })
    assert.equal(created.response.status, 201)
  }
  const problems = slugs.map((slug) => db.prepare('SELECT id,cases_key FROM problems WHERE slug=?').get(slug))
  const batch = await call('/api/batches', { method: 'POST', user: `delete-batch-${suffix}`, body: {
    name: `Delete isolation ${suffix}`,
    problems: slugs.map((slug, i) => ({ slug, label: `P${i + 1}` })),
    programs: slugs.map((slug, i) => ({ name: `Entrant ${i + 1}`, label: `P${i + 1}`, path: `source-${i + 1}.cpp`, source: `// ${slug}\nint main(){}` })),
    skipped: [],
  } })
  assert.equal(batch.response.status, 201, JSON.stringify(batch.data))
  const batchId = batch.data.batch.id
  const entries = db.prepare('SELECT problem_id,cases_key FROM batch_problems WHERE batch_id=? ORDER BY problem_id').all(batchId)
  const programs = db.prepare('SELECT id,submission_id,source_key,path FROM batch_programs WHERE batch_id=? ORDER BY path').all(batchId)
  assert.equal(entries.length, 2)
  assert.equal(programs.length, 2)
  const removed = problems[0]
  const survivor = problems[1]
  const removedProgram = programs.find((row) => row.path === 'source-1.cpp')
  const survivorProgram = programs.find((row) => row.path === 'source-2.cpp')
  assert.ok(env.BUCKET.objects.has(removedProgram.source_key))
  assert.ok(env.BUCKET.objects.has(survivorProgram.source_key))

  assert.equal((await call(`/api/problems/${slugs[0]}/delete`, { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
  assert.equal(db.prepare('SELECT 1 FROM batch_problems WHERE batch_id=? AND problem_id=?').get(batchId, removed.id), undefined)
  assert.ok(db.prepare('SELECT 1 FROM batch_problems WHERE batch_id=? AND problem_id=?').get(batchId, survivor.id))
  assert.equal(db.prepare('SELECT 1 FROM submissions WHERE id=?').get(removedProgram.submission_id), undefined)
  assert.ok(db.prepare('SELECT 1 FROM submissions WHERE id=?').get(survivorProgram.submission_id))
  assert.equal(db.prepare('SELECT 1 FROM batch_programs WHERE id=?').get(removedProgram.id), undefined)
  assert.ok(db.prepare('SELECT 1 FROM batch_programs WHERE id=?').get(survivorProgram.id))
  assert.equal(env.BUCKET.objects.has(removedProgram.source_key), false)
  assert.equal(env.BUCKET.objects.has(survivorProgram.source_key), true)
  assert.equal((await call(`/api/problems/${slugs[1]}/delete`, { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
})


test('problem data chunks are byte exact and accessible only after authorized attachment', async () => {
  const user = 'chunk-author'
  assert.equal((await call('/api/problem-data', { method: 'POST', body: { data: 'eA==' } })).response.status, 401)
  const uploaded = await call('/api/problem-data', { method: 'POST', user, body: { data: 'AP+A' } })
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data))
  assert.deepEqual(uploaded.data, { id: uploaded.data.id, bytes: 3 })
  const id = uploaded.data.id
  const problem = await call('/api/problems', { method: 'POST', user, body: problemBody('chunk-authorization') })
  assert.equal(problem.response.status, 201, JSON.stringify(problem.data))
  const manifest = { files: [{ path: 'cases/1.in', content: '', chunks: [{ id, bytes: 3 }] }, { path: 'cases/1.out', content: 'ok' }], groups: [{ id: 'g1', name: 'Basic', score: 100, mode: 'sum', dependsOn: [], cases: [{ input: 'cases/1.in', output: 'cases/1.out' }] }], subtasks: false }
  const edited = await call('/api/problems/chunk-authorization/edit', { method: 'POST', user: 'other-author', body: { ...editProblemBody(), revision: 1, testdata: manifest } })
  assert.equal(edited.response.status, 403)
  const forged = structuredClone(manifest); forged.files[0].chunks[0].bytes = 4
  assert.equal((await call('/api/problems/chunk-authorization/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 1, testdata: forged } })).response.status, 400)
  const otherProblem = await call('/api/problems', { method: 'POST', user: 'other-author', body: problemBody('other-chunk-authorization') })
  assert.equal(otherProblem.response.status, 201)
  assert.equal((await call('/api/problems/other-chunk-authorization/edit', { method: 'POST', user: 'other-author', body: { ...editProblemBody(), revision: 1, testdata: manifest } })).response.status, 400)
  const attached = await call('/api/problems/chunk-authorization/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 1, testdata: manifest } })
  assert.equal(attached.response.status, 200, JSON.stringify(attached.data))
  const ownerPart = await worker.fetch(request(`/api/problem-data/${id}`, { user }), env)
  assert.equal(ownerPart.status, 200)
  assert.deepEqual(new Uint8Array(await ownerPart.arrayBuffer()), new Uint8Array([0, 255, 128]))
  assert.equal((await worker.fetch(request(`/api/problem-data/${id}`, { user: 'stranger' }), env)).status, 404)
  const ownerAccess = await worker.fetch(request(`/api/problem-data/${id}`, { user: 'site-owner', owner: true }), env)
  assert.equal(ownerAccess.status, 200)
  assert.equal((await call('/api/problems/chunk-authorization/delete', { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
  assert.equal(db.prepare('SELECT 1 FROM testdata_parts WHERE id=?').get(id), undefined)
})

test('practice and batch submissions accept exactly 100 KiB UTF-8 sources and reject one byte over', async () => {
  const problem = await call('/api/problems', { method: 'POST', user: 'size-problem-owner', body: problemBody('source-limit') })
  assert.equal(problem.response.status, 201)
  const exact = 'a'.repeat(102400)
  const over = 'a'.repeat(102399) + 'é'
  const exactPractice = await call('/api/submissions', { method: 'POST', user: 'size-practice', headers: { 'idempotency-key': 'source-exact' }, body: { problem: 'source-limit', language: 'cpp-native', source: exact } })
  assert.equal(exactPractice.response.status, 201)
  const overPractice = await call('/api/submissions', { method: 'POST', user: 'size-practice-over', body: { problem: 'source-limit', language: 'cpp-native', source: over } })
  assert.equal(overPractice.response.status, 400)
  const makeBatch = source => ({ name: 'Source boundary', problems: [{ slug: 'source-limit', label: 'A' }], programs: [{ name: 'Entrant', label: 'A', path: 'entrant.cpp', source }], skipped: [] })
  const exactBatch = await call('/api/batches', { method: 'POST', user: 'size-batch', body: makeBatch(exact) })
  assert.equal(exactBatch.response.status, 201, JSON.stringify(exactBatch.data))
  const overBatch = await call('/api/batches', { method: 'POST', user: 'size-batch-over', body: makeBatch(over) })
  assert.equal(overBatch.response.status, 400)
})

test('multipart batch upload appends pages, finalizes once, and enforces path and actor rules', async () => {
  const createdProblem = await call('/api/problems', { method: 'POST', user: 'multipart-problem-owner', body: problemBody('multipart-problem') })
  assert.equal(createdProblem.response.status, 201)
  const firstPage = await call('/api/batches', { method: 'POST', user: 'multipart-author', body: {
    name: 'Multipart batch', problems: [{ slug: 'multipart-problem', label: 'A' }],
    programs: [{ name: 'One', label: 'A', path: 'one.cpp', source: 'int main(){}' }], skipped: [], more: true,
  } })
  assert.equal(firstPage.response.status, 201, JSON.stringify(firstPage.data))
  const id = firstPage.data.batch.id
  assert.equal((await call(`/api/batches/${id}/cancel-upload`, { method: 'POST', user: 'multipart-stranger', body: {} })).response.status, 404)
  assert.equal((await call(`/api/batches/${id}/append`, { method: 'POST', user: 'multipart-stranger', body: { programs: [{ name: 'Two', label: 'A', path: 'two.cpp', source: 'int main(){}' }], more: false } })).response.status, 404)
  const firstSource = db.prepare('SELECT source_key FROM batch_programs WHERE batch_id=?').get(id).source_key
  const finished = await call(`/api/batches/${id}/append`, { method: 'POST', user: 'multipart-author', body: { programs: [{ name: 'Two', label: 'A', path: 'two.cpp', source: 'int main(){}' }], more: false } })
  assert.equal(finished.response.status, 200, JSON.stringify(finished.data))
  const row = db.prepare('SELECT entrant_count,test_count,uploading FROM batches WHERE id=?').get(id)
  assert.equal(row.entrant_count, 2)
  assert.equal(row.test_count, 2)
  assert.equal(row.uploading, 0)
  assert.equal((await call(`/api/batches/${id}/cancel-upload`, { method: 'POST', user: 'multipart-author', body: {} })).response.status, 404)
  assert.equal((await call(`/api/batches/${id}/append`, { method: 'POST', user: 'multipart-author', body: { programs: [{ name: 'Three', label: 'A', path: 'three.cpp', source: 'int main(){}' }], more: false } })).response.status, 409)
  const cancelStart = await call('/api/batches', { method: 'POST', user: 'cancel-owner', body: { name: 'Cancel upload', problems: [{ slug: 'multipart-problem', label: 'A' }], programs: [{ name: 'Temporary', label: 'A', path: 'temporary.cpp', source: 'int main(){}' }], skipped: [], more: true } })
  assert.equal(cancelStart.response.status, 201)
  const cancelId = cancelStart.data.batch.id
  const cancelSource = db.prepare('SELECT source_key FROM batch_programs WHERE batch_id=?').get(cancelId).source_key
  assert.equal((await call(`/api/batches/${cancelId}/cancel-upload`, { method: 'POST', user: 'other-user', body: {} })).response.status, 404)
  assert.equal((await call(`/api/batches/${cancelId}/cancel-upload`, { method: 'POST', user: 'cancel-owner', body: {} })).response.status, 200)
  assert.equal(env.BUCKET.objects.has(cancelSource), false)
  const limitStart = await call('/api/batches', { method: 'POST', user: 'limit-owner', body: { name: 'Limit upload', problems: [{ slug: 'multipart-problem', label: 'A' }], programs: [{ name: 'Limit one', label: 'A', path: 'limit-one.cpp', source: 'int main(){}' }], skipped: [], more: true } })
  assert.equal(limitStart.response.status, 201)
  const limitId = limitStart.data.batch.id
  db.prepare('UPDATE batches SET entrant_count=999999,test_count=9999999999 WHERE id=?').run(limitId)
  const boundaryAppend = await call(`/api/batches/${limitId}/append`, { method: 'POST', user: 'limit-owner', body: { programs: [{ name: 'Limit two', label: 'A', path: 'limit-two.cpp', source: 'int main(){}' }], more: true } })
  assert.equal(boundaryAppend.response.status, 200, JSON.stringify(boundaryAppend.data))
  db.prepare('UPDATE batches SET entrant_count=1000000,test_count=10000000000 WHERE id=?').run(limitId)
  assert.equal((await call(`/api/batches/${limitId}/append`, { method: 'POST', user: 'limit-owner', body: { programs: [{ name: 'Limit three', label: 'A', path: 'limit-three.cpp', source: 'int main(){}' }], more: false } })).response.status, 400)
  const duplicateStart = await call('/api/batches', { method: 'POST', user: 'multipart-author-2', body: {
    name: 'Duplicate path', problems: [{ slug: 'multipart-problem', label: 'A' }],
    programs: [{ name: 'Alpha', label: 'A', path: 'same.cpp', source: 'int main(){}' }], skipped: [], more: true,
  } })
  assert.equal(duplicateStart.response.status, 201)
  assert.equal((await call(`/api/batches/${duplicateStart.data.batch.id}/append`, { method: 'POST', user: 'multipart-author-2', body: { programs: [{ name: 'Beta', label: 'A', path: 'SAME.cpp', source: 'int main(){}' }], more: false } })).response.status, 400)
})


test('multipart batch pagination keeps all 101 entrants, ranks ties, and searches across pages', async () => {
  const names = Array.from({ length: 101 }, (_, i) => `Paged Entrant ${String(i + 1).padStart(3, '0')}`)
  const makePrograms = (start, count) => names.slice(start, start + count).map((name, i) => ({ name, label: 'A', path: `entrant-${start + i + 1}.cpp`, source: 'int main(){}' }))
  const start = await call('/api/batches', { method: 'POST', user: 'paging-owner', body: { name: 'Page all entrants', problems: [{ slug: 'multipart-problem', label: 'A' }], programs: makePrograms(0, 50), skipped: [], more: true } })
  assert.equal(start.response.status, 201, JSON.stringify(start.data))
  const id = start.data.batch.id
  const second = await call(`/api/batches/${id}/append`, { method: 'POST', user: 'paging-owner', body: { programs: makePrograms(50, 50), more: true } })
  assert.equal(second.response.status, 200, JSON.stringify(second.data))
  const third = await call(`/api/batches/${id}/append`, { method: 'POST', user: 'paging-owner', body: { programs: makePrograms(100, 1), more: false } })
  assert.equal(third.response.status, 200, JSON.stringify(third.data))
  const page1 = await call(`/api/batches/${id}?page=1`, { user: 'paging-owner' })
  const page2 = await call(`/api/batches/${id}?page=2`, { user: 'paging-owner' })
  assert.equal(page1.data.rows.length, 100)
  assert.equal(page2.data.rows.length, 1)
  assert.equal(page1.data.entrantTotal, 101)
  assert.equal(page2.data.entrantTotal, 101)
  assert.ok(page1.data.rows.every(row => row.rank === 1))
  assert.equal(page1.data.progress[0].total, 101)
  assert.equal(page2.data.progress[0].total, 101)
  const searched = await call(`/api/batches/${id}?q=Paged%20Entrant%20101`, { user: 'paging-owner' })
  assert.equal(searched.data.entrantTotal, 1)
  assert.equal(searched.data.rows.length, 1)
  assert.equal(searched.data.rows[0].name, names[100])
})

test('large chunk-backed testdata exceeds 8 MiB, validates actual chunk bytes, and cleans unreferenced parts', async () => {
  const user = 'large-chunk-author'
  const chunkBytes = 4 * 1024 * 1024
  const encoded = Buffer.alloc(chunkBytes, 0x61).toString('base64')
  const uploaded = await call('/api/problem-data', { method: 'POST', user, body: { data: encoded } })
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data))
  assert.equal(uploaded.data.bytes, chunkBytes)
  const id = uploaded.data.id
  const problem = await call('/api/problems', { method: 'POST', user, body: problemBody('large-chunk-problem') })
  assert.equal(problem.response.status, 201, JSON.stringify(problem.data))
  const files = [1, 2, 3].map(n => ({ path: `cases/${n}.in`, content: '', chunks: [{ id, bytes: chunkBytes }] }))
  files.push({ path: 'cases/1.out', content: 'ok' })
  const testdata = { files, groups: [{ id: 'g1', name: 'Large', score: 100, mode: 'sum', dependsOn: [], cases: [{ input: 'cases/1.in', output: 'cases/1.out' }, { input: 'cases/2.in', output: 'cases/1.out' }, { input: 'cases/3.in', output: 'cases/1.out' }] }], subtasks: false }
  const edited = await call('/api/problems/large-chunk-problem/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 1, testdata } })
  assert.equal(edited.response.status, 200, JSON.stringify(edited.data))
  const partKey = `testdata-parts/${id}`
  assert.equal(env.BUCKET.objects.get(partKey).byteLength, chunkBytes)
  const accessible = await worker.fetch(request(`/api/problem-data/${id}`, { user }), env)
  assert.equal(accessible.status, 200)
  assert.equal(Number(accessible.headers.get('content-length')), chunkBytes)
  assert.equal((await accessible.arrayBuffer()).byteLength, chunkBytes)
  const badUpload = await call('/api/problem-data', { method: 'POST', user, body: { data: Buffer.alloc(chunkBytes + 1, 0x61).toString('base64') } })
  assert.equal(badUpload.response.status, 400)
  const forged = structuredClone(testdata)
  forged.files[0].chunks[0].bytes = chunkBytes - 1
  assert.equal((await call('/api/problems/large-chunk-problem/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 2, testdata: forged } })).response.status, 400)
  const oversized = structuredClone(testdata)
  oversized.files[0].chunks = Array.from({ length: 256 }, (_, i) => ({ id, bytes: chunkBytes }))
  oversized.files.push({ path: 'cases/extra.in', content: 'x' })
  assert.equal((await call('/api/problems/large-chunk-problem/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 2, testdata: oversized } })).response.status, 400)
  const noChunkRefs = { files: [{ path: 'cases/1.in', content: 'x' }, { path: 'cases/1.out', content: 'ok' }], groups: [{ id: 'g1', name: 'Small', score: 100, mode: 'sum', dependsOn: [], cases: [{ input: 'cases/1.in', output: 'cases/1.out' }] }], subtasks: false }
  const removed = await call('/api/problems/large-chunk-problem/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 2, testdata: noChunkRefs } })
  assert.equal(removed.response.status, 200, JSON.stringify(removed.data))
  assert.equal(env.BUCKET.objects.has(partKey), false)
  assert.equal(db.prepare('SELECT 1 FROM testdata_parts WHERE id=?').get(id), undefined)
})

test('native asset protocol leases test chunks and recomputes group scores on the server', async () => {
  const user = 'asset-worker-author'
  const chunkData = Buffer.from('1 2\n')
  const uploaded = await call('/api/problem-data', { method: 'POST', user, body: { data: chunkData.toString('base64') } })
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data))
  const chunkId = uploaded.data.id
  const created = await call('/api/problems', { method: 'POST', user, body: problemBody('asset-worker-problem') })
  assert.equal(created.response.status, 201, JSON.stringify(created.data))
  const testdata = {
    files: [
      { path: 'cases/1.in', content: '', chunks: [{ id: chunkId, bytes: chunkData.byteLength }] },
      { path: 'cases/1.out', content: '3\n' },
      { path: 'cases/2.in', content: '4 5\n' },
      { path: 'cases/2.out', content: '9\n' },
    ],
    groups: [{
      id: 'partial', name: 'Partial score', score: 100, mode: 'sum',
      timeMs: 300, memoryMb: 64, dependsOn: [],
      cases: [
        { input: 'cases/1.in', output: 'cases/1.out', timeMs: 120, memoryMb: 48 },
        { input: 'cases/2.in', output: 'cases/2.out' },
      ],
    }],
    subtasks: false,
  }
  const saved = await call('/api/problems/asset-worker-problem/edit', {
    method: 'POST', user,
    body: { ...editProblemBody(), revision: 1, testdata },
  })
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data))
  const submitted = await call('/api/submissions', {
    method: 'POST', user: 'asset-worker-runner',
    body: { problem: 'asset-worker-problem', language: 'cpp-native', source: '#include <iostream>\nint main(){int a,b;std::cin>>a>>b;std::cout<<a+b<<"\n";}' },
  })
  assert.equal(submitted.response.status, 201, JSON.stringify(submitted.data))
  const submissionId = submitted.data.submission.id
  db.prepare('UPDATE submissions SET created_at=? WHERE id=?').run('1999-01-01T00:00:00.000Z', submissionId)

  let claimed
  for (let attempt = 0; attempt < 50; attempt++) {
    claimed = await nativeCall('poll', assetPollBody)
    assert.equal(claimed.response.status, 200)
    if (claimed.data.job?.id === submissionId) break
    if (claimed.data.job) {
      const count = claimed.data.job.testdata?.groups.reduce((sum, group) => sum + group.cases.length, 0) ?? claimed.data.job.tests?.length ?? 0
      await nativeCall('finish', {
        id: claimed.data.job.id,
        leaseToken: claimed.data.job.leaseToken,
        result: { verdict: 'AC', score: 100, cases: Array.from({ length: count }, () => ({ verdict: 'AC', timeMs: 1 })) },
      })
    }
  }
  const job = claimed.data.job
  assert.ok(job)
  assert.equal(job.id, submissionId)
  assert.equal(job.tests, undefined)
  assert.equal(job.testdata.files[0].chunks[0].id, chunkId)
  assert.equal(job.testdata.groups[0].timeMs, 300)
  assert.equal(job.testdata.groups[0].memoryMb, 64)
  assert.equal(job.testdata.groups[0].cases[0].timeMs, 120)
  assert.equal(job.testdata.groups[0].cases[0].memoryMb, 48)

  const headers = {
    'X-HsOJ-Node': nodeToken,
    'X-HsOJ-Job': job.id,
    'X-HsOJ-Lease-Token': job.leaseToken,
  }
  const chunkResponse = await worker.fetch(request('/api/native/chunks/' + chunkId, { headers }), env)
  assert.equal(chunkResponse.status, 200)
  assert.deepEqual(Buffer.from(await chunkResponse.arrayBuffer()), chunkData)
  assert.match(chunkResponse.headers.get('x-hsoj-sha256') || '', /^[a-f0-9]{64}$/)
  const foreignNode = await worker.fetch(request('/api/native/chunks/' + chunkId, { headers: { ...headers, 'X-HsOJ-Node-Id': 'other-node' } }), env)
  assert.equal(foreignNode.status, 409)
  const wrongLease = await worker.fetch(request('/api/native/chunks/' + chunkId, {
    headers: { ...headers, 'X-HsOJ-Lease-Token': 'not-the-lease' },
  }), env)
  assert.equal(wrongLease.status, 409)

  const incomplete = await nativeCall('finish', {
    id: job.id,
    leaseToken: job.leaseToken,
    result: { verdict: 'AC', score: 100, cases: [{ verdict: 'AC', timeMs: 1 }] },
  })
  assert.equal(incomplete.response.status, 400)

  const finished = await nativeCall('finish', {
    id: job.id,
    leaseToken: job.leaseToken,
    result: {
      verdict: 'WA', score: 0,
      groups: [{ name: 'untrusted', score: 999 }],
      cases: [
        { verdict: 'AC', timeMs: 1, memoryKb: 1024, input: 'secret input', output: 'secret output', artifact: 'private' },
        { verdict: 'WA', timeMs: 2, memoryKb: 2048, input: 'secret input', output: 'secret output', artifact: 'private' },
      ],
    },
  })
  assert.equal(finished.response.status, 200, JSON.stringify(finished.data))
  const stored = db.prepare('SELECT verdict,score,result_json FROM submissions WHERE id=?').get(submissionId)
  assert.equal(stored.verdict, 'WA')
  assert.equal(stored.score, 50)
  const result = JSON.parse(stored.result_json)
  assert.equal(result.score, 50)
  assert.equal(result.verdict, 'WA')
  assert.equal(result.cases[0].memoryKb, 1024)
  assert.equal(result.cases[1].memoryKb, 2048)
  assert.deepEqual(result.groups, [{ name: 'Partial score', score: 50, maxScore: 100, count: 2 }])
  assert.equal(JSON.stringify(result).includes('secret input'), false)
  assert.equal(JSON.stringify(result).includes('secret output'), false)
  assert.equal(JSON.stringify(result).includes('private'), false)
  assert.equal(JSON.stringify(result).includes('untrusted'), false)
  const detail = await call('/api/submissions/' + submissionId, { user: 'asset-worker-runner' })
  assert.equal(detail.data.submission.result.cases[0].memoryKb, 1024)
  assert.deepEqual(detail.data.submission.result.groups, result.groups)
  assert.equal(JSON.stringify(detail.data.submission.result).includes('secret input'), false)
})

test('native claim expands large chunk-backed cases into plain JSON tests', async () => {
  const user = 'chunk-claim-author'
  const chunkBytes = 4 * 1024 * 1024
  const data = Buffer.alloc(chunkBytes, 0x78).toString('base64')
  const uploaded = await call('/api/problem-data', { method: 'POST', user, body: { data } })
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data))
  const id = uploaded.data.id
  const created = await call('/api/problems', { method: 'POST', user, body: problemBody('chunk-claim-problem') })
  assert.equal(created.response.status, 201, JSON.stringify(created.data))
  const chunks = Array.from({ length: 5 }, () => ({ id, bytes: chunkBytes }))
  const testdata = { files: [{ path: 'large.in', content: '', chunks }, { path: 'large.out', content: 'answer\n' }], groups: [{ id: 'g1', name: 'Large', score: 100, mode: 'sum', dependsOn: [], cases: [{ input: 'large.in', output: 'large.out' }] }], subtasks: false }
  const saved = await call('/api/problems/chunk-claim-problem/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 1, testdata } })
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data))
  const practice = await call('/api/submissions', { method: 'POST', user: 'chunk-claim-runner', body: { problem: 'chunk-claim-problem', language: 'cpp-native', source: 'int main(){}' } })
  assert.equal(practice.response.status, 201, JSON.stringify(practice.data))
  db.prepare('UPDATE submissions SET created_at=? WHERE id=?').run('1999-01-01T00:00:00.000Z', practice.data.submission.id)
  let claimed
  for (let attempt = 0; attempt < 50; attempt++) {
    claimed = await nativeCall('poll', pollBody)
    assert.equal(claimed.response.status, 200)
    if (claimed.data.job?.id === practice.data.submission.id) break
    if (claimed.data.job) await nativeCall('finish', { id: claimed.data.job.id, leaseToken: claimed.data.job.leaseToken, result: { verdict: 'AC', score: 100, cases: claimed.data.job.tests.map(() => ({ verdict: 'AC', timeMs: 1 })) } })
  }
  assert.ok(claimed.data.job)
  assert.equal(claimed.data.job.id, practice.data.submission.id)
  assert.deepEqual(Object.keys(claimed.data), ['job'])
  const test = claimed.data.job.tests[0]
  assert.deepEqual(Object.keys(test).sort(), ['expected', 'input'])
  assert.equal(Buffer.byteLength(test.input, 'utf8'), 5 * chunkBytes)
  assert.equal(test.input, 'x'.repeat(5 * chunkBytes))
  assert.equal(test.expected, 'answer\n')
  assert.equal(JSON.stringify(claimed.data.job).includes(id), false)
  assert.equal(JSON.stringify(claimed.data.job).includes('chunks'), false)
})

test('native nodes heartbeat independently and health aggregates online nodes', async () => {
  const nodeTokenFor = async (nodeId, body = {}) => {
    const response = await worker.fetch(request('/api/native/heartbeat', {
      method: 'POST', body,
      headers: { 'X-HsOJ-Node': nodeToken, 'X-HsOJ-Node-Id': nodeId },
    }), env)
    return response
  }
  const [one, two] = await Promise.all([
    nodeTokenFor('node-one', { machine: { workers: 4, cpuCores: 8, cpuModel: 'Example CPU', memoryMiB: 16384, input: 'private input', output: 'private output', hostname: 'secret-host' } }),
    nodeTokenFor('node-two', { machine: { workers: -1, cpuCores: 'many', cpuModel: 'x'.repeat(300), memoryMiB: 1e100 } }),
  ])
  assert.equal(one.status, 200)
  const malformed = await worker.fetch(request('/api/native/heartbeat', { method: 'POST', body: {}, headers: { 'X-HsOJ-Node': nodeToken, 'X-HsOJ-Node-Id': '../bad' } }), env)
  assert.equal(malformed.status, 400)
  assert.equal(two.status, 200)
  const health = await call('/api/health')
  assert.equal(health.response.status, 200)
  assert.ok(health.data.native.onlineNodes >= 2, JSON.stringify(health.data.native))
  const publicHealth = await worker.fetch(request('/api/health'), env)
  assert.equal(publicHealth.status, 200)
  const nodes = (await publicHealth.json()).native.nodes
  assert.ok(Array.isArray(nodes))
  const first = nodes.find((node) => node.id === 'native-id-node-one')
  const second = nodes.find((node) => node.id === 'native-id-node-two')
  assert.deepEqual({ workers: first.workers, cpuCores: first.cpuCores, cpuModel: first.cpuModel, memoryMiB: first.memoryMiB }, { workers: 4, cpuCores: 8, cpuModel: 'Example CPU', memoryMiB: 16384 })
  assert.equal(second.workers, null)
  assert.equal(second.cpuCores, null)
  assert.equal(second.memoryMiB, null)
  assert.equal(second.cpuModel.length, 120)
  assert.ok(Number.isFinite(first.lastSeenAt))
  assert.equal(first.running, 0)
  const stored = db.prepare('SELECT machine_json FROM nodes WHERE id=?').get('native-id-node-one').machine_json
  assert.equal(stored.includes('private input'), false)
  assert.equal(stored.includes('private output'), false)
  assert.equal(stored.includes('secret-host'), false)
  db.prepare('UPDATE nodes SET last_seen_at=? WHERE id=?').run(Date.now() - 91_000, 'native-id-node-two')
  const expired = (await call('/api/health')).data.native
  assert.equal(expired.nodes.some((node) => node.id === 'native-id-node-two'), false)
  assert.equal(expired.onlineNodes, health.data.native.onlineNodes - 1)
  assert.equal(expired.onlineNodes, expired.nodes.length)
  db.prepare('UPDATE nodes SET revoked_at=? WHERE id=?').run(Date.now(), 'native-id-node-one')
  assert.equal((await nodeTokenFor('node-one')).status, 403)
  const revokedHealth = (await call('/api/health')).data.native
  assert.equal(revokedHealth.nodes.some((node) => node.id === 'native-id-node-one'), false)
  assert.equal(revokedHealth.onlineNodes, revokedHealth.nodes.length)
  assert.equal((await nodeTokenFor('node-two')).status, 200)
})

test('parallel native nodes receive distinct jobs and leases stay node-bound', async () => {
  const create = async (user) => {
    const created = await call('/api/submissions', { method: 'POST', user, body: { problem: 'node-lease-fixture', language: 'cpp-native', source: '#include <iostream>\nint main(){int a,b;std::cin>>a>>b;std::cout<<a+b;}' } })
    assert.equal(created.response.status, 201, JSON.stringify(created.data))
    return created.data.submission.id
  }
  const fixture = await call('/api/problems', { method: 'POST', user: 'multi-creator', body: problemBody('node-lease-fixture') })
  assert.equal(fixture.response.status, 201, JSON.stringify(fixture.data))
  const [id1, id2] = await Promise.all([create('multi-node-user-1'), create('multi-node-user-2')])
  for (const id of [id1, id2]) db.prepare('UPDATE submissions SET created_at=? WHERE id=?').run('1999-01-01T00:00:00.000Z', id)
  const poll = (nodeId) => call('/api/native/poll', { method: 'POST', body: pollBody, headers: { 'X-HsOJ-Node': nodeToken, 'X-HsOJ-Node-Id': nodeId } })
  const [p1, p2] = await Promise.all([poll('claim-one'), poll('claim-two')])
  assert.equal(p1.response.status, 200)
  assert.equal(p2.response.status, 200)
  const [j1, j2] = [p1.data.job, p2.data.job]
  assert.ok(j1 && j2)
  assert.notEqual(j1.id, j2.id)
  assert.deepEqual(new Set([j1.id, j2.id]), new Set([id1, id2]))
  assert.equal(j1.attempt, 1)
  assert.equal(j2.attempt, 1)
  const runningHealth = (await call('/api/health')).data.native
  assert.deepEqual(runningHealth.nodes.filter((node) => node.id === 'native-id-claim-one' || node.id === 'native-id-claim-two').map((node) => node.running).sort(), [1, 1])
  const callNode = (nodeId, route, body) => call(`/api/native/${route}`, { method: 'POST', body, headers: { 'X-HsOJ-Node': nodeToken, 'X-HsOJ-Node-Id': nodeId } })
  assert.equal((await callNode('claim-one', 'heartbeat', { id: j2.id, leaseToken: j2.leaseToken })).response.status, 409)
  const result = { verdict: 'AC', score: 100, cases: j1.tests.map(() => ({ verdict: 'AC', timeMs: 1 })) }
  assert.equal((await callNode('claim-one', 'finish', { id: j2.id, leaseToken: j2.leaseToken, result })).response.status, 409)
  const finish = { id: j1.id, leaseToken: j1.leaseToken, result }
  assert.equal((await callNode('claim-one', 'finish', finish)).response.status, 200)
  assert.equal((await callNode('claim-two', 'finish', finish)).response.status, 409)
  assert.equal((await callNode('claim-one', 'finish', finish)).response.status, 200)
  db.prepare('UPDATE submissions SET lease_until=1 WHERE id=?').run(j2.id)
  const recovered = await poll('claim-one')
  assert.equal(recovered.response.status, 200)
  assert.equal(recovered.data.job.id, j2.id)
  assert.equal(recovered.data.job.attempt, 2)
  assert.notEqual(recovered.data.job.leaseToken, j2.leaseToken)
  const oldFinish = { id: j2.id, leaseToken: j2.leaseToken, result: { verdict: 'AC', score: 100, cases: j2.tests.map(() => ({ verdict: 'AC', timeMs: 1 })) } }
  assert.equal((await callNode('claim-one', 'finish', oldFinish)).response.status, 409)
  const newFinish = { ...oldFinish, leaseToken: recovered.data.job.leaseToken }
  assert.equal((await callNode('claim-one', 'finish', newFinish)).response.status, 200)
})


test('file I/O configuration validates, appears in views, and requires capable native workers', async () => {
  const user = 'file-io-author'
  const body = { ...problemBody('file-io-practice'), fileIO: { input: ' input.txt ', output: 'answer.out' } }
  const created = await call('/api/problems', { method: 'POST', user, body })
  assert.equal(created.response.status, 201, JSON.stringify(created.data))
  assert.deepEqual(created.data.problem.fileIO, { input: 'input.txt', output: 'answer.out' })
  assert.deepEqual((await call('/api/problems/file-io-practice')).data.problem.fileIO, { input: 'input.txt', output: 'answer.out' })
  assert.deepEqual((await call('/api/problems/file-io-practice/edit', { user })).data.problem.fileIO, { input: 'input.txt', output: 'answer.out' })
  let invalidIndex = 0
  for (const fileIO of [{ input: 'a', output: 'a' }, { input: '../a', output: 'b' }, { input: 'a', output: 'b', extra: true }]) {
    const invalid = await call('/api/problems', { method: 'POST', user, body: { ...problemBody(`bad-file-io-${invalidIndex++}`), fileIO } })
    assert.equal(invalid.response.status, 400)
  }
  const invalidEdit = await call('/api/problems/file-io-practice/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 1, testdata: makeTestdata(), fileIO: { input: 'x', output: 'y' }, kind: 'output-only' } })
  assert.equal(invalidEdit.response.status, 400)
  db.prepare("UPDATE submissions SET status='finished' WHERE language='cpp-native' AND status='queued'").run()
  const submit = await call('/api/submissions', { method: 'POST', user, body: { problem: 'file-io-practice', language: 'cpp-native', source: 'int main(){}' } })
  assert.equal(submit.response.status, 201, JSON.stringify(submit.data))
  const legacyPoll = await nativeCall('poll', pollBody)
  assert.equal(legacyPoll.response.status, 200)
  assert.equal(legacyPoll.data.job, null)
  assert.equal(db.prepare('SELECT attempts FROM submissions WHERE id=?').get(submit.data.submission.id).attempts, 0)
  const capableBody = { ...pollBody, capabilities: { ...pollBody.capabilities, features: ['file-io-v1'] } }
  const modern = await nativeCall('poll', capableBody)
  assert.equal(modern.data.job.id, submit.data.submission.id)
  assert.deepEqual(modern.data.job.fileIO, { input: 'input.txt', output: 'answer.out' })
  await nativeCall('finish', { id: modern.data.job.id, leaseToken: modern.data.job.leaseToken, result: { verdict: 'AC', score: 100, cases: modern.data.job.tests.map(() => ({ verdict: 'AC' })) } })
  const disabled = await call('/api/problems/file-io-practice/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 1, testdata: makeTestdata() } })
  assert.equal(disabled.response.status, 200)
  assert.equal((await call('/api/problems/file-io-practice')).data.problem.fileIO, undefined)
})

test('batch aliases and appended entrants retain file I/O in asset manifest jobs', async () => {
  const author = 'file-io-batch-author'
  const problem = await call('/api/problems', {
    method: 'POST', user: author,
    body: { ...problemBody('file-io-batch'), fileIO: { input: 'data.in', output: 'data.out' } },
  })
  assert.equal(problem.response.status, 201, JSON.stringify(problem.data))
  const start = await call('/api/batches', {
    method: 'POST', user: author,
    body: {
      name: 'File I/O batch', problems: [{ slug: 'file-io-batch', label: 'Alias' }],
      programs: [{ name: 'First', label: 'Alias', path: 'first.cpp', source: 'int main(){}' }],
      skipped: [], more: true,
    },
  })
  assert.equal(start.response.status, 201, JSON.stringify(start.data))
  const batchId = start.data.batch.id
  const append = await call(`/api/batches/${batchId}/append`, {
    method: 'POST', user: author,
    body: { programs: [{ name: 'Second', label: 'Alias', path: 'second.cpp', source: 'int main(){}' }], more: false },
  })
  assert.equal(append.response.status, 200, JSON.stringify(append.data))
  const capable = { ...assetPollBody, capabilities: { ...assetPollBody.capabilities, features: [...assetPollBody.capabilities.features, 'file-io-v1'] } }
  const jobs = []
  for (let i = 0; i < 2; i++) {
    const poll = await nativeCall('poll', capable)
    assert.equal(poll.response.status, 200, JSON.stringify(poll.data))
    assert.deepEqual(poll.data.job.fileIO, { input: 'data.in', output: 'data.out' })
    jobs.push(poll.data.job)
    const caseCount = poll.data.job.testdata.groups.reduce((n, group) => n + group.cases.length, 0)
    const finish = await nativeCall('finish', {
      id: poll.data.job.id, leaseToken: poll.data.job.leaseToken,
      result: { verdict: 'AC', score: 100, cases: Array.from({ length: caseCount }, () => ({ verdict: 'AC' })) },
    })
    assert.equal(finish.response.status, 200, JSON.stringify(finish.data))
  }
  assert.equal(new Set(jobs.map((job) => job.id)).size, 2)
})


test('problem data replacement revokes running lease without consuming an attempt', async () => {
  const user = 'file-io-lease-owner'
  const created = await call('/api/problems', { method: 'POST', user, body: { ...problemBody('file-io-lease'), fileIO: { input: 'old.in', output: 'old.out' } } })
  assert.equal(created.response.status, 201)
  db.prepare("UPDATE submissions SET status='finished' WHERE language='cpp-native' AND status='queued'").run()
  const submitted = await call('/api/submissions', { method: 'POST', user, body: { problem: 'file-io-lease', language: 'cpp-native', source: 'int main(){}' } })
  const capable = { ...pollBody, capabilities: { ...pollBody.capabilities, features: ['file-io-v1', 'testdata-assets-v1'] } }
  const original = await nativeCall('poll', capable)
  assert.equal(original.data.job.id, submitted.data.submission.id)
  assert.equal(original.data.job.attempt, 1)
  const changedData = { files: [{ path: 'new.in', content: 'x\n' }, { path: 'new.out', content: 'private-answer-token' }], groups: [{ id: 'main', name: 'Main', score: 100, mode: 'sum', dependsOn: [], cases: [{ input: 'new.in', output: 'new.out' }] }], subtasks: false }
  const edited = await call('/api/problems/file-io-lease/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 1, testdata: changedData, fileIO: { input: 'new.in', output: 'new.out' } } })
  assert.equal(edited.response.status, 200, JSON.stringify(edited.data))
  const stale = await nativeCall('finish', { id: original.data.job.id, leaseToken: original.data.job.leaseToken, result: { verdict: 'AC', score: 100, cases: [{ verdict: 'AC' }] } })
  assert.equal(stale.response.status, 409)
  const current = db.prepare('SELECT status,attempts,node_id,lease_token,lease_until FROM submissions WHERE id=?').get(submitted.data.submission.id)
  assert.equal(current.status, 'queued')
  assert.equal(current.attempts, 0)
  assert.equal(current.node_id, null)
  const oldWorker = await nativeCall('poll', pollBody)
  assert.equal(oldWorker.data.job, null)
  const newJob = await nativeCall('poll', capable)
  assert.equal(newJob.data.job.id, submitted.data.submission.id)
  assert.equal(newJob.data.job.attempt, 1)
  assert.deepEqual(newJob.data.job.fileIO, { input: 'new.in', output: 'new.out' })
  assert.equal(newJob.data.job.testdata.groups[0].cases[0].input, 'new.in')
  const done = await nativeCall('finish', { id: newJob.data.job.id, leaseToken: newJob.data.job.leaseToken, result: { verdict: 'AC', score: 100, cases: [{ verdict: 'AC' }] } })
  assert.equal(done.response.status, 200)
})
