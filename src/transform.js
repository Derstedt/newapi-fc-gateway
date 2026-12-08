import { createContentParser, readContent, finishContent } from './content-json.js';
import { compileTool, DEFAULT_OUTPUT } from './tool-config.js';
import { prepareInput } from './input-envelope.js';

export function prepareBody(body, config = {}) {
  const tools = body.tools || [];
  const bypass = body.tool_choice === 'none' || typeof body.tool_choice === 'object'
    || body.functions !== undefined || body.function_call !== undefined
    || (body.response_format && body.response_format.type !== 'text')
    || (body.modalities || []).some(value => value !== 'text');
  if (bypass) return { body, active: false };
  const compiled = compileTool(config);
  if (tools.some(tool => tool.function?.name === compiled.output.name)) return { body, active: false };
  const messages = compiled.instruction
    ? (compiled.position === 'append' ? [...body.messages, compiled.instruction] : [compiled.instruction, ...body.messages])
    : body.messages;
  const input = prepareInput({ ...body, messages }, config, compiled.output.name, compiled.instruction);
  const cacheLayout = config.enabled === false ? 'inherit' : (config.cache_layout ?? 'inherit');
  if (!['inherit', 'stable'].includes(cacheLayout)) throw new Error('Invalid cache_layout.');
  // Include the final tool in existing cached prefixes without moving or adding breakpoints.
  const cacheIndex = tools.findIndex(tool => tool.cache_control?.type === 'ephemeral');
  const injectedTools = [...tools];
  const insertAt = cacheLayout === 'stable' ? 0 : (cacheIndex < 0 ? tools.length : cacheIndex);
  injectedTools.splice(insertAt, 0, compiled.tool, ...(input.tool ? [input.tool] : []));
  return {
    active: true, output: input.tool ? { ...compiled.output, inputName: input.tool.function.name } : compiled.output,
    instruction: compiled.instruction,
    ...(input.input ? { input: input.input, inputContract: input.inputContract } : {}),
    body: {
      ...body,
      messages: input.messages,
      tools: injectedTools,
      tool_choice: tools.length ? (body.tool_choice === 'required' ? 'required' : config.with_tools || 'required')
        : { type: 'function', function: { name: compiled.output.name } },
    },
  };
}

function isTruncated(reason) {
  return reason === 'length' || reason === 'content_filter';
}

function finalReason(reason, hasFinal, realCount) {
  return reason === 'tool_calls' && hasFinal && realCount === 0 ? 'stop' : reason;
}

export function restoreResponse(body, output = DEFAULT_OUTPUT) {
  for (const choice of body.choices || []) {
    const message = choice.message;
    if (!message?.tool_calls) continue;
    const realCalls = [];
    let content = '', hasFinal = false;
    for (const call of message.tool_calls) {
      if (output.inputName && call.function?.name === output.inputName) throw new Error('Upstream called the pre-delivered input adapter instead of the answer tool.');
      if (call.function?.name !== output.name) {
        realCalls.push(call);
        continue;
      }
      hasFinal = true;
      const parser = createContentParser(output.contentKey, output.allowExtra);
      content += readContent(parser, call.function.arguments);
      if (!isTruncated(choice.finish_reason)) finishContent(parser);
    }
    if (!hasFinal) continue;
    message.content = (message.content || '') + content;
    if (realCalls.length) message.tool_calls = realCalls;
    else delete message.tool_calls;
    choice.finish_reason = finalReason(choice.finish_reason, hasFinal, realCalls.length);
  }
  return body;
}

export function createStreamState(output = DEFAULT_OUTPUT) {
  return { choices: {}, output };
}

function createChoice() {
  return { tools: {}, order: [], realCount: 0, hasFinal: false, nextText: 0, finished: false };
}

function classifyTool(choice, tool, isFinal, output) {
  if (output.inputName && tool.name === output.inputName) throw new Error('Upstream called the pre-delivered input adapter instead of the answer tool.');
  tool.kind = isFinal ? 'final' : 'real';
  if (isFinal) {
    tool.parser = createContentParser(output.contentKey, output.allowExtra);
    tool.buffer = '';
    choice.hasFinal = true;
  } else tool.outputIndex = choice.realCount++;
}

function consumePart(tool, part, outgoing) {
  if (tool.kind === 'real') outgoing.push({ ...part, index: tool.outputIndex });
  else tool.buffer += readContent(tool.parser, part.function?.arguments || '');
}

function flushPending(tool, outgoing) {
  for (const part of tool.pending) consumePart(tool, part, outgoing);
  delete tool.pending;
  delete tool.name;
}

function acceptPart(choice, part, outgoing, output) {
  let tool = choice.tools[part.index];
  if (!tool) {
    tool = choice.tools[part.index] = { name: '', pending: [], kind: null };
    choice.order.push(part.index);
  }
  if (tool.kind) {
    consumePart(tool, part, outgoing);
    return;
  }
  tool.name += part.function?.name || '';
  tool.pending.push(part);
  // Arguments establish the name boundary; an exact prefix may still grow.
  if (part.function?.arguments) classifyTool(choice, tool, tool.name === output.name, output);
  else if ((tool.name && !output.name.startsWith(tool.name) && !output.inputName?.startsWith(tool.name))
    || (part.type && part.type !== 'function')) {
    classifyTool(choice, tool, false, output);
  }
  if (tool.kind) flushPending(tool, outgoing);
}

function drainFinals(choice, finishing = false) {
  let text = '';
  while (choice.nextText < choice.order.length) {
    const tool = choice.tools[choice.order[choice.nextText]];
    if (!tool.kind) break;
    if (tool.kind === 'real') {
      choice.nextText++;
      continue;
    }
    text += tool.buffer;
    tool.buffer = '';
    // Only later parallel final calls are buffered; the first streams immediately.
    if (!finishing && tool.parser.phase !== 'done') break;
    choice.nextText++;
  }
  return text;
}

export function restoreChunk(chunk, state) {
  const output = state.output || DEFAULT_OUTPUT;
  for (const choice of chunk.choices || []) {
    const current = state.choices[choice.index] ||= createChoice();
    const delta = choice.delta || {};
    const outgoing = [];
    for (const part of delta.tool_calls || []) acceptPart(current, part, outgoing, output);
    const finishing = choice.finish_reason != null;
    if (finishing) {
      for (const tool of Object.values(current.tools)) {
        if (!tool.kind) {
          classifyTool(current, tool, tool.name === output.name, output);
          flushPending(tool, outgoing);
        }
        if (tool.kind === 'final' && !isTruncated(choice.finish_reason)) finishContent(tool.parser);
      }
      choice.finish_reason = finalReason(choice.finish_reason, current.hasFinal, current.realCount);
      current.finished = true;
    }
    delete delta.tool_calls;
    if (outgoing.length) delta.tool_calls = outgoing;
    const content = drainFinals(current, finishing);
    if (content) delta.content = (delta.content || '') + content;
    choice.delta = delta;
  }
  return chunk;
}

export function finishStream(state) {
  const choices = Object.values(state.choices);
  if (!choices.length || choices.some(choice => !choice.finished)) {
    throw new Error('Upstream ended without finish_reason.');
  }
}
