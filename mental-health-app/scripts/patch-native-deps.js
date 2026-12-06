/**
 * Small source fixes for native dependencies that no longer compile against the
 * React Native version this app uses. Runs automatically after `npm install`
 * (see "postinstall" in package.json) and is safe to run more than once.
 *
 * react-native-audio-recorder-player 3.6.x: React Native 0.80+ removed the
 * `currentActivity` property from ReactContextBaseJavaModule, so the module's
 * Kotlin code fails with "Unresolved reference 'currentActivity'". The activity
 * is still available from the module's ReactApplicationContext.
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

const fixes = [
  {
    file: 'node_modules/react-native-audio-recorder-player/android/src/main/java/com/dooboolab.audiorecorderplayer/RNAudioRecorderPlayerModule.kt',
    replacements: [
      ['ActivityCompat.requestPermissions((currentActivity)!!', 'ActivityCompat.requestPermissions((reactContext.currentActivity)!!'],
      ['mediaPlayer!!.setDataSource(currentActivity!!.applicationContext,', 'mediaPlayer!!.setDataSource(reactContext.applicationContext,'],
    ],
  },
];

let failed = false;
for (const { file, replacements } of fixes) {
  const fullPath = path.join(root, file);
  if (!fs.existsSync(fullPath)) {
    console.log(`[patch-native-deps] skipped (not installed): ${file}`);
    continue;
  }
  const original = fs.readFileSync(fullPath, 'utf8');
  let source = original;
  for (const [from, to] of replacements) {
    if (source.includes(from)) {
      source = source.split(from).join(to);
    } else if (!source.includes(to)) {
      console.warn(`[patch-native-deps] could not find the code to fix in ${file}: ${from}`);
      failed = true;
    }
  }
  if (source !== original) {
    fs.writeFileSync(fullPath, source);
    console.log(`[patch-native-deps] patched ${file}`);
  } else {
    console.log(`[patch-native-deps] already up to date: ${file}`);
  }
}

// A changed dependency version should be looked at, but must not break `npm install`.
if (failed) {
  console.warn('[patch-native-deps] some fixes were not applied; the Android build may fail.');
}
