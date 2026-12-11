import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { androidRelease, iosRelease, uploadProblems } from '../release-versions.js';
import type { ReleaseVersions } from '../release-versions.js';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string) => fs.readFileSync(path.join(app, file), 'utf8');
const versions = (versionCode: number, build: number, android = '0.2.0', ios = android): ReleaseVersions => ({
  android: { versionCode, versionName: android },
  ios: { build, version: ios },
});

describe('the release version check', () => {
  it('reads the versions the native projects will build', () => {
    expect(androidRelease(read('android/app/build.gradle'))).toEqual({ versionCode: 1, versionName: '0.1.0' });
    expect(iosRelease(read('ios/App/App.xcodeproj/project.pbxproj'))).toEqual({ build: 1, version: '0.1.0' });
  });

  it('passes the current versions against the recorded uploads', () => {
    const recorded = JSON.parse(read('release-uploads.json')) as ReleaseVersions;
    const current = { android: androidRelease(read('android/app/build.gradle')), ios: iosRelease(read('ios/App/App.xcodeproj/project.pbxproj')) };
    expect(uploadProblems(current, recorded)).toEqual([]);
  });

  it('rejects a reused or lower versionCode or build number', () => {
    const uploaded = versions(4, 4);
    expect(uploadProblems(versions(5, 5), uploaded)).toEqual([]);
    expect(uploadProblems(versions(4, 5), uploaded)).toEqual(['Android versionCode 4 is not above 4, the last one uploaded to Play']);
    expect(uploadProblems(versions(5, 3), uploaded)).toEqual(['iOS build 3 is not above 4, the last one uploaded to App Store Connect']);
  });

  it('rejects platforms that disagree on the version, and iOS configurations that disagree with each other', () => {
    expect(uploadProblems(versions(5, 5, '0.2.0', '0.3.0'), versions(4, 4))).toEqual(['Android versionName 0.2.0 and iOS version 0.3.0 differ']);
    expect(() => iosRelease('CURRENT_PROJECT_VERSION = 2;\nMARKETING_VERSION = 0.1.0;\nCURRENT_PROJECT_VERSION = 3;\nMARKETING_VERSION = 0.1.0;')).toThrow();
    expect(() => androidRelease('versionCode 2')).toThrow();
  });
});
