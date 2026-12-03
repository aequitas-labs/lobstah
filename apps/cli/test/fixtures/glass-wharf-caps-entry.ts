import { localBackend } from '../../../../packages/glass-ui/ui/backends/local.js';
import { WHARF_CAPABILITIES } from '../../../../packages/glass-ui/ui/backends/wharf.js';
import { startGlassPage } from '../../../../packages/glass-ui/ui/start.js';

startGlassPage({ ...localBackend, capabilities: WHARF_CAPABILITIES });
