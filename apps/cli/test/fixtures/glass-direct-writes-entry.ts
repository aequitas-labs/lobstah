import { localBackend } from '../../../../packages/glass-ui/ui/backends/local.js';
import { startGlassPage } from '../../../../packages/glass-ui/ui/start.js';

const { submission: _submission, ...directWrites } = localBackend;
startGlassPage(directWrites);
