export interface SystemToolPaths {
  sysctl: string;
  lsof: string;
}

export function systemToolPaths(platform: NodeJS.Platform): SystemToolPaths {
  return platform === 'darwin'
    ? { sysctl: '/usr/sbin/sysctl', lsof: '/usr/sbin/lsof' }
    : { sysctl: 'sysctl', lsof: 'lsof' };
}

export const SYSTEM_TOOL_PATHS: SystemToolPaths = systemToolPaths(process.platform);
