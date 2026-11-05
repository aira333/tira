// src/tira/useKeyboardOverlap.js
// How many pixels of a view the on-screen keyboard covers.
//
// Expo SDK 57 apps draw edge-to-edge on Android, so the window no longer
// shrinks when the keyboard opens and KeyboardAvoidingView often does nothing.
// Measuring the view against the keyboard's top edge works on both platforms.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

export function useKeyboardOverlap() {
  const viewRef = useRef(null);
  const [overlap, setOverlap] = useState(0);
  const [visible, setVisible] = useState(false);
  const keyboardTopRef = useRef(null);

  const measure = useCallback((keyboardTop) => {
    keyboardTopRef.current = keyboardTop;
    const node = viewRef.current;
    if (!node?.measureInWindow) return;
    node.measureInWindow((_x, y, _w, h) => {
      setOverlap(Math.max(0, Math.round(y + h - keyboardTop)));
    });
  }, []);

  useEffect(() => {
    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvt, (e) => {
      setVisible(true);
      measure(e.endCoordinates.screenY);
    });
    const change = Keyboard.addListener('keyboardDidChangeFrame', (e) => {
      if (Keyboard.isVisible?.()) measure(e.endCoordinates.screenY);
    });
    const hide = Keyboard.addListener(hideEvt, () => {
      keyboardTopRef.current = null;
      setVisible(false);
      setOverlap(0);
    });
    return () => {
      show.remove();
      change.remove();
      hide.remove();
    };
  }, [measure]);

  /** Re-measure when the view resizes (e.g. the tab bar hides for the keyboard). */
  const onLayout = useCallback(() => {
    if (keyboardTopRef.current != null) measure(keyboardTopRef.current);
  }, [measure]);

  return { viewRef, onLayout, overlap, keyboardVisible: visible };
}
