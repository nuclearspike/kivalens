type Chunk = { file: string; imports?: string[]; dynamicImports?: string[] }
export function searchModules(manifest: Record<string, Chunk>): string[]
export function releaseShell(dir: string, read?: (path: string, encoding: 'utf8') => Promise<string>): (isSearch: boolean) => Promise<string>
