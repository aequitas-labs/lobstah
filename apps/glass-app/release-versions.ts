export interface AndroidRelease {
  versionCode: number;
  versionName: string;
}

export interface IosRelease {
  build: number;
  version: string;
}

export interface ReleaseVersions {
  android: AndroidRelease;
  ios: IosRelease;
}

export function androidRelease(gradle: string): AndroidRelease {
  const versionCode = /^\s*versionCode\s+(\d+)\s*$/m.exec(gradle)?.[1];
  const versionName = /^\s*versionName\s+"([^"\s]+)"\s*$/m.exec(gradle)?.[1];
  if (!versionCode || !versionName) throw new Error('android/app/build.gradle names no versionCode and versionName');
  return { versionCode: Number(versionCode), versionName };
}

export function iosRelease(project: string): IosRelease {
  const builds = new Set([...project.matchAll(/CURRENT_PROJECT_VERSION = (\d+);/g)].map((match) => Number(match[1])));
  const versions = new Set([...project.matchAll(/MARKETING_VERSION = ([0-9.]+);/g)].map((match) => match[1]!));
  if (builds.size !== 1 || versions.size !== 1) throw new Error('the Debug and Release iOS configurations must share one build number and one version');
  return { build: [...builds][0]!, version: [...versions][0]! };
}

export function uploadProblems(next: ReleaseVersions, lastUploaded: ReleaseVersions): string[] {
  const problems: string[] = [];
  if (next.android.versionCode <= lastUploaded.android.versionCode)
    problems.push(`Android versionCode ${next.android.versionCode} is not above ${lastUploaded.android.versionCode}, the last one uploaded to Play`);
  if (next.ios.build <= lastUploaded.ios.build)
    problems.push(`iOS build ${next.ios.build} is not above ${lastUploaded.ios.build}, the last one uploaded to App Store Connect`);
  if (next.android.versionName !== next.ios.version)
    problems.push(`Android versionName ${next.android.versionName} and iOS version ${next.ios.version} differ`);
  return problems;
}
