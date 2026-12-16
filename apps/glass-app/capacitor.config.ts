import type { CapacitorConfig } from '@capacitor/cli';
import { glassAppConfig } from './glass-app-config';

const config: CapacitorConfig = glassAppConfig(process.env);

export default config;
