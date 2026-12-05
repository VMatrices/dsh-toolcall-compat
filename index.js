import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { ESCALATION_TARGETS, WIDER_MODES, sandboxPermissionsDescription } from '@deepseek-ai/dsh-sandbox'
import Schema from '@deepseek-ai/schemastery'

export const name = 'local-toolcall-compat'
export const inject = ['agents', 'llm', 'sandboxPolicy', 'tools']

const whitelist = description => Schema.array(Schema.string()).default([]).description(description).volatile()

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('Normalize redundant sandbox arguments.').volatile(),
  thirdPartyFallback: Schema.boolean().default(false).description('Normalize known empty optional arguments in third-party tools.').volatile(),
  models: whitelist('Exact model IDs or /pattern/flags. Empty matches every model.'),
  providers: whitelist('Exact provider IDs or /pattern/flags. Empty matches every provider.'),
})

function compileWhitelist(entries) {
  const exact = new Set()
  const patterns = []
  for (const entry of entries) {
    if (typeof entry !== 'string') throw new TypeError('Whitelist entries must be strings')
    const rule = entry.trim()
    if (rule === '') continue
    if (!rule.startsWith('/')) {
      exact.add(rule)
      continue
    }
    const end = rule.lastIndexOf('/')
    if (end < 2) throw new SyntaxError('Expected /pattern/flags')
    patterns.push(new RegExp(rule.slice(1, end), rule.slice(end + 1)))
  }
  if (exact.size === 0 && patterns.length === 0) return () => true
  return id => exact.has(id) || patterns.some(pattern => {
    pattern.lastIndex = 0
    return pattern.test(id)
  })
}

function liveMatcher(field) {
  let previous
  let test = () => false
  return id => {
    const entries = field.get()
    if (entries !== previous) {
      previous = entries
      try {
        test = compileWhitelist(entries)
      } catch {
        // Malformed rules from a hand-written patch must never widen the match.
        test = () => false
      }
    }
    return test(id)
  }
}

const NATIVE_TOOL_SUBJECTS = new Map([
  ['pwsh', 'command'],
  ['bash', 'command'],
  ['write', 'file operation'],
  ['edit', 'file operation'],
  ['apply_patch', 'file operation'],
])

function hasNativeEscalationFields(parameters, subject) {
  if (parameters?.type !== 'object') return false

  const { sandbox_permissions: permissions, justification } = parameters.properties ?? {}
  const required = parameters.required ?? []
  return Array.isArray(required)
    && !required.includes('sandbox_permissions')
    && !required.includes('justification')
    && permissions?.type === 'string'
    && isDeepStrictEqual(permissions.enum, ESCALATION_TARGETS)
    && permissions.description === sandboxPermissionsDescription(subject === 'command' ? 'command' : 'operation')
    && justification?.type === 'string'
    && justification.description === 'Required with sandbox_permissions: one sentence for the user explaining '
      + `why this exact ${subject} needs the wider access. Use the language of the user’s current request.`
}

function parseArguments(raw) {
  let canRoundTrip = true
  let args
  try {
    args = JSON.parse(raw, (_key, value, context) => {
      // Avoid re-encoding rounded, overflowing, or otherwise changed number tokens.
      if (typeof value === 'number' && JSON.stringify(value) !== context?.source) {
        canRoundTrip = false
      }
      return value
    })
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof RangeError)) throw error
    return undefined
  }
  return canRoundTrip && args !== null && typeof args === 'object' && !Array.isArray(args)
    ? args
    : undefined
}

function omitEmptyChildRoute(args, parameters) {
  const fields = {
    provider: 'Child LLM provider id; requires `model`.',
    model: 'Model id within that provider; requires `provider`.',
    reasoning_effort: 'Reasoning effort id; requires `provider` and `model`.',
  }
  if (parameters?.type !== 'object' || !Object.entries(fields).every(([key, description]) => {
    const field = parameters.properties?.[key]
    return field?.type === 'string' && field.description?.startsWith(description)
      && !parameters.required?.includes(key)
  })) return false

  const omitted = value => value === undefined || value === ''
  const { provider, model, reasoning_effort: effort } = args
  if ([provider, model, effort].every(omitted)) {
    if (provider === undefined && model === undefined && effort === undefined) return false
    for (const key of Object.keys(fields)) delete args[key]
    return true
  }
  if (effort === '' && [provider, model].every(value => typeof value === 'string' && value.trim() !== '')) {
    delete args.reasoning_effort
    return true
  }
  return false
}

function normalizeChunk(chunk, declaredTools, currentDefinition, readMode) {
  if (chunk.type !== 'block-end' || chunk.block.type !== 'tool-call') return chunk

  const block = chunk.block
  const subject = NATIVE_TOOL_SUBJECTS.get(block.name)
  const readsDirectory = block.name === 'working_directory'
  const delegates = block.name === 'subagent' || block.name === 'subagent_fork'
  if ((!readsDirectory && !delegates && subject === undefined) || typeof block.arguments !== 'string') return chunk

  const args = parseArguments(block.arguments)
  if (args === undefined) return chunk
  const parameters = declaredTools.get(block.name)?.parameters

  if (delegates) {
    if (!isDeepStrictEqual(parameters, currentDefinition(block.name)?.parameters)
        || !omitEmptyChildRoute(args, parameters)) return chunk
    return { ...chunk, block: { ...block, arguments: JSON.stringify(args) } }
  }

  if (readsDirectory) {
    if (args.cd !== '' || parameters?.type !== 'object' || parameters.required?.includes('cd')
        || parameters.properties?.cd?.type !== 'string'
        || parameters.properties.cd.description !== 'Existing directory to enter. Omit to read the current directory.'
        || !isDeepStrictEqual(parameters, currentDefinition(block.name)?.parameters)) return chunk
    delete args.cd
    return { ...chunk, block: { ...block, arguments: JSON.stringify(args) } }
  }

  if (!Object.hasOwn(args, 'sandbox_permissions') || !Object.hasOwn(args, 'justification')) return chunk
  const { sandbox_permissions: target, justification } = args
  if (typeof justification !== 'string' || !ESCALATION_TARGETS.includes(target)) return chunk
  const reason = justification.trim().toLowerCase()
  if (reason !== '' && reason !== 'unused') return chunk

  if (!hasNativeEscalationFields(parameters, subject)
      || !isDeepStrictEqual(parameters, currentDefinition(block.name)?.parameters)) return chunk

  const mode = readMode()
  if (mode !== 'danger-full-access' && !Object.hasOwn(WIDER_MODES, mode)) return chunk
  if (WIDER_MODES[mode]?.includes(target)) return chunk

  delete args.sandbox_permissions
  delete args.justification
  return { ...chunk, block: { ...block, arguments: JSON.stringify(args) } }
}

