import { createHash, randomUUID } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface DesktopProcessInfo {
  pid: number
  ticks: string
  path: string
}

export interface RestartOptions {
  allowForce?: boolean
  targetPid?: number
  runDirectory?: string
  workerScriptPath?: string
  readyTimeoutMs?: number
  /** Validate the real worker handshake without arming shutdown or relaunch. */
  validateOnly?: boolean
}

export interface RestartResult {
  ok: boolean
  message?: string
  error?: string
  runDirectory?: string
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_WORKER_PATH = path.resolve(__dirname, '../res/restart-worker.ps1')

/**
 * Retrieve Desktop process identity (PID, start time ticks, and executable path).
 * On Windows Desktop, the Host process's parent (process.ppid) is the main Electron process.
 */
export function getDesktopProcessInfo(targetPid: number = process.ppid): DesktopProcessInfo {
  if (process.platform !== 'win32') {
    throw new Error('DSH 自动重启功能仅支持 Windows 平台')
  }

  const script = `
    $ErrorActionPreference = 'Stop'
    $p = Get-Process -Id ${targetPid}
    [PSCustomObject]@{
      pid = $p.Id
      ticks = $p.StartTime.ToUniversalTime().Ticks.ToString()
      path = $p.Path
    } | ConvertTo-Json -Compress
  `

  let stdout: string
  try {
    stdout = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
      { windowsHide: true, encoding: 'utf-8' },
    ).trim()
  } catch (err) {
    throw new Error(`获取目标进程信息失败 (PID: ${targetPid}): ${err instanceof Error ? err.message : String(err)}`)
  }

  const info = JSON.parse(stdout) as DesktopProcessInfo
  if (!info.path || !info.path.toLowerCase().endsWith('deepseek harness.exe')) {
    throw new Error(`目标进程 (PID: ${info.pid}, Path: ${info.path}) 不是有效的 DeepSeek Harness 客户端`)
  }

  return info
}

const latest = 'latest'
const lifetime = 120_000
const busy = new Set<string>()
const accepted = new Map<string, { restartId: string; until: number }>()
type RestartStatus = { state: 'unknown' | 'pending' | 'started' | 'failed'; restartId?: string; time?: number }

/** Keep profile paths out of the worker command line. Unscoped hosts get a private namespace. */
export function restartRoot(profileDir?: string, temp = os.tmpdir()): string {
  const scope = profileDir ? createHash('sha256').update(path.resolve(profileDir)).digest('hex').slice(0, 32) : randomUUID()
  return path.join(temp, `dsh-toolbox-${scope}`)
}

/** An explicit id never falls back to a newer run, even if its files disappeared. */
export async function getRestartStatus(root: string, id?: string): Promise<RestartStatus> {
  try {
    const restartId = id ?? await fs.readFile(path.join(root, latest), 'utf8')
    const match = /^(\d{13})-[a-f0-9]{32}$/.exec(restartId)
    if (!match) return { state: 'unknown' }
    const dir = path.join(root, restartId)
    const time = Number(match[1])
    if (!(await fs.stat(path.join(dir, 'arm'))).isFile()) return { state: 'unknown' }
    try {
      const raw = await fs.readFile(path.join(dir, 'result.json'), 'utf8')
      const result = JSON.parse(raw.replace(/^\uFEFF/, ''))
      if (result?.pass === false) return { state: 'failed', restartId, time }
      if (result?.pass === true && Number.isSafeInteger(result.newPid) && result.newPid > 0) {
        return { state: 'started', restartId, time }
      }
    } catch { /* PowerShell may still be writing its result. */ }
    if (Date.now() - time < lifetime) return { state: 'pending', restartId, time }
  } catch { /* Temporary files can disappear independently of the host. */ }
  return { state: 'unknown' }
}

