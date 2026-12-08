import { inputExchange } from './input-envelope.js';
import { DEFAULT_CONTINUATION } from './tool-config.js';
const TEXT_TOOL = /<<<\s*\[\s*TOOL_(?:REQUEST|RESULT)\s*\]/i;

export function recoveryAllowed(body) {
  return Array.isArray(body.messages) && (body.n == null || body.n === 1)
    && !(body.tools?.length || body.functions?.length || body.function_call || body.logprobs)
    && (body.tool_choice == null || body.tool_choice === 'auto' || body.tool_choice === 'none')
    && (!body.response_format || body.response_format.type === 'text')
    && !(body.modalities || []).some(value => value !== 'text')
    && !(typeof body.stop === 'string' || body.stop?.length)
    && !body.messages.some(m => ['tool', 'function'].includes(m.role) || m.tool_calls?.length || m.function_call);
}

export function continuationReason(body, config) {
  if (body.choices?.length !== 1) return null;
  const choice = body.choices[0], message = choice.message;
  if (!message || message.refusal || message.tool_calls?.length || message.function_call
    || message.audio || message.annotations?.length || TEXT_TOOL.test(message.content || '')) return null;
  if (!['stop', 'length'].includes(choice.finish_reason)) return null;
  if (message.content != null && typeof message.content !== 'string') return null;
  const text = message.content || '';
  if (!text.trim()) return config.retry_empty ? 'empty' : null;
  if (config.continuation === 'off') return null;
  if (choice.finish_reason === 'length') return 'length';
  if (config.continuation !== 'short' || Array.from(text).length > config.short_response_chars) return null;
  const tail = text.trimEnd();
  return /[.!?。！？；;…:"'”’》」』】）)\]}>`|]$/u.test(tail) ? null : 'short_stop';
}

export function joinText(previous, next, window) {
  if (!window || !previous || !next) return previous + next;
  const left = Array.from(previous).slice(-window), right = Array.from(next);
  for (let size = Math.min(left.length, right.length, window); size > 0; size--) {
    if (left.slice(-size).join('') === right.slice(0, size).join('')) return previous + right.slice(size).join('');
  }
  return previous + next;
}

function addUsage(left, right) {
  const result = { ...left };
  for (const [key, value] of Object.entries(right || {})) {
    if (typeof value === 'number' && Number.isFinite(value)) result[key] = (typeof result[key] === 'number' ? result[key] : 0) + value;
    else if (value && typeof value === 'object' && !Array.isArray(value)) result[key] = addUsage(result[key], value);
  }
  return result;
}

export function createRecovery(request, input = null) {
  return { request, ...(input ? { input } : {}), attempts: 0, result: null, usage: null, usageComplete: true };
}

// Mutates only the caller-owned JSON copy of request state, never a hook input.
export function recoverCompletion(body, recovery, config) {
  const previous = recovery.result;
  const oldText = previous?.choices?.[0]?.message?.content || '';
  if (previous && body.choices?.length !== 1) throw new Error('Continuation returned multiple or missing choices.');
  if (previous && (body.choices[0].message?.tool_calls?.length || body.choices[0].message?.function_call)) {
    throw new Error('Continuation unexpectedly returned a business tool.');
  }
  const message = body.choices?.[0]?.message;
  if (previous && ((message?.content != null && typeof message.content !== 'string')
    || message?.audio || message?.annotations?.length)) throw new Error('Continuation returned non-text output.');
  const nextText = typeof message?.content === 'string' ? message.content : '';
  const combined = previous ? joinText(oldText, nextText, config.overlap_chars) : nextText;
  const stalled = !!previous && combined === oldText;
  recovery.usageComplete &&= Number.isFinite(body.usage?.prompt_tokens) && Number.isFinite(body.usage?.completion_tokens);
  if (body.usage != null) recovery.usage = addUsage(recovery.usage, body.usage);
  let result = body;
  if (previous) {
    const choice = body.choices[0];
    result = { ...body, id: previous.id ?? body.id, created: previous.created ?? body.created,
      choices: [{ ...choice, message: { ...message, content: combined } }] };
    if (stalled && choice.finish_reason === 'stop' && !message.refusal) {
      result.choices[0].finish_reason = previous.choices[0].finish_reason;
    }
    for (const key of ['reasoning_content', 'reasoning']) {
      const earlier = previous.choices[0].message[key], later = message[key];
      if (typeof earlier === 'string' && (later == null || typeof later === 'string')) {
        result.choices[0].message[key] = earlier + (later ? '\n\n' + later : '');
      }
    }
    // Token log probabilities from one attempt do not describe the concatenated answer.
    delete result.choices[0].logprobs;
    if (recovery.usage != null) result.usage = recovery.usage;
    else delete result.usage;
  }
  recovery.result = result;
  const reason = stalled ? null : continuationReason(result, config);
  if (reason && recovery.attempts < config.max_continuations) {
    recovery.attempts++;
    recovery.lastReason = reason;
    const request = recovery.request;
    const user = { role: 'user', content: config.continuation_prompt ?? DEFAULT_CONTINUATION };
    const continuation = recovery.input ? inputExchange(user, recovery.input.nextIndex, recovery.input) : [user];
    const next = reason === 'empty' ? request : { ...request, messages: [...request.messages,
      { role: 'assistant', content: combined }, ...continuation] };
    return { next, reason };
  }
  return { body: result, reason: stalled ? 'no_progress' : (reason ? 'limit' : 'terminal') };
}

export function stateFits(state) {
  // API v1 state is limited to 1 MiB. Leave room for adapter bookkeeping.
  let bytes = 0;
  for (const point of JSON.stringify(state)) {
    const code = point.codePointAt(0);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > 1000000) return false;
  }
  return true;
}
