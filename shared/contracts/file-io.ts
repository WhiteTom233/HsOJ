export type FileIO = { input: string; output: string }

export function parseFileIO(value: unknown): FileIO | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (
    Object.keys(record).length !== 2 ||
    !Object.hasOwn(record, 'input') ||
    !Object.hasOwn(record, 'output')
  )
    return null
  const input = typeof record.input === 'string' ? record.input.trim() : ''
  const output = typeof record.output === 'string' ? record.output.trim() : ''
  const valid = (name: string) =>
    /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name) && !name.includes('..')
  if (!valid(input) || !valid(output) || input === output) return null
  return { input, output }
}
