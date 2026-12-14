/** Minimal Worker bindings used by the P1 API. */
export interface D1Result<T = Record<string, unknown>> {
  results?: T[]
  success?: boolean
  meta?: { changes?: number; last_row_id?: number; [key: string]: unknown }
}
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>
}
export interface D1Database {
  prepare(query: string): D1PreparedStatement
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>
}
export interface R2ObjectBody {
  body?: ReadableStream<Uint8Array>
  size?: number
  text(): Promise<string>
  json<T = unknown>(): Promise<T>
  arrayBuffer(): Promise<ArrayBuffer>
}
export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>
  head(key: string): Promise<{ size?: number; [key: string]: unknown } | null>
  put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    options?: Record<string, unknown>,
  ): Promise<unknown>
  delete(key: string): Promise<void>
}
export interface Env {
  DB: D1Database
  BUCKET: R2Bucket
  ASSETS?: { fetch(request: Request): Promise<Response> }
  OWNER_ID?: string
  OWNER_EMAIL?: string
  OWNER_NAME?: string
  NATIVE_NODE_SHA256?: string
  [key: string]: unknown
}
