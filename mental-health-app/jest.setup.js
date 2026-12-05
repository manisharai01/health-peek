/* eslint-env jest */
// Native modules that have no JavaScript implementation under Jest.

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

jest.mock('react-native-blob-util', () => {
  const fs = {
    dirs: { CacheDir: '/cache', DocumentDir: '/documents' },
    readFile: jest.fn(() => Promise.resolve('')),
    writeFile: jest.fn(() => Promise.resolve()),
    stat: jest.fn(() => Promise.resolve({ size: 0 })),
    unlink: jest.fn(() => Promise.resolve()),
  };
  const config = jest.fn(() => ({ fetch: jest.fn(() => Promise.reject(new Error('not available in tests'))) }));
  return { __esModule: true, default: { fs, config }, fs, config };
});

jest.mock('react-native-audio-recorder-player', () => {
  return jest.fn().mockImplementation(() => ({
    startRecorder: jest.fn(() => Promise.resolve('file:///cache/sound.mp4')),
    stopRecorder: jest.fn(() => Promise.resolve('file:///cache/sound.mp4')),
    addRecordBackListener: jest.fn(),
    removeRecordBackListener: jest.fn(),
  }));
});

jest.mock('@react-native-documents/picker', () => ({
  pick: jest.fn(() => Promise.reject(Object.assign(new Error('cancelled'), { code: 'OPERATION_CANCELED' }))),
  keepLocalCopy: jest.fn(() => Promise.resolve([{ status: 'success', localUri: 'file:///cache/copy.txt', sourceUri: '' }])),
  types: { allFiles: '*/*', images: 'image/*', plainText: 'text/plain', json: 'application/json' },
  errorCodes: { OPERATION_CANCELED: 'OPERATION_CANCELED' },
  isErrorWithCode: (err) => !!err && typeof err.code === 'string',
}));

jest.mock('react-native-share', () => ({ __esModule: true, default: { open: jest.fn(() => Promise.resolve()) } }));

jest.mock('react-native-linear-gradient', () => {
  const React = require('react');
  const { View } = require('react-native');
  return ({ children, ...props }) => React.createElement(View, props, children);
});

jest.mock('react-native-vector-icons/MaterialIcons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return ({ name, ...props }) => React.createElement(Text, props, name);
});
