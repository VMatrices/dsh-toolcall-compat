window.__ModuleLoader__.load({
  id: '@local/dsh-toolcall-compat',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const namespace = 'local-toolcall-compat'
    const slot = 'settings.section'
    const dictionaries = {
      zh: {
        title: '工具调用兼容',
        enabled: '启用参数修正',
        enabledHint: '为符合下方白名单的模型修正常见工具调用参数错误。',
        thirdPartyFallback: '第三方工具空参数兜底',
        thirdPartyHint: '工具因可选空参数失败时，若能确认该参数可省略，会移除它并最多重试一次。',
        models: '模型白名单',
        providers: '提供方白名单',
        matching: '每行一条规则，同栏任意一条命中即可。普通文本按完整 ID 匹配，区分大小写。正则使用 /表达式/flags。留空表示不限，两栏都有规则时需要同时匹配。',
        loading: '正在读取设置…',
        unavailable: '当前无法读取工具调用兼容设置。',
        readOnly: '当前设置为只读。',
        invalid: '第 {line} 行正则无效',
        stale: '设置已在别处更新。可先复制草稿，再点击「载入当前设置」。',
        saveFailed: '保存失败。草稿已保留，可以重试。',
        saved: '已保存，后续工具调用将使用新规则。',
        save: '保存',
        saving: '正在保存…',
        discard: '放弃更改',
        reload: '载入当前设置',
      },
      en: {
        title: 'Tool call compatibility',
        enabled: 'Enable argument correction',
        enabledHint: 'Correct common tool call argument errors for models matching the allowlists below.',
        thirdPartyFallback: 'Handle empty arguments in third-party tools',
        thirdPartyHint: 'If a failed call identifies an empty optional argument that can be omitted, remove it and retry once.',
        models: 'Model allowlist',
        providers: 'Provider allowlist',
        matching: 'Enter one rule per line. Any rule in a list can match. Plain text matches the full ID and is case-sensitive. Use /pattern/flags for regex. Leave a list blank to match all IDs. When both lists have rules, both must match.',
        loading: 'Loading settings…',
        unavailable: 'Tool call compatibility settings are unavailable.',
        readOnly: 'These settings are read-only.',
        invalid: 'Invalid regular expression on line {line}',
        stale: 'Settings changed elsewhere. Copy your draft if needed, then load the current settings.',
        saveFailed: 'Could not save. Your draft is still available. Try again.',
        saved: 'Saved. The new rules apply to subsequent tool calls.',
        save: 'Save',
        saving: 'Saving…',
        discard: 'Discard changes',
        reload: 'Load current settings',
      },
    }

    const css = `
      .dsh-tool-compat { min-width: 0; max-width: 760px; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; }
      .dsh-tool-compat h2 { margin: 0; font-size: 18px; font-weight: 600; }
      .dsh-tool-compat form { margin-top: 12px; }
      .dsh-tool-compat fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
      .dsh-tool-compat label { font-weight: 500; }
      .dsh-tool-compat .toggle:first-child { border-top: 0.5px solid var(--dsw-alias-border-l2); }
      .dsh-tool-compat .toggle { display: flex; align-items: center; justify-content: space-between; gap: clamp(12px, 4vw, 24px); padding: 16px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); }
      .dsh-tool-compat .toggle-title { font-size: 14px; font-weight: 400; line-height: 20px; }
      .dsh-tool-compat .toggle-hint { display: block; margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 400; line-height: 18px; overflow-wrap: anywhere; }
      .dsh-tool-compat .toggle-switch {
        appearance: none; position: relative; flex: 0 0 auto; box-sizing: border-box; width: 36px; height: 20px; margin: 0;
        border: 0; border-radius: 999px; background: var(--dsw-alias-border-l2); cursor: pointer;
      }
      .dsh-tool-compat .toggle-switch:checked { background: var(--dsw-alias-label-primary); }
      .dsh-tool-compat .toggle-switch::before {
        content: ''; position: absolute; inset-block-start: 2px; inset-inline-start: 2px; width: 16px; height: 16px;
        border-radius: 50%; background: var(--dsw-alias-bg-base);
      }
      .dsh-tool-compat .toggle-switch:checked::before { inset-inline-start: 18px; }
      .dsh-tool-compat .toggle-switch:disabled { opacity: 0.55; cursor: default; }
      @media (forced-colors: active) {
        .dsh-tool-compat .toggle-switch { appearance: auto; width: 20px; }
        .dsh-tool-compat .toggle-switch::before { content: none; }
      }
      .dsh-tool-compat p { margin: 8px 0; overflow-wrap: anywhere; }
      .dsh-tool-compat .hint { color: var(--dsw-alias-label-secondary); }
      .dsh-tool-compat .field { display: grid; gap: 6px; margin-top: 16px; min-width: 0; }
      .dsh-tool-compat textarea {
        box-sizing: border-box; display: block; width: 100%; min-height: 78px; resize: vertical; padding: 8px 10px;
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1);
        font: inherit; font-family: ui-monospace, monospace; color: inherit;
      }
      .dsh-tool-compat :is(textarea, input, button):focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .dsh-tool-compat textarea[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
      .dsh-tool-compat .error { color: var(--dsw-alias-state-error-primary); }
      .dsh-tool-compat .success { color: var(--dsw-alias-state-success-primary); }
      .dsh-tool-compat .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
      .dsh-tool-compat button {
        font: inherit; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; min-height: 32px; padding: 4px 12px;
        background: var(--dsw-alias-bg-layer-1); color: inherit; cursor: pointer;
      }
      .dsh-tool-compat button[type="submit"] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
      .dsh-tool-compat button:not(:disabled):hover { background: var(--dsw-alias-bg-layer-2); }
      .dsh-tool-compat :is(button, textarea):disabled { opacity: 0.6; cursor: default; }
    `

    const toLines = text => text.split(/\r?\n/).map(line => line.trim())

    function invalidPatternLine(lines) {
      const invalid = lines.findIndex(rule => {
        if (!rule.startsWith('/')) return false
        const end = rule.lastIndexOf('/')
        if (end < 2) return true
        try {
          new RegExp(rule.slice(1, end), rule.slice(end + 1))
          return false
        } catch {
          return true
        }
      })
      return invalid < 0 ? undefined : invalid + 1
    }

    // Keep staged edits while a user switches settings sections or closes Settings.
    function editorStore() {
      let snapshot = { draft: null, saving: false, result: null }
      const listeners = new Set()
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        update(patch) {
          snapshot = { ...snapshot, ...patch }
          for (const listener of listeners) listener()
        },
      }
    }

    function SettingsPage({ form, editor, t }) {
      const snapshot = React.useSyncExternalStore(
        React.useCallback(listener => form.subscribe(listener), [form]),
        React.useCallback(() => form.getSnapshot(), [form]),
      )
      const { draft, saving, result } = React.useSyncExternalStore(editor.subscribe, editor.getSnapshot)
      const fieldId = React.useId()
      const hintId = `${fieldId}-matching`
      const title = h('h2', null, t('title'))
      if (snapshot.status !== 'ready') {
        return h('section', { className: 'dsh-tool-compat' }, title,
          h('p', { role: 'status' }, t(snapshot.status === 'loading' ? 'loading' : 'unavailable')))
      }

      const { value, revision, writable } = snapshot
      const current = {
        enabled: value.enabled,
        thirdPartyFallback: value.thirdPartyFallback ?? false,
        models: value.models.join('\n'),
        providers: value.providers.join('\n'),
        revision,
      }
      const editing = draft ?? current
      const models = toLines(editing.models)
      const providers = toLines(editing.providers)
      const invalidModel = invalidPatternLine(models)
      const invalidProvider = invalidPatternLine(providers)
      const stale = draft !== null && draft.revision !== revision
      const changes = []
      for (const key of ['enabled', 'thirdPartyFallback']) {
        if (editing[key] !== current[key]) changes.push({ op: 'set', path: [key], value: editing[key] })
      }
      for (const [key, lines] of [['models', models], ['providers', providers]]) {
        const entries = lines.filter(Boolean)
        if (editing[key] !== current[key] && JSON.stringify(entries) !== JSON.stringify(value[key])) {
          changes.push({ op: 'set', path: [key], value: entries })
        }
      }
      const canSave = writable && !saving && !stale && changes.length > 0
        && invalidModel === undefined && invalidProvider === undefined

      function update(field, value) {
        const previous = editor.getSnapshot().draft ?? current
        editor.update({ draft: { ...previous, [field]: value }, result: null })
      }

      async function save(event) {
        event.preventDefault()
        if (!canSave || editor.getSnapshot().saving) return
        editor.update({ saving: true, result: null })
        try {
          if (await form.mutate(changes, editing.revision)) {
            editor.update({ draft: null, result: 'saved' })
          } else {
            editor.update({ result: 'saveFailed' })
          }
        } catch {
          editor.update({ result: 'saveFailed' })
        } finally {
          editor.update({ saving: false })
        }
      }

      function field(name, invalid, placeholder) {
        const id = `${fieldId}-${name}`
        const issue = `${id}-error`
        return h('div', { className: 'field' },
          h('label', { htmlFor: id }, t(name)),
          h('textarea', {
            id, value: editing[name], placeholder, rows: 3, spellCheck: false,
            autoComplete: 'off', autoCapitalize: 'off',
            'aria-invalid': invalid !== undefined,
            'aria-describedby': invalid === undefined ? hintId : `${hintId} ${issue}`,
            onChange: event => update(name, event.target.value),
          }),
          h('div', { id: issue, className: 'error', 'aria-live': 'polite' },
            invalid === undefined ? null : t('invalid', { line: invalid })))
      }

      const notice = saving ? null : stale ? 'stale' : result
      return h('section', { className: 'dsh-tool-compat' }, title,
        h('form', { onSubmit: save, 'aria-busy': saving },
          h('fieldset', { disabled: saving || !writable },
            ...[['enabled', 'enabledHint'], ['thirdPartyFallback', 'thirdPartyHint']].map(([key, hint]) => {
              const id = `${fieldId}-${key}`
              return h('label', { className: 'toggle', key },
                h('span', null,
                  h('span', { className: 'toggle-title', id }, t(key)),
                  h('span', { className: 'toggle-hint', id: `${id}-hint` }, t(hint))),
                h('input', { type: 'checkbox', role: 'switch', className: 'toggle-switch', checked: editing[key],
                  'aria-labelledby': id, 'aria-describedby': `${id}-hint`,
                  onChange: event => update(key, event.target.checked) }))
            }),
            h('p', { className: 'hint', id: hintId }, t('matching')),
            field('models', invalidModel, 'gpt-5.6-terra\n/^gpt-/i'),
            field('providers', invalidProvider, 'openai\n/^gateway-/')),
          !writable && h('p', { className: 'hint', role: 'status' }, t('readOnly')),
          h('div', { className: 'actions' },
            h('button', { type: 'submit', disabled: !canSave }, t(saving ? 'saving' : 'save')),
            draft !== null && h('button', { type: 'button', disabled: saving, onClick: () => {
              editor.update({ draft: null, result: null })
            } }, t(stale ? 'reload' : 'discard'))),
          notice && h('p', { role: notice === 'saved' ? 'status' : 'alert', className: notice === 'saved' ? 'success' : 'error' }, t(notice))))
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        const t = ctx.locale.bind(namespace)
        ctx.effect(() => ctx.locale.register(namespace, dictionaries))
        ctx.effect(() => ctx.configForms.whileServed([namespace], () => {
          const form = ctx.configForms.get(namespace)
          const editor = editorStore()
          return ctx.slots.inject(slot, () => ctx.slots.register({
            name: slot, id: namespace, order: 40, label: () => t('title'), locale: namespace,
          }, props => h(React.Fragment, null, h('style', null, css), h(SettingsPage, { form, editor, t: props.t }))))
        }))
      },
    }
  },
})
