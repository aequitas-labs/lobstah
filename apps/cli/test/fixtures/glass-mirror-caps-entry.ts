import { localBackend } from '../../../../packages/glass-ui/ui/backends/local.js';
import { MIRROR_CAPABILITIES } from '../../../../packages/glass-ui/ui/backends/mirror.js';
import { startGlassPage } from '../../../../packages/glass-ui/ui/start.js';

startGlassPage({ ...localBackend, capabilities: MIRROR_CAPABILITIES });
