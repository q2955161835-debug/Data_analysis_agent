const WINDOWS_BOOTSTRAP_KEYS = [
  'PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'windir',
  'ComSpec', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP',
]
const POSIX_BOOTSTRAP_KEYS = ['PATH', 'TMPDIR', 'TMP', 'TEMP']
const LOCALE_KEYS = ['LANG', 'LC_ALL', 'LC_CTYPE']

/**
 * Compatibility installs must never inherit a login shell environment.  The
 * caller may opt into a channel-owned Corepack cache, but credentials and user
 * configuration are intentionally not part of this contract.
 */
export function compatibilityChildEnvironment(source = process.env) {
  const environment = {}
  const allowed = [...(process.platform === 'win32' ? WINDOWS_BOOTSTRAP_KEYS : POSIX_BOOTSTRAP_KEYS), ...LOCALE_KEYS]
  for (const key of allowed) {
    if (typeof source[key] === 'string' && source[key].length > 0) environment[key] = source[key]
  }
  return environment
}
