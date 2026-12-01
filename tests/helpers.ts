import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const fixture = (name: string) => {
  const dir = name.startsWith('cidades') || name === 'clima.nc' ? 'public/samples' : 'tests/fixtures'
  const b = readFileSync(join(process.cwd(), dir, name))
  return new Blob([b])
}
