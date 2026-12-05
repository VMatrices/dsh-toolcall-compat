import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const packageDir = fileURLToPath(new URL('../', import.meta.url))
const scratch = fileURLToPath(new URL('../../test-results/', import.meta.url))
const installAnchor = join(process.env.DSH_INSTALL_DIR, 'package.json')
const requireFromDsh = createRequire(installAnchor)
const load = name => import(pathToFileURL(requireFromDsh.resolve(`@deepseek-ai/${name}`)).href)

const [{ boot, createRuntimeResolution, evaluatePluginCompatibility, loadProfileDirectory, PluginPackages, readPluginMeta, resolvePluginResource },
  { default: LlmRuntime, LlmAdapter, BlockAssembler, markAgentLoopRequest },
  { Session }, { setSandboxMode }, { createScope }] = await Promise.all([
  load('dsh-app-boot'), load('dsh-llm'), load('dsh-session'),
  load('dsh-sandbox-policy'), load('dsh-scope'),
])

const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'))
const hostManifest = JSON.parse(await readFile(installAnchor, 'utf8'))
assert.equal(evaluatePluginCompatibility(manifest, {}, hostManifest.version), undefined)

await test('DSH accepts newer 0.2 releases and keeps the supported version boundaries', () => {
  for (const version of ['0.2.2-rc.5', '0.2.2-rc.6', '0.2.2', '0.2.3']) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version)
  }
  for (const version of ['0.2.2-rc.4', '0.3.0-rc.1', '0.3.0']) {
    assert.deepEqual(evaluatePluginCompatibility(manifest, {}, version)?.requirements,
      { 'engines.dsh': manifest.engines.dsh }, version)
  }
})

