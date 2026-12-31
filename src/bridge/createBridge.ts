import fb from 'foo-webview-sdk';
import { MockBridge } from './mockBridge';
import type { PlayerBridge } from './types';
import { WebView2Bridge } from './webview2Bridge';

export function createPlayerBridge(): PlayerBridge {
  const forceMock =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('mock') === '1';

  if (!forceMock && fb.isAvailable()) {
    return new WebView2Bridge();
  }
  return new MockBridge();
}
