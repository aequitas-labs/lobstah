import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiled = await build({
  entryPoints: [path.join(app, 'release-versions.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
});
const { androidRelease, iosRelease, uploadProblems } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const [gradle, project, uploads] = await Promise.all([
  fs.readFile(path.join(app, 'android/app/build.gradle'), 'utf8'),
  fs.readFile(path.join(app, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8'),
  fs.readFile(path.join(app, 'release-uploads.json'), 'utf8'),
]);
const next = { android: androidRelease(gradle), ios: iosRelease(project) };
const problems = uploadProblems(next, JSON.parse(uploads));
if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(`Ready to upload: Android ${next.android.versionName} (${next.android.versionCode}), iOS ${next.ios.version} (${next.ios.build})`);
