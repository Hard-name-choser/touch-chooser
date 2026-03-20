import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';

type TouchId = number;

type ActiveTouch = {
  id: TouchId;
  x: number;
  y: number;
};

export default function HomeScreen() {
  const [activeTouches, setActiveTouches] = useState<Record<string, ActiveTouch>>({});
  const [selectedId, setSelectedId] = useState<TouchId | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const activeTouchesRef = useRef<Record<string, ActiveTouch>>({});
  const isLockedRef = useRef(false);
  const pointsRef = useRef<Record<string, { x: number; y: number }>>({});
  const touchCountRef = useRef(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const countdownIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedScale = useRef(new Animated.Value(1)).current;
  const selectedProgress = useRef(new Animated.Value(0)).current;

  const circleSize = 80;
  const circleRadius = useMemo(() => circleSize / 2, [circleSize]);

  useEffect(() => {
    // Keep ref in sync so event handlers can rely on latest state.
    activeTouchesRef.current = activeTouches;
    // If the selected finger lifted (or was removed), clear selection + animation.
    if (selectedId !== null && !activeTouches[String(selectedId)]) setSelectedId(null);
  }, [activeTouches, selectedId]);

  useEffect(() => {
    isLockedRef.current = isLocked;
  }, [isLocked]);

  const clearCountdown = () => {
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    setCountdown(null);
  };

  const clearStabilityTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const animateSelection = () => {
    // Stop any previous animations (important across rapid re-triggers / fast refresh).
    selectedScale.stopAnimation();
    selectedProgress.stopAnimation();
    selectedScale.setValue(1);
    selectedProgress.setValue(0);
    Animated.parallel([
      Animated.spring(selectedScale, {
        toValue: 1.45,
        // Keep this JS-driven because we also animate colors on the same view.
        // Mixing native-driver and JS-driver animations on the same target can throw.
        useNativeDriver: false,
        damping: 12,
        stiffness: 180,
        mass: 0.8,
      }),
      Animated.timing(selectedProgress, {
        toValue: 1,
        duration: 220,
        useNativeDriver: false, // colors can't use native driver
      }),
    ]).start();
  };

  const chooseRandomActive = () => {
    const keys = Object.keys(activeTouchesRef.current);
    if (keys.length < 2) return;
    const pickedKey = keys[Math.floor(Math.random() * keys.length)];
    const picked = activeTouchesRef.current[pickedKey];
    if (!picked) return;

    // Lock immediately via ref so onTouchMove/onTouchStart can't repopulate circles
    // before React state updates propagate.
    isLockedRef.current = true;
    setIsLocked(true);
    clearCountdown();
    clearStabilityTimer();
    setSelectedId(picked.id);
    setActiveTouches({ [pickedKey]: picked });
    activeTouchesRef.current = { [pickedKey]: picked };
    // Reset stability comparison refs to only the selected touch.
    pointsRef.current = { [pickedKey]: { x: picked.x, y: picked.y } };
    touchCountRef.current = 1;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    animateSelection();
  };

  const restartStabilityCountdown = (touchCount: number) => {
    clearStabilityTimer();
    clearCountdown();

    if (isLockedRef.current) return;
    if (touchCount < 2) return;

    // 1-second stability countdown (restarted on ANY touch change)
    setCountdown(1);
    timerRef.current = setTimeout(() => {
      clearCountdown();
      chooseRandomActive();
    }, 1000);
  };

  useEffect(() => {
    return () => {
      clearCountdown();
      clearStabilityTimer();
    };
  }, []);

  useEffect(() => {
    return () => {
      selectedScale.stopAnimation();
      selectedProgress.stopAnimation();
    };
  }, [selectedScale, selectedProgress]);

  const resetApp = () => {
    clearCountdown();
    clearStabilityTimer();
    isLockedRef.current = false;
    setIsLocked(false);
    setSelectedId(null);
    setActiveTouches({});
    activeTouchesRef.current = {};
    pointsRef.current = {};
    touchCountRef.current = 0;
    selectedScale.setValue(1);
    selectedProgress.setValue(0);
  };

  /** Merge new/changed touches only (onTouchStart). Keeps other fingers. */
  const applyTouchUpdateChanged = (touches: readonly any[]) => {
    const movementThresholdPx = 200;
    const movementThresholdSq = movementThresholdPx * movementThresholdPx;

    const prevCount = touchCountRef.current;
    const prevPoints = pointsRef.current;
    const next = { ...activeTouchesRef.current };
    const nextPoints: Record<string, { x: number; y: number }> = { ...prevPoints };
    let shouldRestart = false;

    if (!touches?.length) return;

    for (const t of touches) {
      const id: TouchId | undefined = t.identifier;
      if (typeof id !== 'number') continue;
      const key = String(id);
      const nx = t.locationX;
      const ny = t.locationY;

      const prevPos = prevPoints[key];
      const wasActive = Boolean(next[key]);

      if (!wasActive) {
        shouldRestart = true;
      } else if (prevPos) {
        const dx = nx - prevPos.x;
        const dy = ny - prevPos.y;
        if (dx * dx + dy * dy >= movementThresholdSq) shouldRestart = true;
      } else {
        const ox = next[key]!.x;
        const oy = next[key]!.y;
        const dx = nx - ox;
        const dy = ny - oy;
        if (dx * dx + dy * dy >= movementThresholdSq) shouldRestart = true;
      }

      nextPoints[key] = { x: nx, y: ny };
      next[key] = { id, x: nx, y: ny };
    }

    const nextCount = Object.keys(next).length;
    if (nextCount !== prevCount) shouldRestart = true;

    activeTouchesRef.current = next;
    setActiveTouches(next);
    pointsRef.current = nextPoints;
    touchCountRef.current = nextCount;

    if (shouldRestart) restartStabilityCountdown(nextCount);
  };

  /**
   * Full snapshot of all touches (onTouchMove). Circles follow every finger every frame.
   * "Stable" = no finger moved more than 200px vs previous frame (pointsRef).
   */
  const applyTouchUpdateAll = (touches: readonly any[]) => {
    const movementThresholdPx = 200;
    const movementThresholdSq = movementThresholdPx * movementThresholdPx;

    const prevCount = touchCountRef.current;
    const prevPoints = pointsRef.current;
    let shouldRestart = false;

    if (!touches?.length) return;

    const next: Record<string, ActiveTouch> = {};
    const nextPoints: Record<string, { x: number; y: number }> = {};

    for (const t of touches) {
      const id: TouchId | undefined = t.identifier;
      if (typeof id !== 'number') continue;
      const key = String(id);
      const nx = t.locationX;
      const ny = t.locationY;

      const prevPos = prevPoints[key];
      if (!prevPos) {
        shouldRestart = true;
      } else {
        const dx = nx - prevPos.x;
        const dy = ny - prevPos.y;
        if (dx * dx + dy * dy >= movementThresholdSq) shouldRestart = true;
      }

      next[key] = { id, x: nx, y: ny };
      nextPoints[key] = { x: nx, y: ny };
    }

    const nextCount = Object.keys(next).length;
    if (nextCount !== prevCount) shouldRestart = true;

    activeTouchesRef.current = next;
    setActiveTouches(next);
    pointsRef.current = nextPoints;
    touchCountRef.current = nextCount;

    if (shouldRestart) restartStabilityCountdown(nextCount);
  };

  const applyTouchRemoval = (touches: readonly any[]) => {
    const prevCount = touchCountRef.current;
    const next = { ...activeTouchesRef.current };
    const prevPoints = pointsRef.current;
    const nextPoints: Record<string, { x: number; y: number }> = { ...prevPoints };
    let didRemove = false;

    if (touches?.length) {
      for (const t of touches) {
        const id: TouchId | undefined = t.identifier;
        if (typeof id !== 'number') continue;
        if (isLockedRef.current && selectedId !== null && id !== selectedId) continue;
        const key = String(id);
        if (next[key]) {
          delete next[key];
          didRemove = true;
        }
        if (nextPoints[key]) delete nextPoints[key];
      }
      activeTouchesRef.current = next;
      setActiveTouches(next);
    }

    const count = Object.keys(next).length;
    if (count === 0) {
      resetApp();
      return;
    } else {
      // Touch count changed -> restart. (If event was weird/no-op, don't churn.)
      if (didRemove || count !== prevCount) restartStabilityCountdown(count);
    }

    pointsRef.current = nextPoints;
    touchCountRef.current = count;
  };

  return (
    <ThemedView
      style={styles.container}
      onTouchStart={(e) => {
        if (isLockedRef.current) return;
        applyTouchUpdateChanged(e.nativeEvent.changedTouches ?? e.nativeEvent.touches);
      }}
      onTouchMove={(e) => {
        if (isLockedRef.current) return;
        // Use full `touches` so every finger’s position updates every frame (changedTouches can miss pointers).
        const all = e.nativeEvent.touches;
        applyTouchUpdateAll(all?.length ? all : (e.nativeEvent.changedTouches ?? []));
      }}
      onTouchEnd={(e) => {
        const ended = e.nativeEvent.changedTouches ?? e.nativeEvent.touches;
        applyTouchRemoval(ended);
      }}
      onTouchCancel={(e) => {
        const ended = e.nativeEvent.changedTouches ?? e.nativeEvent.touches;
        applyTouchRemoval(ended);
      }}>
      <ThemedView style={styles.hud} pointerEvents="box-none">
        <ThemedText type="title">Touch Chooser</ThemedText>
        <ThemedText>Supports 2-5 players</ThemedText>
      </ThemedView>

      {countdown !== null && (
        <ThemedView pointerEvents="none" style={styles.countdownWrap}>
          <ThemedText type="title" style={styles.countdownText}>
            {countdown}
          </ThemedText>
        </ThemedView>
      )}

      {Object.values(activeTouches).map((t) => (
        <Animated.View
          key={String(t.id)}
          style={[
            styles.circle,
            selectedId === t.id && styles.selectedCircle,
            {
              width: circleSize,
              height: circleSize,
              borderRadius: circleRadius,
              left: t.x - circleRadius,
              top: t.y - circleRadius,
              transform: [{ scale: selectedId === t.id ? selectedScale : 1 }],
              backgroundColor:
                selectedId === t.id
                  ? selectedProgress.interpolate({
                      inputRange: [0, 1],
                      outputRange: ['rgba(90, 200, 250, 0.35)', 'rgba(52, 199, 89, 0.30)'],
                    })
                  : 'rgba(90, 200, 250, 0.35)',
              borderColor:
                selectedId === t.id
                  ? selectedProgress.interpolate({
                      inputRange: [0, 1],
                      outputRange: ['rgba(90, 200, 250, 0.9)', 'rgba(52, 199, 89, 1)'],
                    })
                  : 'rgba(90, 200, 250, 0.9)',
            },
          ]}
          pointerEvents="none"
        />
      ))}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  hud: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
    gap: 6,
  },
  circle: {
    position: 'absolute',
    backgroundColor: 'rgba(90, 200, 250, 0.35)',
    borderWidth: 2,
    borderColor: 'rgba(90, 200, 250, 0.9)',
  },
  selectedCircle: {
    borderWidth: 3,
  },
  countdownWrap: {
    position: 'absolute',
    top: 16,
    right: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
  countdownText: {
    fontVariant: ['tabular-nums'],
  },
});
