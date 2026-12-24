import { Logger } from '@nestjs/common';
import { asRecord, collapseWikiSources, type AgentChatInput, type AgentRagSource, type ModelUsage } from '@app/common';
import { RagPort } from '../rag/rag-port';
import { PROMPT_CODES } from '../prompts/codes';
import { PromptsService } from '../prompts/prompts.service';
import { applyRagPolicy, todoListAppendix, todoStatusFilter } from './messages';
import { buildHistoryMessages } from './history';
import { understandAttachments } from './understand';
import { LIST_TODOS, LOOKUP_MATERIAL, type ChosenTool, type ChatToolChooser } from './tool-choice';

export async function prepareTurn(
  deps: {
    logger: Logger;
    rag: RagPort;
    prompts: PromptsService;
    tools: ChatToolChooser;
  },
  input: AgentChatInput,
  rawPayload: unknown,
) {
  const attachments = input.attachments ?? [];
  const understood = await understandAttachments(attachments);
  const imageUrls = understood.visionUrls;
  let appendix = understood.appendix;
  const systemTask = input.system?.trim()
    ? Promise.resolve(input.system.trim())
    : deps.prompts.text(PROMPT_CODES.chatDefault);
  const lastUser = [...input.messages].reverse().find((item) => item.role === 'user');
  const query = lastUser?.content?.trim() ?? '';
  const [baseSystem, choice] = await Promise.all([
    systemTask,
    query ? deps.tools.choose(query) : Promise.resolve([] as ChosenTool[]),
  ]);
  const chosen = toolsOf(choice);
  const toolUsage = usageOf(choice);
  let system = baseSystem;
  let sources: AgentRagSource[] = [];
  const lookup = chosen.find((item) => item.name === LOOKUP_MATERIAL);
  const todos = chosen.find((item) => item.name === LIST_TODOS);
  const [material, todoBlock] = await Promise.all([
    lookup && input.rag === true
      ? collectMaterial(deps, rawPayload, lookup.query || query, input.ragTopK)
      : Promise.resolve(null),
    todos ? collectTodos(deps, rawPayload, query) : Promise.resolve(null),
  ]);
  if (material) {
    if (material.prompts.length) {
      system = [system, ...material.prompts].join('\n\n');
    }
    if (material.appendix) {
      appendix = [appendix, material.appendix].filter(Boolean).join('\n\n');
    }
    sources = collapseWikiSources(material.sources);
  }
  if (todoBlock) {
    system = `${system}\n\n${todoBlock.prompt}`;
    appendix = [appendix, todoBlock.appendix].filter(Boolean).join('\n\n');
  }

  return {
    imageUrls,
    sources,
    toolUsage,
    withVision: buildHistoryMessages(system, input.messages, appendix, imageUrls, true),
    textOnly: buildHistoryMessages(system, input.messages, appendix, imageUrls, false),
  };
}

async function collectMaterial(
  deps: { rag: RagPort; prompts: PromptsService },
  payload: unknown,
  query: string,
  topK?: number,
) {
  const [found, promptBodies] = await Promise.all([
    deps.rag.searchForChat({ payload: asRecord(payload), query, topK }),
    ragPromptBodies(deps.prompts),
  ]);
  const policy = applyRagPolicy(found, query);
  const prompts: string[] = [];
  const parts: string[] = [];
  if (policy.mode === 'grounded') {
    prompts.push(promptBodies[policy.promptCode]);
    if (policy.context) {
      parts.push(policy.context);
    }
  }
  return {
    prompts,
    appendix: parts.join('\n\n'),
    sources: policy.mode === 'grounded' ? policy.sources : [],
  };
}

async function collectTodos(
  deps: { rag: RagPort; prompts: PromptsService },
  payload: unknown,
  query: string,
) {
  const [todos, prompt] = await Promise.all([
    deps.rag.listTodosForChat({
      payload: asRecord(payload),
      status: todoStatusFilter(query),
    }),
    deps.prompts.text(PROMPT_CODES.chatTodo),
  ]);
  return {
    prompt,
    appendix: todoListAppendix(todos.items, todos.available),
  };
}

async function ragPromptBodies(prompts: PromptsService): Promise<Record<string, string>> {
  const codes = [PROMPT_CODES.chatRagGrounded, PROMPT_CODES.chatRagGroundedOutside];
  const bodies = await Promise.all(codes.map((code) => prompts.text(code)));
  return Object.fromEntries(codes.map((code, index) => [code, bodies[index]]));
}

function toolsOf(value: ChosenTool[] | { tools?: ChosenTool[] }): ChosenTool[] {
  return Array.isArray(value) ? value : (value.tools ?? []);
}

function usageOf(value: ChosenTool[] | { usage?: ModelUsage | null }): ModelUsage | null {
  return Array.isArray(value) ? null : (value.usage ?? null);
}
