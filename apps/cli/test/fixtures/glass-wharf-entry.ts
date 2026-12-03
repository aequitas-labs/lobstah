import { createWharfBackend } from '../../../../packages/glass-ui/ui/backends/wharf.js';
import { startGlassPage } from '../../../../packages/glass-ui/ui/start.js';

startGlassPage(createWharfBackend());
