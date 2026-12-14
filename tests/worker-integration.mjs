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
    this.objects.set(key, typeof value === 'string' ? value : new TextDecoder().decode(value))
  }
  async get(key) {
    if (!this.objects.has(key)) return null
    const value = this.objects.get(key)
    return { text: async () => value, json: async () => JSON.parse(value), arrayBuffer: async () => new TextEncoder().encode(value).buffer }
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
  assert.equal((await call('/api/problems/author-problem/edit', { user })).response.status, 404)
  const editView = await call('/api/problems/author-problem/edit', { user: 'site-owner', owner: true })
  assert.equal(editView.response.status, 200)
  assert.deepEqual(editView.data.problem.testdata, makeTestdata())
  assert.equal((await call('/api/problems/author-problem/edit', { method: 'POST', user, body: { ...editProblemBody(), revision: 1 } })).response.status, 403)
  assert.equal((await call('/api/problems/author-problem/delete', { method: 'POST', user, body: {} })).response.status, 403)
  const oldKey = db.prepare('SELECT cases_key FROM problems WHERE slug=?').get('author-problem').cases_key
  const edited = await call('/api/problems/author-problem/edit', { method: 'POST', user: 'site-owner', owner: true, body: { ...editProblemBody('Owner title'), revision: 1, testdata: makeTestdata('y\n', 'new-private-answer') } })
  assert.equal(edited.response.status, 200)
  assert.equal(edited.data.problem.title, 'Owner title')
  assert.equal(edited.data.problem.revision, 2)
  assert.equal('testdata' in edited.data.problem, false)
  assert.equal(JSON.stringify((await call('/api/problems/author-problem')).data).includes('new-private-answer'), false)
  assert.equal(env.BUCKET.objects.has(oldKey), false)
  assert.deepEqual((await call('/api/problems/author-problem/edit', { user: 'site-owner', owner: true })).data.problem.testdata, makeTestdata('y\n', 'new-private-answer'))
  assert.equal((await call('/api/problems/author-problem/edit', { method: 'POST', user: 'site-owner', owner: true, body: { ...editProblemBody('Stale title'), revision: 1 } })).response.status, 409)
  const malformed = await call('/api/problems/author-problem/edit', { method: 'POST', user: 'site-owner', owner: true, body: { ...editProblemBody(), revision: 2, testdata: { ...makeTestdata(), groups: [] } } })
  assert.equal(malformed.response.status, 400)
  for (const invalidTestdata of [
    { ...makeTestdata(), files: [{ path: '../escape.in', content: 'x' }, { path: 'cases/1.out', content: 'y' }] },
    { ...makeTestdata(), files: [{ path: 'cases/1.in', content: 'x' }, { path: 'cases/1.IN', content: 'y' }] },
    { ...makeTestdata(), files: Array.from({ length: 1101 }, (_, i) => ({ path: `c/${i}.in`, content: '' })) },
    { ...makeTestdata(), files: [{ path: 'cases/1.in', content: 'x'.repeat(4 * 1024 * 1024) }, { path: 'cases/1.out', content: 'y'.repeat(4 * 1024 * 1024 + 1) }] },
    { ...makeTestdata(), files: [{ path: 'cases/1.in', content: 'x' }, { path: 'cases/1.out', content: 'y' }], groups: [{ ...makeTestdata().groups[0], cases: Array.from({ length: 501 }, () => ({ input: 'cases/1.in', output: 'cases/1.out' })) }] },
    { ...makeTestdata(), groups: [{ ...makeTestdata().groups[0], timeMs: 49 }] },
    { ...makeTestdata(), groups: [{ ...makeTestdata().groups[0], cases: [{ input: 'cases/1.in', output: 'cases/1.out', memoryMb: 513 }] }] },
  ]) {
    assert.equal((await call('/api/problems', { method: 'POST', user, body: { ...problemBody(`bad-${Math.random().toString(36).slice(2, 10)}`), testdata: invalidTestdata } })).response.status, 400)
  }
  assert.equal((await call('/api/problems', { method: 'POST', user, body: { ...problemBody('split-format'), samples: [{ input: 'example', output: 'example' }], cases: [{ input: 'x', output: 'y' }] } })).response.status, 400)
  assert.equal((await call('/api/problems', { method: 'POST', user, body: { ...problemBody('attachment-format'), attachments: [{ name: 'sample.in', content: 'x' }] } })).response.status, 400)
  const noCases = { files: [], groups: [{ id: 'g1', name: 'Empty', score: 100, mode: 'sum', dependsOn: [], cases: [] }], subtasks: false }
  const emptied = await call('/api/problems/author-problem/edit', { method: 'POST', user: 'site-owner', owner: true, body: { ...editProblemBody(), revision: 2, testdata: noCases } })
  assert.equal(emptied.response.status, 200)
  assert.equal(emptied.data.problem.hasTestdata, false)
  assert.equal((await call('/api/submissions', { method: 'POST', user, body: { problem: 'author-problem', language: 'cpp-native', source: 'int main(){}' } })).response.status, 400)
  assert.equal((await call('/api/problems/author-problem/delete', { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
  assert.equal((await call('/api/problems/author-problem')).response.status, 404)
  assert.equal((await call('/api/problems/author-problem/edit', { user: 'site-owner', owner: true })).response.status, 404)
  assert.equal((await call(`/api/discussions/${postId}/delete`, { method: 'POST', user: 'site-owner', owner: true, body: {} })).response.status, 200)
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
  const report = await nativeCall('finish', { id: job.id, leaseToken: job.leaseToken, result: { verdict: 'AC', score: 100, cases: [{ verdict: 'AC', timeMs: 1 }] } })
  assert.equal(report.response.status, 200)
  const nextJob = (await nativeCall('poll', pollBody)).data.job
  assert.ok(nextJob)
  assert.notEqual(nextJob.id, job.id)
  assert.equal((await nativeCall('finish', { id: nextJob.id, leaseToken: nextJob.leaseToken, result: { verdict: 'AC', score: 100, cases: [{ verdict: 'AC', timeMs: 1 }] } })).response.status, 200)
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
  assert.equal((await nativeCall('finish', { id: sid, leaseToken: poll.data.job.leaseToken, result: { verdict: 'WA', score: 0, cases: [{ verdict: 'WA', timeMs: 2 }] } })).response.status, 409)
  assert.equal((await nativeCall('finish', { id: sid, leaseToken: reclaimed.data.job.leaseToken, result: { verdict: 'WA', score: 0, cases: [{ verdict: 'WA', timeMs: 2 }] } })).response.status, 200)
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