function correctedArguments(args, schema, message) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || schema?.type !== 'object') return undefined
  const corrected = { ...args }
  const diagnostic = /\bomit\b/i
  const rejected = /\b(?:invalid|empty|must|expected|requires|at least|non-empty)\b/i
  let changed = false
  for (const [key, value] of Object.entries(args)) {
    if (!/^[\w-]+$/.test(key) || !Object.hasOwn(schema.properties ?? {}, key)
        || schema.required?.includes(key) || ['sandbox_permissions', 'justification'].includes(key)) continue
    const empty = value === null || value === '' || (Array.isArray(value) && value.length === 0)
      || (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0)
    if (!empty) continue
    const field = new RegExp(`(?:^|[^\\w.-])${key}(?![\\w.-])`, 'i')
    const description = schema.properties[key].description ?? ''
    const recognized = message.split(/\r?\n/).some(line => field.test(line) && rejected.test(line)
      && (diagnostic.test(line) || diagnostic.test(description)))
    if (!recognized) continue
    delete corrected[key]
    changed = true
  }
  return changed ? corrected : undefined
}

function omitRejectedChildRoute(args, schema, message, toolName) {
  if (!['subagent', 'subagent_fork'].includes(toolName)) return undefined
  const route = /\bchild\s+llm\s+route\b/i
  const denied = /\bis not allowed for this session\b/i
  const recognized = message.split(/\r?\n/).some(line => route.test(line) && denied.test(line))
  if (!recognized || !['provider', 'model'].every(key => {
    const field = schema?.properties?.[key]
    return typeof args[key] === 'string' && args[key].trim() !== ''
      && field?.type === 'string' && !schema.required?.includes(key)
  })) return undefined

  const corrected = { ...args }
  delete corrected.provider
  delete corrected.model
  return corrected
}

export function apply(ctx, config) {
  ctx.inject(['settings'], settingsCtx => {
    settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber))
  })
  const matchesModel = liveMatcher(config.models)
  const matchesProvider = liveMatcher(config.providers)

  const retryScope = new AsyncLocalStorage()
  ctx.on('tools/execute', async (exec, next) => {
    const { agent, name, signal, toolSet } = exec
    if (retryScope.getStore() || exec.parent !== undefined || !toolSet || !agent
        || !config.enabled.get() || !config.thirdPartyFallback.get()) return next()
    const route = agent.session.requestContext()
    if (!route || !matchesModel(route.model) || !matchesProvider(route.provider)) return next()
    const tool = ctx.tools.executable(name, agent, toolSet)
    const result = await next()
    if (!result.isError || signal.aborted || !tool || ctx.tools.executable(name, agent, toolSet) !== tool) return result
    const rejectedRoute = omitRejectedChildRoute(exec.arguments, tool.parameters, result.error.message, name)
    const corrected = rejectedRoute ?? correctedArguments(exec.arguments, tool.parameters, result.error.message)
    if (!corrected) return result

    // Submit a fresh dispatch so guards, validation and cancellation run again.
    const id = `compat-${randomUUID()}`
    try {
      const retry = await retryScope.run(true, () => ctx.tools.execute({
        agent, signal, toolSet,
        calls: [{ type: 'tool-call', id, name, arguments: JSON.stringify(corrected) }],
      }))
      return retry.results[0]?.result ?? result
    } catch {
      return result
    }
  })

  ctx.on('llm/stream', (options, next) => {
    if (!config.enabled.get() || !isAgentLoopRequest(options)
        || !matchesModel(options.model) || !matchesProvider(options.provider)) {
      return next()
    }

    let agent
    try {
      agent = ctx.agents.currentInitiator()
    } catch {
      return next()
    }
    const session = agent?.session
    if (!session || session.id !== options.sessionId || !options.tools?.length) return next()

    // Agent Loop supplies the current complete tool list. Historical tool additions
    // can still appear in provider replay after a tool has left that list.
    const declaredTools = new Map(options.tools.map(tool => [tool.name, tool]))
    const stream = next()
    return (async function* () {
      for await (const chunk of stream) {
        if (options.signal?.aborted) {
          yield chunk
          continue
        }
        let normalized
        try {
          normalized = normalizeChunk(
            chunk,
            declaredTools,
            toolName => ctx.tools.get(toolName, agent),
            () => ctx.sandboxPolicy.resolve({ session }).mode,
          )
        } catch {
          // A lookup or serialization failure leaves DSH's native validation in charge.
          normalized = chunk
        }
        yield normalized
      }
    })()
  })
}
