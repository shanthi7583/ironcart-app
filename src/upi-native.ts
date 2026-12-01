import { registerPlugin, Capacitor } from '@capacitor/core';

/**
 * The Android-only native UPI route. See android/.../UpiPlugin.java for what the
 * statuses mean and, more importantly, what they are worth.
 *
 * Short version: SUCCESS is the payment app's word, unsigned and uncheckable, because
 * the money goes straight to the shop's own VPA and there is no API to ask. The shop has
 * accepted that and marks such orders paid; the server owns that decision, not this file.
 */
export interface UpiResult {
  /** SUCCESS only when unambiguous. Anything unclear is PENDING, never FAILED. */
  status: 'SUCCESS' | 'FAILED' | 'PENDING';
  /** The bank's reference number, when the app returned one. BHIM notably does not. */
  reference: string;
  /** The untouched response, for a human reading a support complaint later. */
  raw: string;
}

export interface UpiPlugin {
  isAvailable(): Promise<{ available: boolean; count: number }>;
  pay(options: { uri: string }): Promise<UpiResult>;
}

export const Upi = registerPlugin<UpiPlugin>('Upi');

/**
 * iOS has no equivalent: a upi:// link there hands control away and nothing comes back,
 * which is the whole reason this exists. The web build has no equivalent either, so the
 * browser keeps the copy-first screen.
 */
export const nativeUpiSupported = () =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

/**
 * Whether to actually offer it: supported platform AND a UPI app installed. Asking the
 * phone rather than assuming, so this never shows a button that cannot do anything —
 * which is precisely how the browser version earned its reputation.
 */
export const nativeUpiReady = async (): Promise<boolean> => {
  if (!nativeUpiSupported()) return false;
  try {
    const { available } = await Upi.isAvailable();
    return available;
  } catch {
    // An older build of the app that predates the plugin. Fall back quietly.
    return false;
  }
};