/** Serialize the handshake and keep blocking duplicates until worker settlement or timeout. */
export async function requestRestart(root: string, allowForce: boolean, start = initiateRestart) {
  const duplicate = { ok: false, busy: true, error: '已有重启请求正在处理中' } as const
  if (busy.has(root)) return duplicate
  busy.add(root)
  try {
    const previous = accepted.get(root)
    const status = await getRestartStatus(root, previous?.restartId)
    if (status.state === 'pending' || (previous && status.state === 'unknown' && Date.now() < previous.until)) return duplicate
    accepted.delete(root)
    const restartId = `${Date.now()}-${randomUUID().replaceAll('-', '')}`
    const runDirectory = path.join(root, restartId)
    const { ok, message, error } = await start({ allowForce, runDirectory })
    if (!ok) return { ok, error }
    accepted.set(root, { restartId, until: Date.now() + lifetime })
    try {
      const marker = path.join(runDirectory, 'latest')
      await fs.writeFile(marker, restartId)
      await fs.rename(marker, path.join(root, latest))
    } catch { /* The worker is armed. Exact-id polling still works without the latest marker. */ }
    return { ok, message, restartId }
  } finally {
    busy.delete(root)
  }
}

/** Read the PowerShell handshake, including its UTF-8 BOM failure report. */
export async function waitForWorkerReady(runDir: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    let failure: { pass?: boolean; error?: string } | undefined
    try {
      const raw = await fs.readFile(path.join(runDir, 'result.json'), 'utf8')
      failure = JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch (error) {
      // The file may not exist yet or may still be mid-write.
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (failure?.pass === false) {
      throw new Error(`重启辅助程序就绪前失败: ${failure.error ?? '未知错误'}`)
    }
    if (existsSync(path.join(runDir, 'ready'))) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('重启辅助程序准备超时，已取消本次重启以保护当前会话')
}

/**
 * Initiate an out-of-process graceful restart with fallback.
 * 1. Validates target process identity.
 * 2. Launches the hidden background worker via WMI with ShowWindow=0.
 * 3. Waits for the worker to report readiness.
 * 4. Arms the worker to execute the shutdown and relaunch cycle.
 */
export async function initiateRestart(options: RestartOptions = {}): Promise<RestartResult> {
  if (process.platform !== 'win32') {
    return { ok: false, error: '当前环境不支持自动重启（仅支持 Windows Desktop）' }
  }

  let info: DesktopProcessInfo
  try {
    info = getDesktopProcessInfo(options.targetPid)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }

  const workerScript = options.workerScriptPath ?? DEFAULT_WORKER_PATH
  if (!existsSync(workerScript)) {
    return { ok: false, error: `未找到重启辅助脚本: ${workerScript}` }
  }

  const runDir = options.runDirectory ?? path.join(os.tmpdir(), `dsh-restart-${randomUUID()}`)
  await fs.mkdir(runDir, { recursive: true })

  const launchCommand = `
    $ErrorActionPreference = 'Stop'
    $startup = [wmiclass]"Win32_ProcessStartup"
    $config = $startup.CreateInstance()
    $config.ShowWindow = [uint16]0
    $proc = [wmiclass]"Win32_Process"
    $cmd = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${workerScript}" -RunDirectory "${runDir}" -TargetProcessId ${info.pid} -ExpectedTicks "${info.ticks}" -TargetExecutable "${info.path}"${options.allowForce ? ' -AllowForce' : ''}${options.validateOnly ? ' -ValidateOnly' : ''}'
    $res = $proc.Create($cmd, $null, $config)
    if ($res.ReturnValue -ne 0) {
      throw "Win32_Process.Create 返回错误码: $($res.ReturnValue)"
    }
  `

  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', launchCommand],
        { windowsHide: true },
        (err) => {
          if (err) reject(err)
          else resolve()
        },
      )
    })
  } catch (err) {
    return { ok: false, error: `启动独立重启辅助进程失败: ${err instanceof Error ? err.message : String(err)}`, runDirectory: runDir }
  }

  try {
    await waitForWorkerReady(runDir, options.readyTimeoutMs ?? 10000)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), runDirectory: runDir }
  }

  if (options.validateOnly) return { ok: true, message: '辅助程序就绪验证通过，未请求关闭或重新启动', runDirectory: runDir }

  // Arm the worker
  const armPath = path.join(runDir, 'arm')
  await fs.writeFile(armPath, 'restart', 'utf-8')

  return {
    ok: true,
    message: 'DSH 正在准备退出并重新启动，请稍候…',
    runDirectory: runDir,
  }
}
