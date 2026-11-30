import React, { useRef, useState } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  Image,
  StyleSheet,
  ActivityIndicator,
  PanResponder,
  Dimensions,
} from 'react-native';
import { COLORS, RADII } from '../theme';
import { formatBytes } from '../utils/api';

const { width: SCREEN_W } = Dimensions.get('window');

export default function MediaViewerModal({
  visible,
  items = [],
  currentIndex = 0,
  onChangeIndex,
  onClose,
  onDownload,
  onShareOrOpen,
  downloading = false,
  topInset = 24,
  bottomInset = 16,
}) {
  const [imgLoading, setImgLoading] = useState(true);
  const current = items[currentIndex] || null;

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gs) => Math.abs(gs.dx) > 22 && Math.abs(gs.dy) < 40,
      onPanResponderRelease: (_, gs) => {
        if (gs.dx < -50 && currentIndex < items.length - 1) {
          setImgLoading(true);
          onChangeIndex(currentIndex + 1);
        } else if (gs.dx > 50 && currentIndex > 0) {
          setImgLoading(true);
          onChangeIndex(currentIndex - 1);
        }
      },
    })
  ).current;

  if (!visible || !current) return null;

  const canPrev = currentIndex > 0;
  const canNext = currentIndex < items.length - 1;

  return (
    <Modal visible={visible} transparent={false} animationType="fade" onRequestClose={onClose}>
      <View style={[styles.container, { paddingTop: topInset, paddingBottom: bottomInset }]}>
        {/* TOP BAR WITH PROMINENT DOWNLOAD BUTTON */}
        <View style={styles.topBar}>
          <TouchableOpacity style={styles.iconBtn} onPress={onClose} activeOpacity={0.75}>
            <Text style={styles.iconBtnText}>✕</Text>
          </TouchableOpacity>

          <View style={styles.titleWrap}>
            <Text style={styles.title} numberOfLines={1}>
              {current.name}
            </Text>
            <Text style={styles.subtitle}>
              {currentIndex + 1} / {items.length}
              {current.size ? ` • ${formatBytes(current.size)}` : ''}
            </Text>
          </View>

          <View style={styles.actionsRow}>
            {onShareOrOpen && (
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={() => onShareOrOpen(current)}
                activeOpacity={0.75}
              >
                <Text style={styles.secondaryBtnText}>↗</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[styles.downloadBtn, downloading && { opacity: 0.65 }]}
              onPress={() => !downloading && onDownload(current)}
              activeOpacity={0.8}
            >
              {downloading ? (
                <ActivityIndicator size="small" color="#0B0F19" />
              ) : (
                <Text style={styles.downloadBtnText}>⬇ Save</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>

        {/* IMAGE STAGE WITH SWIPE */}
        <View style={styles.stage} {...panResponder.panHandlers}>
          {imgLoading && (
            <View style={styles.loaderOverlay}>
              <ActivityIndicator size="large" color={COLORS.cyan} />
            </View>
          )}
          <Image
            source={{ uri: current.uri }}
            style={styles.image}
            resizeMode="contain"
            onLoadStart={() => setImgLoading(true)}
            onLoadEnd={() => setImgLoading(false)}
          />
        </View>

        {/* BOTTOM PREV/NEXT CONTROLS */}
        {items.length > 1 && (
          <View style={styles.bottomBar}>
            <TouchableOpacity
              style={[styles.navBtn, !canPrev && styles.navBtnDisabled]}
              disabled={!canPrev}
              onPress={() => {
                setImgLoading(true);
                onChangeIndex(currentIndex - 1);
              }}
            >
              <Text style={styles.navBtnText}>‹ Prev</Text>
            </TouchableOpacity>
            <Text style={styles.swipeHint}>Swipe left / right</Text>
            <TouchableOpacity
              style={[styles.navBtn, !canNext && styles.navBtnDisabled]}
              disabled={!canNext}
              onPress={() => {
                setImgLoading(true);
                onChangeIndex(currentIndex + 1);
              }}
            >
              <Text style={styles.navBtnText}>Next ›</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#05070D',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: 'rgba(11, 15, 25, 0.92)',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 10,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: RADII.full,
    backgroundColor: COLORS.card,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  iconBtnText: {
    color: COLORS.text,
    fontSize: 16,
    fontWeight: '700',
  },
  titleWrap: {
    flex: 1,
  },
  title: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: '700',
  },
  subtitle: {
    color: COLORS.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  secondaryBtn: {
    width: 38,
    height: 38,
    borderRadius: RADII.md,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: COLORS.text,
    fontSize: 16,
    fontWeight: '700',
  },
  downloadBtn: {
    height: 38,
    paddingHorizontal: 14,
    borderRadius: RADII.md,
    backgroundColor: COLORS.cyan,
    alignItems: 'center',
    justifyContent: 'center',
  },
  downloadBtnText: {
    color: '#0B0F19',
    fontSize: 13,
    fontWeight: '800',
  },
  stage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loaderOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  image: {
    width: SCREEN_W,
    height: '100%',
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: 'rgba(11, 15, 25, 0.92)',
  },
  navBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: RADII.md,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  navBtnDisabled: {
    opacity: 0.35,
  },
  navBtnText: {
    color: COLORS.text,
    fontSize: 13,
    fontWeight: '700',
  },
  swipeHint: {
    color: COLORS.textDim,
    fontSize: 12,
    fontWeight: '600',
  },
});
