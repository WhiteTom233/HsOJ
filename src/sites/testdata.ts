export type TestCase = { input: string; output: string; path?: string }
export type ImportPair = {
  path: string
  inputFile?: File
  outputFile?: File
  input?: string
  output?: string
  status: 'paired' | 'unpaired' | 'duplicate'
  reason?: string
}

export function validTestPath(path: string): boolean {
  if (
    !path ||
    path.length > 255 ||
    path.startsWith('/') ||
    /[\\:\u0000-\u001f\u007f]/.test(path)
  )
    return false
  const segments = path.split('/')
  return (
    segments.every((part) => part !== '' && part !== '.' && part !== '..') &&
    /\.in$/i.test(path)
  )
}

export function pairLocalFiles(
  files: File[],
  existingPaths: Set<string>,
): ImportPair[] {
  const buckets = new Map<
    string,
    { input: File[]; out: File[]; ans: File[]; stem: string }
  >()
  for (const file of files) {
    const rel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
      file.name
    const ext = /\.(in|out|ans)$/i.exec(rel)?.[1]?.toLowerCase()
    if (!ext) continue
    const path = rel
    const stem = path.slice(0, -(ext.length + 1))
    // Directory and basename are case sensitive for pairing; only extensions
    // are case insensitive. This prevents A/case.in matching a/CASE.out.
    const bucket = buckets.get(stem) ?? { input: [], out: [], ans: [], stem }
    if (ext === 'in') bucket.input.push(file)
    if (ext === 'out') bucket.out.push(file)
    if (ext === 'ans') bucket.ans.push(file)
    buckets.set(stem, bucket)
  }
  const results = [...buckets.values()]
    .map((bucket) => {
      const inputFile = bucket.input[0]
      const outputFile = bucket.out[0] ?? bucket.ans[0]
      const outputPathFile = bucket.out[0] ?? bucket.ans[0]
      const previewPath = inputFile
        ? (inputFile as File & { webkitRelativePath?: string })
            .webkitRelativePath || inputFile.name
        : outputPathFile
          ? (outputPathFile as File & { webkitRelativePath?: string })
              .webkitRelativePath || outputPathFile.name
          : `${bucket.stem}.in`
      const collision =
        bucket.input.length > 1 ||
        bucket.out.length > 1 ||
        (!bucket.out.length && bucket.ans.length > 1)
      const status =
        collision ||
        (inputFile &&
          (!validTestPath(previewPath) ||
            existingPaths.has(previewPath.toLowerCase())))
          ? 'duplicate'
          : inputFile && outputFile
            ? 'paired'
            : 'unpaired'
      return {
        path: previewPath,
        inputFile,
        outputFile,
        status,
        reason: collision ? '所选内容中存在同目录同名重复文件' : undefined,
      } satisfies ImportPair
    })
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
  // Different case variants that collapse under the protocol's case-folded
  // uniqueness rule are all rejected, rather than selecting one silently.
  const counts = new Map<string, number>()
  for (const pair of results)
    if (pair.inputFile)
      counts.set(
        pair.path.toLowerCase(),
        (counts.get(pair.path.toLowerCase()) ?? 0) + 1,
      )
  for (const pair of results)
    if (pair.inputFile && (counts.get(pair.path.toLowerCase()) ?? 0) > 1) {
      pair.status = 'duplicate'
      pair.reason = '路径忽略大小写后重名'
    }
  return results
}
