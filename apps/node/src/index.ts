import { definePluginEntry } from 'openclaw/plugin-sdk/core';
import { cancelTool, dispatchTool, sendTool, statusTool } from './tools.js';

export default definePluginEntry({
  id: 'lobstah',
  name: 'Lobstah',
  description: 'Dispatch supervised local coding-agent work through the lobstah daemon on this host.',
  register(api) {
    api.registerTool(dispatchTool(), { optional: true });
    api.registerTool(statusTool(), { optional: true });
    api.registerTool(sendTool(), { optional: true });
    api.registerTool(cancelTool(), { optional: true });
    api.registerCommand({
      name: 'lobstah',
      description: 'Lobstah dispatch status on this host (/lobstah [id])',
      acceptsArgs: true,
      async handler(ctx) {
        const tool = statusTool();
        const arg = ctx.args?.trim();
        const result = await tool.execute('cmd', arg ? { id: arg } : {});
        return { text: result.content[0]?.text ?? 'no output' };
      },
    });
  },
});
