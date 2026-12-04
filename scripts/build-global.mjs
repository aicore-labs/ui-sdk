#!/usr/bin/env node
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'dist', 'global.js')

await mkdir(path.dirname(outfile), { recursive: true })
await build({
  absWorkingDir: root,
  entryPoints: ['src/index.ts'],
  outfile,
  bundle: true,
  format: 'iife',
  globalName: 'AgentStudioExtensionUI',
  target: 'es2022',
  platform: 'browser',
  charset: 'utf8',
  legalComments: 'none',
  banner: { js: '/* @agentstudio/extension-ui - generated IIFE bundle, do not edit */' },
  logLevel: 'info',
})

console.log(`built ${path.relative(root, outfile)}`)