const ordinary = {
  description: 'Show current location', command: 'Get-Location', timeoutMs: 15000,
  workdir: '.', run_in_background: false,
}
const redundant = { ...ordinary, sandbox_permissions: 'workspace-write', justification: '' }
const completedCall = (args, name = 'pwsh', index = 0) => ({
  type: 'block-end', index,
  block: { type: 'tool-call', name, id: `compat-case-${index}`, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
})
const finish = reason => ({ type: 'finish', reason: { kind: reason } })

class LocalAdapter extends LlmAdapter {
  responses = []
  requests = []
  async *stream(options) {
    this.requests.push(options)
    yield* this.responses.shift()
  }
}

async function fixture(t) {
  await mkdir(scratch, { recursive: true })
  const root = await mkdtemp(join(scratch, 'run-'))
  assert.equal(dirname(root), scratch.replace(/[\\/]$/, ''))
  assert.match(basename(root), /^run-/)
  let ctx
  t.after(async () => {
    try { await ctx?.fiber.dispose() }
    finally { await rm(root, { recursive: true }) }
  })

  const profileDir = join(root, 'profiles', 'fixture')
  const scopeDir = join(profileDir, 'node_modules', '@local')
  await mkdir(scopeDir, { recursive: true })
  await symlink(packageDir, join(scopeDir, 'dsh-toolcall-compat'), process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(join(profileDir, 'package.json'), JSON.stringify({
    name: 'toolcall-compat-fixture', private: true,
    dependencies: { [manifest.name]: `link:${packageDir}` },
    dsh: { profile: { bundles: [manifest.name] } },
  }))
  const configPath = join(profileDir, 'cordis.yml')
  await writeFile(configPath, [
    ['config-editor', 'dsh-config-editor'], ['settings', 'dsh-settings'],
    ['system-prompt', 'dsh-system-prompt'], ['tools', 'dsh-tools'],
    ['executor', 'dsh-tool-executor-native'], ['session-projection', 'dsh-session-projection'],
    ['sandbox-policy', 'dsh-sandbox-policy'], ['agents', 'dsh-agent'],
    ['working-directory-tool', 'dsh-tool-working-directory'],
    ['pwsh', 'dsh-tool-pwsh'], ['bash', 'dsh-tool-bash'], ['file-tools', 'dsh-tool-fs'],
  ].map(([id, name]) => {
    const config = id === 'file-tools' ? '{ applyPatch: true }' : '{}'
    const inject = ['pwsh', 'bash', 'file-tools'].includes(id) ? '\n  inject: [sandboxPolicy]' : ''
    return `- id: ${id}\n  name: '@deepseek-ai/${name}'\n  config: ${config}${inject}`
  }).join('\n') + '\n')

  const profile = loadProfileDirectory('compat-test', profileDir, installAnchor)
  assert.equal(profile.skippedBundles.length, 0)
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: root })
  assert.equal(resolution.linkedRoots[0]?.name, manifest.name)
  const directoryChanges = []
  const shellCalls = []
  const approvalCalls = []
  const simulated = { sandboxDenied: false, approvalOutcome: 'rejected' }
  const adapter = new LocalAdapter()
  ctx = await boot('compat-test', configPath, profile.layers.flatMap(layer => layer.patches), async host => {
    await host.plugin(PluginPackages, { resolution })
    host.provide('profileContext', {
      name: 'fixture', dir: profileDir, patchPath: profile.patchPath, installAnchor,
      home: root, cwd: root, startedBundles: [manifest.name], overlays: [],
    })
    await host.plugin(LlmRuntime)
    host.provide('workingDirectory', {
      ensure: async () => root,
      set: async (_agent, path) => {
        directoryChanges.push(path)
        return join(root, path)
      },
    })
    host.provide('shellEnv', { collect: () => ({}) })
    host.provide('fs', { sandboxMode: 'read-only' })
    host.provide('shell', {
      sandboxMode: 'read-only',
      resolve: request => ({ ...request, workdir: request.workdir ?? root, timeoutMs: request.timeoutMs ?? 10000 }),
      execute: async spec => {
        shellCalls.push(spec)
        const denied = simulated.sandboxDenied
        return { result: async () => ({
          exitCode: denied ? 1 : 0, signal: null, timedOut: false, aborted: false, timeoutMs: spec.timeoutMs,
          stdout: { text: denied ? '' : spec.workdir, truncated: false }, stderr: { text: '', truncated: false },
          sandbox: { mode: spec.sandboxPolicy.mode, denied },
        }) }
      },
    })
  })
  assert.ok(ctx.tools.get('pwsh'))
  assert.equal(ctx.sandboxPolicy.defaultMode, 'read-only')
  const entries = [...ctx.loader.entries()]
  const entry = entries.find(entry => entry.options.name === manifest.name)
  assert.ok(entry, `Expected bundle among ${entries.map(entry => entry.options.name).join(', ')}`)
  assert.equal(entry.fiber?.state, 2, 'Cordis FiberState.ACTIVE')
  ctx.llm.registerAdapter(['gateway', 'other'], adapter)
  const entryURL = pathToFileURL(configPath).href
  const plugin = await import(pathToFileURL(resolvePluginResource(manifest.name, entryURL)).href)

  let sequence = 0
  const makeAgent = (mode, suffix = '') => {
    const id = `compat-${++sequence}${suffix}`
    const session = Session.create(id)
    setSandboxMode(session, mode)
    return { id, session }
  }
  const prepare = async (agent, chunks, overrides = {}, useMarker = true) => {
    const signal = overrides.signal ?? new AbortController().signal
    const modelSelection = { provider: overrides.provider ?? 'gateway', model: overrides.model ?? 'gateway/GPT-test' }
    const toolSet = await ctx.tools.resolve({ agent, modelSelection, signal: new AbortController().signal })
    const descriptions = ctx.tools.schemas(agent, toolSet)
    const prepared = await ctx.llm.prepareCall(modelSelection, signal.aborted ? undefined : signal)
    const request = Object.freeze({
      ...prepared.config, messages: [], tools: descriptions, sessionId: agent.id, signal, ...overrides,
    })
    adapter.responses.push(chunks)
    const received = []
    const assembler = new BlockAssembler()
    await ctx.agents.withInitiator(agent, async () => {
      for await (const chunk of prepared.stream(useMarker ? markAgentLoopRequest(request) : request)) {
        received.push(chunk)
        assembler.push(chunk)
      }
    })
    return { request, received, assembler, toolSet }
  }
  const dispatch = async (agent, prepared, log) => {
    try {
      const result = await ctx.tools.execute({
        agent, signal: prepared.request.signal, toolSet: prepared.toolSet, calls: prepared.assembler.blocks(), log,
      })
      return result.results.map(call => call.result)
    } finally { prepared.toolSet.dispose() }
  }
  const registerApproval = () => ctx.provide('approval', { request: async request => {
    approvalCalls.push(request)
    return simulated.approvalOutcome
  } })
  return { ctx, entry, plugin, adapter, makeAgent, prepare, dispatch, registerApproval, shellCalls, approvalCalls, simulated, entryURL, directoryChanges, root }
}

