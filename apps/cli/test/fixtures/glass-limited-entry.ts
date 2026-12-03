import { localBackend } from '../../../../packages/glass-ui/ui/backends/local.js';
import { startGlassPage } from '../../../../packages/glass-ui/ui/start.js';

startGlassPage({
  ...localBackend,
  capabilities: { tabs: ['deck', 'dispatches', 'traps', 'reports', 'reviews'], actions: new Set() },
});
