import { readdir, readFile } from 'node:fs/promises'

async function hasRunningMember(groupId: number): Promise<boolean> {
  const entries = await readdir('/proc')
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue
    let stat: string
    try { stat = await readFile(`/proc/${entry}/stat`, 'utf8') }
    catch (error) {
      if (['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) continue
      throw error
    }
    // comm may contain spaces or parentheses; pgrp follows state and ppid.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    if (Number(fields[2]) === groupId && fields[0] !== 'Z' && fields[0] !== 'X') return true
  }
  return false
}

// SIGKILL delivery is asynchronous. Zombies have exited and can only be reaped
// by their parent/init, so their retained PID is not a running Worker.
export async function waitForLinuxProcessGroupExit(groupId: number): Promise<void> {
  const deadline = Date.now() + 5000
  while (await hasRunningMember(groupId)) {
    if (Date.now() >= deadline) throw new Error('WORKER_TERMINATION_FAILED')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}
