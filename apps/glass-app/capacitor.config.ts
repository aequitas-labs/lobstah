import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'dev.lobstah.glass.fixture',
  appName: 'Glass Fixture',
  webDir: 'dist',
  ios: {
    contentInset: 'never',
    backgroundColor: '#0e1116',
  },
  android: {
    backgroundColor: '#0e1116',
    allowMixedContent: false,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    SystemBars: { style: 'DARK', hidden: false, insetsHandling: 'css' },
  },
};

export default config;
