import { useCallback, useEffect } from 'react';
import { AppState, NativeModules } from 'react-native';
import { navigationRef } from '../navigation/navigationRef';

/**
 * Returns a file/text shared to the app (WhatsApp "Export chat" → Health Peek, or opening a .txt
 * with the app) exactly once, or null. Backed by ShareIntentModule.getSharedFile (Android).
 */
export async function consumeSharedChat() {
  const mod = NativeModules.ShareIntentModule;
  if (!mod || typeof mod.getSharedFile !== 'function') return null;
  try {
    const shared = await mod.getSharedFile();
    if (!shared || (!shared.uri && !shared.text)) return null;
    return { uri: shared.uri || null, text: shared.text || null };
  } catch {
    return null;
  }
}

/**
 * While signed in, opens the Import Chat screen whenever a chat is shared to the app — on cold
 * start (call the returned function from NavigationContainer.onReady) and whenever the app returns
 * to the foreground (onNewIntent stores the share, AppState 'active' picks it up).
 */
export function useShareIntentNavigation(enabled) {
  const checkForSharedChat = useCallback(async () => {
    if (!enabled || !navigationRef.isReady()) return;
    const shared = await consumeSharedChat();
    if (!shared) return;
    // initial: false keeps the Analyze home screen underneath, so "back" works.
    navigationRef.navigate('Analyze', {
      screen: 'ChatImport',
      initial: false,
      params: { shared, sharedAt: Date.now() },
    });
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') checkForSharedChat();
    });
    return () => subscription.remove();
  }, [enabled, checkForSharedChat]);

  return checkForSharedChat;
}
