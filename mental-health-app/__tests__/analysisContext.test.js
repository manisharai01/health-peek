import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AnalysisProvider, useAnalysis } from '../src/context/AnalysisContext';
import { CONFIG } from '../src/config';

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => 'application/json' },
  json: () => Promise.resolve(body),
  text: () => Promise.resolve(JSON.stringify(body)),
});

describe('AnalysisContext.loadAnalysisHistory', () => {
  let ctx;
  const Capture = () => {
    ctx = useAnalysis();
    return null;
  };

  beforeEach(async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(200, { analyses: [{ id: 'a1' }], total: 1 }));
    await AsyncStorage.setItem(CONFIG.TOKEN_KEY, 'token-123');
    await ReactTestRenderer.act(async () => {
      ReactTestRenderer.create(<AnalysisProvider><Capture /></AnalysisProvider>);
    });
  });

  const requestedLimit = () => new URL(global.fetch.mock.calls[0][0]).searchParams.get('limit');

  it('uses the default page size when a button passes its press event ("Try again")', async () => {
    await ReactTestRenderer.act(async () => {
      await ctx.loadAnalysisHistory({ nativeEvent: {}, type: 'press' });
    });
    expect(requestedLimit()).toBe('50');
    expect(ctx.error).toBeNull();
    expect(ctx.analysisHistory).toEqual([{ id: 'a1' }]);
  });

  it('still honours an explicit limit', async () => {
    await ReactTestRenderer.act(async () => {
      await ctx.loadAnalysisHistory(10);
    });
    expect(requestedLimit()).toBe('10');
  });
});
