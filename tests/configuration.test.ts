import { computed, createSSRApp, effectScope, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import { configurationError } from '../src/lib/configuration'
import { defaultSettings } from '../src/lib/storage'
import { useDeskNavigation } from '../src/composables/useDeskNavigation'
import SettingsPanel from '../src/components/SettingsPanel.vue'

describe('必填配置与站内导航', () => {
  it('配置界面使用通用描述，不包含用户示例配置', async () => {
    const html = await renderToString(createSSRApp(SettingsPanel, {
      settings: defaultSettings(), cards: [], connecting: false, connected: false, locked: false, configError: '',
    }))
    expect(html).toContain('请输入资源标识符')
    expect(html).toContain('请输入闲鱼系统的 HTTP(S) 根地址')
    expect(html).not.toMatch(/例如|AUTO_MAS|127\.0\.0\.1|localhost/)
    expect(html).not.toContain('本地存储')
    expect(html).not.toContain('配置自动保存在')
    expect(html).not.toContain('target-monthly-temporary')
  })
  it('只有连接成功后才显示录入目标及卡券类型', async () => {
    const html = await renderToString(createSSRApp(SettingsPanel, {
      settings: defaultSettings(), cards: [], connecting: false, connected: true, locked: false, configError: '', connectionLabel: '已连接',
    }))
    expect(html).toContain('target-monthly-temporary')
    expect(html).toContain('target-annual-exclusive')
  })
  it('只填写 RID 即可完成配置，闲鱼、OS、Arch 均可留空', () => {
    expect(configurationError(defaultSettings())).toContain('RID')
    expect(configurationError({ ...defaultSettings(), rid: 'AUTO_MAS' })).toBe('')
  })

  it('无效 RID、平台参数、下载长度或已填写的系统地址会阻止切换', () => {
    const valid = { ...defaultSettings(), rid: 'AUTO_MAS' }
    for (const patch of [{ rid: '../bad' }, { os: 'bad/os' }, { arch: 'bad arch' }, { downloadMiB: 0 }, { channel: '' }, { xianyuUrl: '127.0.0.1:9000' }]) {
      expect(configurationError({ ...valid, ...patch })).toBeTruthy()
    }
    expect(configurationError({ ...valid, os: 'win', arch: 'x64', xianyuUrl: 'http://127.0.0.1:9000' })).toBe('')
  })

  it('配置未完成时默认停留设置页，并拒绝进入其他站内页面', () => {
    const scope = effectScope()
    const ready = ref(false)
    const navigation = scope.run(() => useDeskNavigation(ready))!
    try {
      expect(navigation.tab.value).toBe('settings')
      for (const tab of ['purchase', 'history', 'cdks'] as const) {
        navigation.navigate(tab)
        expect(navigation.tab.value).toBe('settings')
      }
      ready.value = true
      navigation.navigate('purchase')
      expect(navigation.tab.value).toBe('purchase')
      navigation.navigate('cdks')
      expect(navigation.tab.value).toBe('cdks')
      ready.value = false
      expect(navigation.tab.value).toBe('settings')
    } finally { scope.stop() }
  })

  it('配置有效时可直接进入下单页，编辑成无效配置后自动回到设置', () => {
    const scope = effectScope()
    const settings = ref({ ...defaultSettings(), rid: 'AUTO_MAS' })
    const ready = computed(() => !configurationError(settings.value))
    const navigation = scope.run(() => useDeskNavigation(ready))!
    try {
      expect(navigation.tab.value).toBe('purchase')
      navigation.navigate('history')
      settings.value.rid = ''
      expect(navigation.tab.value).toBe('settings')
    } finally { scope.stop() }
  })
})
