<script setup lang="ts">
import { ref } from 'vue'
import { Check, Link2, LoaderCircle, LockKeyhole, Settings2, ShieldCheck } from '@lucide/vue'
import type { Card, CardKind, PlanKey, Settings } from '../types'
import { KIND_LABELS, PLAN_LABELS, targetKey } from '../types'

defineProps<{
  settings: Settings
  cards: Card[]
  connecting: boolean
  connected: boolean
  locked: boolean
  configError: string
}>()
const emit = defineEmits<{ connect: [username: string, password: string]; disconnect: [] }>()
const username = ref('')
const password = ref('')
const showToken = ref(false)
const plans: PlanKey[] = ['monthly', 'quarterly', 'annual']
const kinds: CardKind[] = ['temporary', 'exclusive']
function connect() { emit('connect', username.value, password.value); password.value = '' }
</script>

<template>
  <section class="panel settings-page" aria-label="连接与配置">
    <div class="panel-heading"><div class="title-with-icon"><Settings2 :size="18" /><h2>连接与配置</h2></div><span class="settings-autosave"><LockKeyhole :size="13" />自动保存</span></div>
    <div class="settings-body">
      <p v-if="configError" class="configuration-required" role="status">{{ configError }}，完成后可切换其他页面。</p>
      <fieldset :disabled="locked">
        <legend>首次下载核销</legend>
        <label for="rid" class="field-label">资源 RID <span>必填</span></label>
        <input id="rid" v-model="settings.rid" placeholder="例如 AUTO_MAS" autocomplete="off" required />
        <div class="two-fields">
          <div><label for="os" class="field-label">OS <span>可留空</span></label><input id="os" v-model="settings.os" placeholder="例如 win" list="os-options" /><datalist id="os-options"><option>win</option><option>windows</option><option>linux</option><option>darwin</option><option>android</option></datalist></div>
          <div><label for="arch" class="field-label">Arch <span>可留空</span></label><input id="arch" v-model="settings.arch" placeholder="例如 x64" list="arch-options" /><datalist id="arch-options"><option>x64</option><option>amd64</option><option>arm64</option><option>386</option><option>arm</option></datalist></div>
        </div>
        <div class="two-fields">
          <div><label for="channel" class="field-label">更新通道</label><select id="channel" v-model="settings.channel"><option value="stable">stable · 正式版</option><option value="beta">beta · 测试版</option><option value="alpha">alpha · 开发版</option></select></div>
          <div><label for="download-size" class="field-label">首次下载长度</label><select id="download-size" v-model.number="settings.downloadMiB"><option v-for="size in 5" :key="size" :value="size">{{ size }} MiB</option></select></div>
        </div>
        <p class="field-help">OS / Arch 按资源发布配置填写；不区分平台的资源留空。</p>
      </fieldset>
      <fieldset :disabled="locked || connecting">
        <legend>闲鱼自动回复系统 <span class="optional-label">可选</span></legend>
        <label for="xianyu-url" class="field-label">系统根地址</label><input id="xianyu-url" v-model="settings.xianyuUrl" placeholder="http://127.0.0.1:9000" type="url" autocomplete="off" />
        <div class="two-fields">
          <div><label for="username" class="field-label">用户名</label><input id="username" v-model="username" placeholder="管理员用户名" autocomplete="username" /></div>
          <div><label for="password" class="field-label">密码</label><input id="password" v-model="password" placeholder="仅用于此次登录" type="password" autocomplete="current-password" /></div>
        </div>
        <div class="connect-actions"><button class="button secondary" :disabled="connecting" @click="connect"><LoaderCircle v-if="connecting" class="spin" :size="16" /><Link2 v-else :size="16" />{{ connecting ? '连接中' : username || password ? '登录并读取卡券' : '使用已存令牌连接' }}</button><span v-if="connected" class="connected-label"><Check :size="14" />已连接</span><button v-if="settings.accessToken" class="text-button muted" @click="emit('disconnect')">退出连接</button></div>
        <details class="advanced"><summary>使用访问令牌连接</summary><label for="access-token" class="field-label">访问令牌（JWT）</label><input id="access-token" v-model="settings.accessToken" :type="showToken ? 'text' : 'password'" autocomplete="off" placeholder="粘贴 auth_token" /><label class="checkbox-label"><input v-model="showToken" type="checkbox" />显示令牌</label></details>
        <p class="field-help">未连接或未选择目标时仅保存 CDK。</p>
      </fieldset>
      <fieldset :disabled="locked || !connected">
        <legend>录入目标 <span class="optional-label">可选</span></legend>
        <div v-for="key in plans" :key="key" class="two-fields target-mapping">
          <div v-for="kind in kinds" :key="kind"><label :for="`target-${key}-${kind}`" class="field-label">{{ PLAN_LABELS[key] }} · {{ KIND_LABELS[kind] }}</label><select :id="`target-${key}-${kind}`" :value="settings.targets[targetKey(key, kind)] || ''" @change="settings.targets[targetKey(key, kind)] = ($event.target as HTMLSelectElement).value"><option value="">仅保存 CDK</option><option v-for="card in cards" :key="card.id" :value="String(card.id)">{{ card.name }} · #{{ card.id }}</option></select></div>
        </div>
      </fieldset>
      <div class="settings-note"><ShieldCheck :size="18" /><p>自动录入期间请暂停目标卡券的发货与编辑，避免库存并发覆盖。</p></div>
    </div>
  </section>
</template>
