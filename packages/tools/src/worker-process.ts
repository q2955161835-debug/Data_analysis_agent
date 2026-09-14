import { spawn, type ChildProcess } from 'node:child_process'
import { waitForLinuxProcessGroupExit } from './linux-process-group.js'

// Only accepts the ChildProcess created by this invocation, never a caller PID.
export async function terminateWorkerTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) return
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    if (process.platform === 'linux') await waitForLinuxProcessGroupExit(child.pid)
    return
  }
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((resolve, reject) => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore',
    })
    const timer = setTimeout(() => {
      killer.kill()
      reject(new Error('WORKER_TERMINATION_FAILED'))
    }, 5000)
    killer.once('error', () => { clearTimeout(timer); reject(new Error('WORKER_TERMINATION_FAILED')) })
    killer.once('close', code => {
      clearTimeout(timer)
      if (code === 0 || child.exitCode !== null || child.signalCode !== null) resolve()
      else reject(new Error('WORKER_TERMINATION_FAILED'))
    })
  })
}
