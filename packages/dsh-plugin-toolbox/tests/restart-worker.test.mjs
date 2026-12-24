import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as restart from '../lib/restart.js'

test('the shipped Restart Manager declarations compile under Windows PowerShell 5.1', { skip: process.platform !== 'win32' }, async () => {
  const worker = await readFile(restart.DEFAULT_WORKER_PATH, 'utf8')
  const source = worker.match(/Add-Type @'\r?\n([\s\S]*?)\r?\n'@/)[1]
  const encoded = Buffer.from(source, 'utf8').toString('base64')
  // Compile the exact shipped declarations without running any shutdown or relaunch code.
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference='Stop'; Add-Type ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')))`],
  { windowsHide: true, timeout: 10000 })
})

test('the real worker reaches readiness in validation mode without arming a shutdown', { skip: process.platform !== 'win32' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'toolbox-worker-test-'))
  const quote = value => `'${value.replaceAll("'", "''")}'`
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `$ErrorActionPreference='Stop'; $p=Get-Process -Id ${process.pid}; & ${quote(restart.DEFAULT_WORKER_PATH)} -RunDirectory ${quote(directory)} -TargetProcessId $p.Id -ExpectedTicks $p.StartTime.ToUniversalTime().Ticks.ToString() -TargetExecutable $p.Path -ValidateOnly; exit $LASTEXITCODE`],
    { windowsHide: true, timeout: 10000 })
    await restart.waitForWorkerReady(directory, 500)
    const events = await readFile(join(directory, 'events.jsonl'), 'utf8')
    assert.match(events, /validation-passed/)
    assert.doesNotMatch(events, /shutdown-requesting|relaunch-starting/)
    await assert.rejects(readFile(join(directory, 'arm')), { code: 'ENOENT' })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('readiness reports PowerShell BOM errors instead of timing out; ready and timeout stay distinct', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'toolbox-ready-test-'))
  try {
    await writeFile(join(directory, 'result.json'), '\uFEFF' + JSON.stringify({ pass: false, error: 'FILETIME compile failed' }))
    assert.equal(typeof restart.waitForWorkerReady, 'function')
    await assert.rejects(restart.waitForWorkerReady(directory, 500), /FILETIME compile failed/)
    await rm(join(directory, 'result.json'))
    await writeFile(join(directory, 'ready'), '123')
    await restart.waitForWorkerReady(directory, 500)
    await rm(join(directory, 'ready'))
    await assert.rejects(restart.waitForWorkerReady(directory, 100), /准备超时/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('restart diagnostics distinguish armed, failed, started and stale runs without exposing worker output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toolbox-status-test-'))
  const marker = join(root, 'latest')
  const time = Date.now()
  const name = `${time}-${'a'.repeat(32)}`
  const dir = join(root, name)
  const result = join(dir, 'result.json')
  try {
    await writeFile(marker, '../untrusted')
    assert.deepEqual(await restart.getRestartStatus(root), { state: 'unknown' })
    await mkdir(dir)
    await writeFile(marker, name)
    assert.deepEqual(await restart.getRestartStatus(root), { state: 'unknown' })
    await writeFile(join(dir, 'arm'), 'restart')
    await writeFile(result, '{')
    assert.deepEqual(await restart.getRestartStatus(root), { state: 'pending', restartId: name, time })
    await writeFile(result, '\uFEFF' + JSON.stringify({ pass: false, error: 'private path' }))
    assert.deepEqual(await restart.getRestartStatus(root), { state: 'failed', restartId: name, time })
    await writeFile(result, JSON.stringify({ pass: true, newPid: 42 }))
    assert.deepEqual(await restart.getRestartStatus(root), { state: 'started', restartId: name, time })
    const stale = `${time - 130000}-${'b'.repeat(32)}`
    await mkdir(join(root, stale))
    await writeFile(join(root, stale, 'arm'), 'restart')
    await writeFile(marker, stale)
    assert.deepEqual(await restart.getRestartStatus(root), { state: 'unknown' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('simultaneous requests serialize, profiles and individual results stay isolated', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'toolbox-isolation-'))
  const a = restart.restartRoot('a', temp), b = restart.restartRoot('b', temp)
  assert.equal(a, restart.restartRoot('a', temp))
  assert.notEqual(a, b)
  let calls = 0
  const start = async ({ runDirectory }) => {
    calls++
    await mkdir(runDirectory, { recursive: true })
    await writeFile(join(runDirectory, 'arm'), 'restart')
    return { ok: true, runDirectory }
  }
  try {
    const [first, duplicate, other] = await Promise.all([
      restart.requestRestart(a, false, start), restart.requestRestart(a, true, start), restart.requestRestart(b, false, start),
    ])
    assert.equal(duplicate.busy, true)
    assert.notEqual(first.restartId, other.restartId)
    assert.equal((await restart.requestRestart(a, true, start)).busy, true)
    assert.equal(calls, 2)
    assert.equal((await restart.getRestartStatus(a, other.restartId)).state, 'unknown')
    await writeFile(join(a, first.restartId, 'result.json'), JSON.stringify({ pass: false }))
    await writeFile(join(b, other.restartId, 'result.json'), JSON.stringify({ pass: true, newPid: 42 }))
    assert.equal((await restart.getRestartStatus(a)).state, 'failed')
    assert.equal((await restart.getRestartStatus(b)).state, 'started')
    const next = await restart.requestRestart(a, false, start)
    assert.equal((await restart.getRestartStatus(a)).restartId, next.restartId)
    assert.equal((await restart.getRestartStatus(a, first.restartId)).state, 'failed')
    assert.equal((await restart.getRestartStatus(a, '../latest')).state, 'unknown')
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
