// Bootstrap the pinned development runtime in the checkout, without npm scripts.
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { download, verify } from '../apps/cli/official-files.js'

const version = '1.3.14'
const hashes = {
  'darwin-aarch64':'Omj20SuiHBOUjUBIyqtkNjSUIjOtEOJwmbix/ZyFH4BaQ6OZTaaRWIR4TjHVz0yadHgli6lLTiAh1uarnvD49A==',
  'darwin-x64':'FFj3QdU/OhlDyZOJ8CWfN5eWLpRlT4qjZg7lMQi7jA6GuoY5ajlO1zWLP/MuHYRSbXQUvV52RejNi8DVnAp13w==',
  'linux-aarch64':'X5SsPZHs+iYO8R/efIcRtc7gT2Q2DgPfliCxEkx4cXBumwkw0c/EsHMNwH3EgGpCDaZ7IYVPhpCG/xBOQHEwZw==',
  'linux-x64':'7OVTAKvwfPmSbIV1HpdOoVVx5VRc427GuPPne93N6vk4eQBPId9nXmZDh9/zGaKPdbVjVtQSZafWQoUjx38Utw==',
}
const target = process.platform+'-'+(process.arch==='arm64'?'aarch64':process.arch)
if (!hashes[target]) throw Error('Unsupported Bun target')
const pkg = 'bun-'+target
const path = 'https://registry.npmjs.org/@oven/'+pkg+'/-/'+pkg+'-'+version+'.tgz'
const data = await download(path, 64*1024*1024, AbortSignal.timeout(120000))
verify(data, hashes[target])
mkdirSync('dist', {recursive:true})
const tmp = mkdtempSync('dist/.bun-')
try {
  const binary = spawnSync('tar',['-xzOf','-','package/bin/bun'],{input:data,maxBuffer:192*1024*1024})
  if (binary.status !== 0 || !binary.stdout.length) throw Error('Invalid Bun archive')
  const file = join(tmp,'bun')
  writeFileSync(file,binary.stdout,{mode:0o755})
  if (spawnSync(file,['--version'],{encoding:'utf8'}).stdout.trim() !== version) throw Error('Unexpected Bun version')
  renameSync(file,'dist/bun')
  console.log('Installed ./dist/bun '+version)
} finally { rmSync(tmp,{recursive:true,force:true}) }