await test('Current DSH Host bundle and native PowerShell dispatch', async t => {
  const f = await fixture(t)
  const { ctx, makeAgent, prepare, dispatch, approvalCalls, shellCalls, simulated } = f
  const raw = completedCall(redundant)
  const toolResponse = chunk => [chunk, finish('tool-calls')]
  const message = result => result.content.map(block => block.text).join('\n')

  await t.test('linked bundle activates, resolves its exports, and provides a validated config', () => {
    const config = f.plugin.Config['~standard']
    const descriptor = ctx.settings.describe().find(row => row.ns === 'local-toolcall-compat')
    assert.equal(descriptor?.autoGenerate, false)
    assert.deepEqual(descriptor.value, { enabled: true, thirdPartyFallback: false, models: [], providers: [] })
    assert.ok(config.validate({ providers: 'gateway' }).issues?.length)
    const meta = readPluginMeta(manifest.name, f.entryURL)
    assert.equal(meta.error, undefined)
    assert.deepEqual(meta.title, { en: 'Tool call compatibility', zh: '工具调用兼容' })
    assert.match(meta.description.en, /PowerShell/)
    assert.match(meta.description.zh, /PowerShell/)
    assert.match(meta.icon, /^data:image\/svg\+xml;base64,/)
  })

  await t.test('original empty-justification failure before dispatch', async () => {
    const agent = makeAgent('danger-full-access')
    const prepared = await prepare(agent, toolResponse(raw), {}, false)
    assert.deepEqual(prepared.assembler.blocks(), [raw.block])
    const [result] = await dispatch(agent, prepared)
    assert.match(message(result), /invalid justification: expected a non-empty sentence/)
    assert.equal(shellCalls.length, 0)
  })

  await t.test('empty cd reads the current directory while nonempty paths pass through', async () => {
    const agent = makeAgent('read-only')
    const name = 'working_directory'
    const empty = completedCall({ cd: '' }, name)
    const baseline = await prepare(agent, toolResponse(empty), {}, false)
    assert.match(message((await dispatch(agent, baseline))[0]), /cd must not be empty/)

    const normalized = await prepare(agent, toolResponse(empty))
    assert.deepEqual(normalized.assembler.blocks(), [completedCall({}, name).block])
    assert.equal((await dispatch(agent, normalized))[0].value.cwd, f.root)
    assert.deepEqual(f.directoryChanges, [])

    const change = completedCall({ cd: 'subdir' }, name)
    const prepared = await prepare(agent, toolResponse(change))
    assert.deepEqual(prepared.assembler.blocks(), [change.block])
    assert.equal((await dispatch(agent, prepared))[0].value.cwd, join(f.root, 'subdir'))
    assert.deepEqual(f.directoryChanges, ['subdir'])

    const unchanged = [{}, { cd: ' ' }, { cd: null }].map((args, index) => completedCall(args, name, index))
    const passthrough = await prepare(agent, [...unchanged, finish('tool-calls')])
    try { assert.deepEqual(passthrough.received, [...unchanged, finish('tool-calls')]) }
    finally { passthrough.toolSet.dispose() }
  })

  await t.test('subagent empty route defaults without discarding explicit or incomplete selections', async () => {
    const { defineTool } = await load('dsh-tools')
    const descriptions = {
      provider: 'Child LLM provider id; requires `model`.',
      model: 'Model id within that provider; requires `provider`.',
      reasoning_effort: 'Reasoning effort id; requires `provider` and `model`.',
    }
    const disposers = ['subagent', 'subagent_fork'].map(name => ctx.tools.register(defineTool({
      name, description: 'Test delegation schema',
      parameters: Object.fromEntries(Object.entries(descriptions).map(([key, description]) => [key, { type: 'string', description }])),
      output: { schema: { type: 'string' }, render: () => [] },
      execute: async () => 'unused',
    })))
    try {
      const agent = makeAgent('read-only')
      const task = { cwd: '.', name: 'frontend', description: 'Implement frontend', prompt: 'Implement the frontend.' }
      const cases = [
        ['subagent', { provider: '', model: '', reasoning_effort: '' }, {}],
        ['subagent_fork', { provider: '' }, {}],
        ['subagent', { provider: 'gateway', model: 'selected', reasoning_effort: '' }, { provider: 'gateway', model: 'selected' }],
        ['subagent', { provider: '', model: 'selected', reasoning_effort: '' }],
        ['subagent', { provider: '', model: '', reasoning_effort: 'high' }],
        ['subagent', { provider: null, model: '', reasoning_effort: '' }],
      ]
      const calls = cases.map(([name, args], index) => completedCall({ ...task, ...args }, name, index))
      const prepared = await prepare(agent, [...calls, finish('tool-calls')])
      try {
        assert.deepEqual(prepared.assembler.blocks(), cases.map(([name, args, expected], index) =>
          completedCall({ ...task, ...(expected ?? args) }, name, index).block))
      } finally { prepared.toolSet.dispose() }
    } finally { for (const dispose of disposers) await dispose() }
  })

  await t.test('third-party fallback removes an explicitly rejected child route and retries once', async () => {
    const { defineTool } = await load('dsh-tools')
    const ns = 'local-toolcall-compat'
    const setFallback = value => ctx.settings.mutate(ns, [{ op: 'set', path: ['thirdPartyFallback'], value }])
    const agent = makeAgent('read-only')
    agent.session.append('request/context', { provider: 'gateway', model: 'gateway/GPT-test' })
    const attempts = []
    const task = {
      cwd: '.', description: 'Review timeout UX', name: 'review-timeout-ux', prompt: 'Read-only review.',
    }
    let failure = 'service unavailable'
    const dispose = ctx.tools.register(defineTool({
      name: 'subagent', description: 'Test child route rejection',
      parameters: {
        ...task,
        provider: { type: 'string', description: 'Child LLM provider id; requires `model`.' },
        model: { type: 'string', description: 'Model id within that provider; requires `provider`.' },
        reasoning_effort: { type: 'string', description: 'Reasoning effort id; requires `provider` and `model`.' },
      },
      output: { schema: { type: 'string' }, render: () => [] },
      async execute(args) {
        attempts.push(args)
        if (args.provider === 'openai' && args.model === 'gpt-6') throw new Error('child LLM route "openai/gpt-6" is not allowed for this Session')
        if (failure === 'twice') throw new Error('child LLM route "default/model" is not allowed for this Session')
        return 'ok'
      },
    }))
    try {
      await setFallback(false)
      const disabled = completedCall({ ...task, provider: 'openai', model: 'gpt-6', reasoning_effort: 'low' }, 'subagent')
      const disabledPrepared = await prepare(agent, [disabled, finish('tool-calls')])
      assert.equal((await dispatch(agent, disabledPrepared))[0].isError, true)
      assert.deepEqual(attempts, [{ ...task, provider: 'openai', model: 'gpt-6', reasoning_effort: 'low' }])

      await setFallback(true)
      const rejected = completedCall({ ...task, provider: 'openai', model: 'gpt-6', reasoning_effort: 'low' }, 'subagent')
      const prepared = await prepare(agent, [rejected, finish('tool-calls')])
      assert.equal((await dispatch(agent, prepared))[0].isError, false)
      assert.deepEqual(attempts.slice(1), [
        { ...task, provider: 'openai', model: 'gpt-6', reasoning_effort: 'low' },
        { ...task, reasoning_effort: 'low' },
      ])

      failure = 'twice'
      const twice = completedCall({ ...task, provider: 'default', model: 'model', reasoning_effort: 'low' }, 'subagent_fork')
      const twicePrepared = await prepare(agent, [twice, finish('tool-calls')])
      assert.equal((await dispatch(agent, twicePrepared))[0].isError, true)
      assert.deepEqual(attempts.slice(3), [
        { ...task, provider: 'default', model: 'model', reasoning_effort: 'low' },
        { ...task, reasoning_effort: 'low' },
      ])
    } finally {
      await dispose()
      await setFallback(false)
    }
  })

  await t.test('third-party fallback retries a rejected optional empty argument at most once', async () => {
    const { defineTool } = await load('dsh-tools')
    const ns = 'local-toolcall-compat'
    const setFallback = value => ctx.settings.mutate(ns, [{ op: 'set', path: ['thirdPartyFallback'], value }])
    const agent = makeAgent('read-only')
    agent.session.append('request/context', { provider: 'gateway', model: 'gateway/GPT-test' })
    for (const name of ['image_generate_lite', 'another_plugin_tool']) {
      const attempts = []
      let failure = 'references must contain 1–5 images; omit for a new image'
      const dispose = ctx.tools.register(defineTool({
        name, description: 'Test optional input',
        parameters: { references: { type: 'array', items: { type: 'string' } }, text: { type: 'string' } },
        output: { schema: { type: 'string' }, render: () => [] },
        async execute(args) {
          attempts.push(args)
          if (args.references?.length === 0) {
            throw new Error(failure === 'twice' ? 'references must contain 1–5 images; omit for a new image' : failure)
          }
          if (failure === 'twice') throw new Error('text must be non-empty; omit it to use the default')
          return 'ok'
        },
      }))
      const call = async () => {
        const chunk = completedCall({ references: [], text: '' }, name)
        const prepared = await prepare(agent, [chunk, finish('tool-calls')])
        assert.deepEqual(prepared.assembler.blocks(), [chunk.block])
        return (await dispatch(agent, prepared))[0]
      }
      try {
        await setFallback(false)
        assert.equal((await call()).isError, true)
        assert.equal(attempts.length, 1)
        await setFallback(true)
        assert.equal((await call()).isError, false)
        assert.deepEqual(attempts.slice(1), [{ references: [], text: '' }, { text: '' }])
        failure = 'service unavailable'
        assert.equal((await call()).isError, true)
        assert.equal(attempts.length, 4)
        failure = 'twice'
        assert.equal((await call()).isError, true)
        assert.deepEqual(attempts.slice(4), [{ references: [], text: '' }, { text: '' }])
      } finally { await dispose() }
    }
    await setFallback(false)
  })

  for (const mode of ['workspace-write', 'danger-full-access']) {
    await t.test(`redundant fields omitted under ${mode} with exactly one dispatch`, async () => {
      const agent = makeAgent(mode)
      const before = shellCalls.length
      const prepared = await prepare(agent, toolResponse(raw))
      assert.deepEqual(prepared.assembler.blocks(), [completedCall(ordinary).block])
      const [result] = await dispatch(agent, prepared)
      assert.equal(result.isError, false)
      assert.equal(shellCalls.length, before + 1)
      const spec = shellCalls.at(-1)
      assert.equal(spec.sandboxPolicy.mode, mode)
      assert.equal(spec.command, ordinary.command)
      assert.equal(spec.timeoutMs, ordinary.timeoutMs)
      assert.equal(approvalCalls.length, 0)
    })
  }

  await t.test('edit omits an unused justification only for redundant permissions', async () => {
    const args = { file_path: 'main.go', old_string: 'old', new_string: 'new', replace_all: false }
    const call = completedCall({ ...args, justification: 'unused', sandbox_permissions: 'workspace-write' }, 'edit')
    for (const mode of ['danger-full-access', 'read-only']) {
      const prepared = await prepare(makeAgent(mode), toolResponse(call))
      try {
        const expected = mode === 'danger-full-access' ? completedCall(args, 'edit') : call
        assert.deepEqual(prepared.assembler.blocks(), [expected.block])
      } finally { prepared.toolSet.dispose() }
    }
  })

  await t.test('installed schemas for Bash and file mutation tools are recognized', async () => {
    const agent = makeAgent('workspace-write')
    const cases = [
      ['bash', { description: 'Print a line', command: 'pwd' }],
      ['write', { file_path: 'example.txt', content: 'content' }],
      ['edit', { file_path: 'example.txt', old_string: 'old', new_string: 'new' }],
      ['apply_patch', { input: '*** Begin Patch\n*** End Patch' }],
    ]
    const chunks = cases.map(([name, args], index) => completedCall({
      ...args, sandbox_permissions: 'workspace-write', justification: '',
    }, name, index))
    const prepared = await prepare(agent, [...chunks, finish('tool-calls')])
    assert.deepEqual(prepared.assembler.blocks(), cases.map(([name, args], index) => completedCall(args, name, index).block))
    prepared.toolSet.dispose()
  })

  await t.test('only proven redundant fields change in a mixed stream', async () => {
    const agent = makeAgent('workspace-write')
    const untouched = [
      completedCall(ordinary, 'pwsh', 1),
      completedCall({ ...redundant, sandbox_permissions: 'danger-full-access' }, 'pwsh', 2),
      completedCall({ ...redundant, justification: 'Request more access.' }, 'pwsh', 3),
      completedCall({ ...ordinary, justification: '' }, 'pwsh', 4),
      completedCall({ ...ordinary, sandbox_permissions: 'workspace-write' }, 'pwsh', 5),
      completedCall({ ...redundant, justification: null }, 'pwsh', 6),
      completedCall({ ...redundant, sandbox_permissions: 'read-only' }, 'pwsh', 7),
      completedCall('{"justification":"","sandbox_permissions":', 'pwsh', 8),
      completedCall('{"justification":"","sandbox_permissions":"workspace-write","timeoutMs":9007199254740993}', 'pwsh', 9),
      completedCall(redundant, 'mcp__other__pwsh', 10),
      completedCall(redundant, 'run_code', 11),
      { type: 'tool-call-delta', index: 12, id: 'delta-only', name: 'pwsh', argumentsDelta: raw.block.arguments },
      { type: 'text-delta', index: 13, text: 'Continue' },
    ]
    const first = completedCall({ ...redundant, justification: ' \t\n' })
    const delta = { type: 'tool-call-delta', index: 0, id: first.block.id, name: 'pwsh', argumentsDelta: first.block.arguments }
    const terminal = { ...finish('tool-calls'), replayState: { response: { fixture: 'raw' } } }
    const prepared = await prepare(agent, [delta, first, ...untouched, terminal])
    assert.deepEqual(prepared.received, [delta, completedCall(ordinary), ...untouched, terminal])
    assert.deepEqual(prepared.assembler.replayState, terminal.replayState)
    prepared.toolSet.dispose()
  })

  await t.test('session, declaration, and scoped shadow constrain normalization', async () => {
    const agent = makeAgent('danger-full-access')
    const definitions = ctx.tools.schemas(agent)
    const pwsh = definitions.find(tool => tool.name === 'pwsh')
    const differentDescription = structuredClone(pwsh)
    differentDescription.parameters.properties.justification.description = 'Some connector-specific note'
    for (const options of [
      { sessionId: 'someone-else' }, { tools: undefined, toolHistory: { tools: definitions, updates: [] } },
      { tools: [differentDescription] },
    ]) {
      const prepared = await prepare(agent, toolResponse(raw), options)
      assert.deepEqual(prepared.assembler.blocks(), [raw.block])
      prepared.toolSet.dispose()
    }
    const scope = createScope(ctx, agent)
    try {
      await scope.ctx.plugin({
        inject: ['tools'],
        apply(scoped) { scoped.tools.register({ ...ctx.tools.get('pwsh'), ...differentDescription }) },
      })
      const prepared = await prepare(agent, toolResponse(raw), { tools: definitions })
      assert.deepEqual(prepared.assembler.blocks(), [raw.block])
      prepared.toolSet.dispose()
    } finally { await scope.dispose() }
  })

  await t.test('read-only empty wider request and native sandbox denial stay effective', async () => {
    const readOnly = makeAgent('read-only')
    const before = shellCalls.length
    const wider = await prepare(readOnly, toolResponse(raw))
    assert.deepEqual(wider.assembler.blocks(), [raw.block])
    assert.match(message((await dispatch(readOnly, wider))[0]), /invalid justification/)
    assert.equal(shellCalls.length, before)

    const workspace = makeAgent('workspace-write')
    simulated.sandboxDenied = true
    try {
      const [result] = await dispatch(workspace, await prepare(workspace, toolResponse(raw)))
      assert.match(message(result), /\[sandbox: file access denied under workspace-write mode\]/)
      assert.equal(shellCalls.length, before + 1)
      assert.equal(shellCalls.at(-1).sandboxPolicy.mode, 'workspace-write')
    } finally { simulated.sandboxDenied = false }
  })

  await t.test('genuine widening preserves original reason and uses DSH approval', async () => {
    const agent = makeAgent('read-only')
    const call = completedCall({ ...redundant, justification: 'Need to write within the workspace.' })
    const before = shellCalls.length
    const unapproved = await prepare(agent, toolResponse(call))
    assert.deepEqual(unapproved.assembler.blocks(), [call.block])
    assert.match(message((await dispatch(agent, unapproved))[0]), /no approval service/)
    assert.equal(shellCalls.length, before)

    const disposeApproval = f.registerApproval()
    try {
      for (const [outcome, text] of [['rejected', /rejected/], ['cancelled', /cancelled/], ['unavailable', /no approval channel/]]) {
        simulated.approvalOutcome = outcome
        assert.match(message((await dispatch(agent, await prepare(agent, toolResponse(call))))[0]), text)
        assert.equal(shellCalls.length, before)
      }
      simulated.approvalOutcome = 'allowed-once'
      const [granted] = await dispatch(agent, await prepare(agent, toolResponse(call)))
      assert.equal(granted.isError, false)
      assert.equal(shellCalls.length, before + 1)
      assert.equal(shellCalls.at(-1).sandboxPolicy.mode, 'workspace-write')
      assert.equal(ctx.sandboxPolicy.resolve({ session: agent.session }).mode, 'read-only')
      assert.equal(approvalCalls.length, 4)
      assert.ok(approvalCalls.every(request => request.agent.id === agent.id && request.toolName === 'pwsh'
        && request.callId === call.block.id && request.reason === 'escalate sandbox to workspace-write: Need to write within the workspace.'))
    } finally { await disposeApproval() }
  })

  await t.test('durable assistant, dispatch log, and next provider request agree', async () => {
    const agent = makeAgent('workspace-write')
    const session = agent.session
    const position = { turn: 1, step: 1 }
    session.append('turn/start', { turn: 1 })
    session.append('step/start', position)
    const prepared = await prepare(agent, toolResponse(raw))
    const assistant = prepared.assembler.message({ provider: 'gateway', model: 'gateway/GPT-test' })
    session.append('assistant/message', { ...position, message: assistant, stream: [] }, { surfaceOp: 'append' })
    const [result] = await dispatch(agent, prepared, position)
    assert.equal(result.isError, false)
    const event = session.snapshotEvents().find(event => event.type === 'tool/call')
    assert.equal(event.data.arguments, assistant.content[0].arguments)
    const restored = Session.create(session.id, structuredClone(session.snapshotEvents()))
    const next = await prepare(agent, [finish('stop')], { messages: restored.deriveMessages() })
    const replayed = f.adapter.requests.at(-1).messages.find(entry => entry.role === 'assistant')
    assert.deepEqual(JSON.parse(replayed.content[0].arguments), ordinary)
    next.toolSet.dispose()
  })

  await t.test('cancellation before dispatch leaves the shell idle', async () => {
    const agent = makeAgent('danger-full-access')
    const abort = new AbortController()
    const before = shellCalls.length
    const prepared = await prepare(agent, toolResponse(raw), { signal: abort.signal })
    abort.abort()
    const [result] = await dispatch(agent, prepared)
    assert.equal(result.isError, true)
    assert.equal(shellCalls.length, before)
  })

  await t.test('settings writes update both allowlists on the running plugin and fence stale editors', async () => {
    const ns = 'local-toolcall-compat'
    const originalFiber = f.entry.fiber
    const agent = makeAgent('danger-full-access')
    const check = async (provider, model, normalized) => {
      const prepared = await prepare(agent, toolResponse(raw), { provider, model })
      try { assert.deepEqual(prepared.assembler.blocks(), [normalized ? completedCall(ordinary).block : raw.block]) }
      finally { prepared.toolSet.dispose() }
    }
    const settings = () => ctx.settings.describe().find(row => row.ns === ns)
    const set = (field, value) => ({ op: 'set', path: [field], value })
    const firstRevision = settings().revision
    await check('other', 'non-gpt-model', true)
    await ctx.settings.mutate(ns, [set('models', ['exact', '/^team\\/model-/gi', '  ']), set('providers', ['/^gateway$/'])], firstRevision)
    assert.deepEqual(settings().value.providers, ['/^gateway$/'])
    const persisted = await readFile(ctx.profileContext.patchPath, 'utf8')
    assert.match(persisted, /models:/)
    assert.match(persisted, /providers:/)
    assert.doesNotMatch(persisted, /autoGpt:/)
    assert.equal(f.entry.fiber, originalFiber)
    await assert.rejects(ctx.settings.mutate(ns, [set('enabled', false)], firstRevision), /revision|conflict/i)
    await check('gateway', 'exact', true)
    await check('gateway', 'Exact', false)
    await check('gateway', 'team/Model-one', true)
    await check('gateway', 'team/Model-one', true)
    await check('other', 'exact', false)
    await check('gateway', 'other-model', false)
    await ctx.settings.mutate(ns, [set('models', []), set('providers', ['gateway'])], settings().revision)
    await check('gateway', 'other-model', true)
    await check('other', 'other-model', false)
    await ctx.settings.mutate(ns, [set('providers', []), set('models', ['exact'])], settings().revision)
    await check('other', 'exact', true)
    await check('other', 'other-model', false)
    await ctx.settings.mutate(ns, [set('models', ['/[/'])], settings().revision)
    await check('other', 'other-model', false)
    await ctx.settings.mutate(ns, [set('models', []), set('enabled', false)], settings().revision)
    await check('other', 'other-model', false)
    await ctx.settings.mutate(ns, [set('enabled', true)], settings().revision)
    await check('other', 'other-model', true)
    assert.equal(f.entry.fiber, originalFiber)
  })

  await t.test('unloading removes interception', async () => {
    await f.entry.fiber.dispose()
    const agent = makeAgent('danger-full-access')
    const noPlugin = await prepare(agent, toolResponse(raw))
    assert.deepEqual(noPlugin.assembler.blocks(), [raw.block])
    noPlugin.toolSet.dispose()
  })
})
