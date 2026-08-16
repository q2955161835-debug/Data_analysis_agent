import { describe, expect, test } from 'vitest'

import { compatibilityChildEnvironment } from '../../scripts/compat-environment.mjs'


describe('compatibility child-process environment', () => {
  test('keeps only the explicit OS bootstrap allowlist and drops credential-like values', () => {
    const sentinels = {
      DEEPSEEK_API_KEY: 'deepseek-sentinel',
      OPENAI_API_KEY: 'openai-sentinel',
      ANTHROPIC_API_KEY: 'anthropic-sentinel',
      NPM_TOKEN: 'npm-token-sentinel',
      NODE_AUTH_TOKEN: 'node-auth-sentinel',
      npm_config_registry: 'npm-config-sentinel',
      npm_config_userconfig: 'npm-userconfig-sentinel',
    }
    const environment = compatibilityChildEnvironment({
      PATH: 'C:\\Windows\\System32;C:\\node',
      Path: 'C:\\Windows\\System32;C:\\node',
      SystemRoot: 'C:\\Windows',
      WINDIR: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      TEMP: 'D:\\temp',
      TMP: 'D:\\temp',
      LANG: 'en_US.UTF-8',
      HOME: 'C:\\Users\\example',
      USERPROFILE: 'C:\\Users\\example',
      ...sentinels,
    })

    expect(environment.PATH ?? environment.Path).toContain('node')
    expect(environment.TEMP).toBe('D:\\temp')
    expect(environment.HOME).toBeUndefined()
    expect(environment.USERPROFILE).toBeUndefined()
    expect(Object.keys(environment).some(key => /^npm_config_/iu.test(key))).toBe(false)
    expect(JSON.stringify(environment)).not.toContain('sentinel')
  })
})
