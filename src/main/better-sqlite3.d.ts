declare module 'better-sqlite3' {
  export interface Statement {
    run(...params: unknown[]): unknown
    get(...params: unknown[]): unknown
    all(...params: unknown[]): unknown[]
  }

  export default class Database {
    constructor(path: string, options?: Record<string, unknown>)
    exec(sql: string): void
    prepare(sql: string): Statement
    pragma(source: string): unknown
    close(): void
  }
}
