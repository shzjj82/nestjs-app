/**
 * 探测深度问答依赖的 DeepSeek 请求形态。
 * 需要 AI_API_KEY。没有密钥时只打印将要验证的项目并退出。
 *
 *   AI_API_KEY=... npx ts-node scripts/agents/probe-agent-api.ts
 */
const key = process.env.AI_API_KEY?.trim();
const base = (process.env.AI_API_BASE ?? 'https://api.deepseek.com').replace(/\/+$/, '');
const model = process.env.AI_MODEL?.trim() || 'deepseek-flash';

const tools = [
  {
    type: 'function',
    function: {
      name: 'search_docs',
      description: '搜索资料',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
];

async function call(label: string, body: Record<string, unknown>) {
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, ...body }),
  });
  const text = await response.text();
  console.log(label, response.status, text.slice(0, 240).replace(/\s+/g, ' '));
  return { status: response.status, text };
}

async function main() {
  if (!key) {
    console.log('没有 AI_API_KEY，跳过真实请求。实现按官方文档处理：');
    console.log('- 思考模式默认开启，工具调用后必须回传 reasoning_content');
    console.log('- 自定义 function 工具不与 deepseek_web_search 混用');
    console.log('- tool_choice none 用于预算用尽后的收尾');
    console.log('- safety_check 是顶层字段，不是工具');
    return;
  }
  await call('tools+thinking+safety', {
    thinking: { type: 'enabled' },
    reasoning_effort: 'high',
    safety_check: { level: 'high' },
    tools,
    messages: [{ role: 'user', content: '发布流程是什么' }],
  });
  await call('history without reasoning', {
    thinking: { type: 'enabled' },
    tools,
    messages: [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '你好' },
      { role: 'user', content: '继续' },
    ],
  });
  await call('tool_choice none', {
    thinking: { type: 'enabled' },
    tools,
    tool_choice: 'none',
    messages: [{ role: 'user', content: '直接回答：1+1' }],
  });
}

void main();
