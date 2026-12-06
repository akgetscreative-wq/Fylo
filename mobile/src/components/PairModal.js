import React, { useState, useEffect, useRef } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  TextInput,
  ScrollView,
  Image,
  StyleSheet,
  ActivityIndicator,
  NativeModules,
  PanResponder,
} from 'react-native';
import { COLORS, RADII } from '../theme';

const { FyloModule } = NativeModules;

export default function PairModal({
  visible,
  onClose,
  onScanQr,
  onConnectIp,
  discoveredDevices = [],
  serverRunning = false,
  deviceIp = '',
  serverPort = 8080,
  authToken = '',
  phoneName = 'Android Phone',
  onStartServer,
  onOpenHotspot,
}) {
  const [tab, setTab] = useState('connect'); // 'connect' | 'hotspot'
  const [manualInput, setManualInput] = useState('');
  const [qrBase64, setQrBase64] = useState('');
  const [connecting, setConnecting] = useState(false);

  const sheetPan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gs) => gs.dy > 12 && Math.abs(gs.dy) > Math.abs(gs.dx),
      onPanResponderRelease: (_, gs) => {
        if (gs.dy > 60) onClose();
      },
    })
  ).current;

  useEffect(() => {
    if (!visible || tab !== 'hotspot') return;
    let active = true;
    const loadQr = async () => {
      try {
        if (!serverRunning && onStartServer) {
          await onStartServer();
        }
        if (FyloModule?.generateQrCode && deviceIp) {
          const payload = JSON.stringify({
            type: 'fylo-phone',
            host: deviceIp,
            port: serverPort,
            token: authToken,
            name: phoneName,
          });
          const b64 = await FyloModule.generateQrCode(payload, 420);
          if (active && b64) setQrBase64(b64);
        }
      } catch {}
    };
    loadQr();
    return () => {
      active = false;
    };
  }, [visible, tab, serverRunning, deviceIp, serverPort, authToken]);

  const handleManualConnect = async () => {
    const raw = manualInput.trim();
    if (!raw) return;
    setConnecting(true);
    try {
      await onConnectIp(raw);
      setManualInput('');
      onClose();
    } finally {
      setConnecting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.backdrop}>
          <TouchableWithoutFeedback>
            <View style={styles.sheet}>
              <View {...sheetPan.panHandlers} style={{ alignItems: 'center', paddingBottom: 8 }}>
                <View style={{ width: 42, height: 4, borderRadius: 2, backgroundColor: COLORS.textDim, marginBottom: 8 }} />
              </View>
              <View style={styles.header}>
            <Text style={styles.headerTitle}>Connect Device</Text>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
              <Text style={styles.closeText}>✕</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.segment}>
            <TouchableOpacity
              style={[styles.segBtn, tab === 'connect' && styles.segBtnActive]}
              onPress={() => setTab('connect')}
            >
              <Text style={[styles.segText, tab === 'connect' && styles.segTextActive]}>
                Pair to PC / Phone
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.segBtn, tab === 'hotspot' && styles.segBtnActive]}
              onPress={() => setTab('hotspot')}
            >
              <Text style={[styles.segText, tab === 'hotspot' && styles.segTextActive]}>
                My Hotspot QR
              </Text>
            </TouchableOpacity>
          </View>

          {tab === 'connect' ? (
            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 430 }}>
              <TouchableOpacity
                style={styles.qrActionBtn}
                onPress={() => {
                  onClose();
                  onScanQr();
                }}
                activeOpacity={0.85}
              >
                <Text style={styles.qrActionIcon}>📷</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.qrActionTitle}>Scan QR Code</Text>
                  <Text style={styles.qrActionSub}>Point camera at PC or another Phone's Fylo QR</Text>
                </View>
                <Text style={styles.arrow}>›</Text>
              </TouchableOpacity>

              <Text style={styles.sectionLabel}>MANUAL IP ADDRESS</Text>
              <View style={styles.inputRow}>
                <TextInput
                  style={styles.input}
                  value={manualInput}
                  onChangeText={setManualInput}
                  placeholder="e.g. 192.168.1.15:3000"
                  placeholderTextColor={COLORS.textDim}
                  autoCapitalize="none"
                  keyboardType="url"
                />
                <TouchableOpacity
                  style={[styles.connectBtn, (!manualInput.trim() || connecting) && { opacity: 0.5 }]}
                  disabled={!manualInput.trim() || connecting}
                  onPress={handleManualConnect}
                >
                  {connecting ? (
                    <ActivityIndicator size="small" color="#0B0F19" />
                  ) : (
                    <Text style={styles.connectBtnText}>Link</Text>
                  )}
                </TouchableOpacity>
              </View>

              <Text style={styles.sectionLabel}>NEARBY DEVICES ON WI-FI / HOTSPOT</Text>
              {discoveredDevices.length === 0 ? (
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyText}>
                    Searching local network... Make sure both devices are on the same Wi-Fi or Hotspot.
                  </Text>
                </View>
              ) : (
                discoveredDevices.map((dev, idx) => (
                  <TouchableOpacity
                    key={`${dev.ip}_${idx}`}
                    style={styles.deviceRow}
                    onPress={async () => {
                      await onConnectIp(`${dev.ip}:${dev.port || 3000}`, dev.token || '');
                      onClose();
                    }}
                  >
                    <View style={styles.deviceIcon}>
                      <Text style={{ fontSize: 18 }}>{dev.isPhone ? '📱' : '💻'}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.deviceName}>{dev.name || 'Fylo Device'}</Text>
                      <Text style={styles.deviceIp}>
                        {dev.ip}:{dev.port || 3000}
                      </Text>
                    </View>
                    <View style={styles.linkPill}>
                      <Text style={styles.linkPillText}>Connect</Text>
                    </View>
                  </TouchableOpacity>
                ))
              )}
            </ScrollView>
          ) : (
            <View style={styles.hotspotWrap}>
              <Text style={styles.hotspotSub}>
                Turn on Android Hotspot or Wi-Fi and let another phone scan this QR code to connect directly without a laptop.
              </Text>
              <View style={styles.qrFrame}>
                {qrBase64 ? (
                  <Image
                    source={{ uri: `data:image/png;base64,${qrBase64}` }}
                    style={{ width: 190, height: 190 }}
                  />
                ) : (
                  <ActivityIndicator size="large" color={COLORS.primary} />
                )}
              </View>
              <Text style={styles.ipBadge}>
                {deviceIp ? `${deviceIp}:${serverPort}` : 'Detecting IP...'}
              </Text>
              <TouchableOpacity style={styles.hotspotBtn} onPress={onOpenHotspot}>
                <Text style={styles.hotspotBtnText}>🔥 Open Android Hotspot Settings</Text>
              </TouchableOpacity>
            </View>
          )}
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 7, 13, 0.8)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: COLORS.bgElevated,
    borderTopLeftRadius: RADII.xl,
    borderTopRightRadius: RADII.xl,
    padding: 20,
    paddingBottom: 30,
    borderTopWidth: 1,
    borderColor: COLORS.border,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  headerTitle: {
    color: COLORS.text,
    fontSize: 18,
    fontWeight: '800',
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: RADII.full,
    backgroundColor: COLORS.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: { color: COLORS.textMuted, fontSize: 15, fontWeight: '700' },
  segment: {
    flexDirection: 'row',
    backgroundColor: COLORS.bg,
    borderRadius: RADII.md,
    padding: 4,
    marginBottom: 16,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: RADII.sm,
    alignItems: 'center',
  },
  segBtnActive: {
    backgroundColor: COLORS.primary,
  },
  segText: {
    color: COLORS.textMuted,
    fontSize: 13,
    fontWeight: '700',
  },
  segTextActive: {
    color: '#FFFFFF',
  },
  qrActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.borderBright,
    borderRadius: RADII.lg,
    padding: 14,
    gap: 12,
    marginBottom: 18,
  },
  qrActionIcon: { fontSize: 24 },
  qrActionTitle: { color: COLORS.text, fontSize: 15, fontWeight: '800' },
  qrActionSub: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  arrow: { color: COLORS.cyan, fontSize: 22, fontWeight: '700' },
  sectionLabel: {
    color: COLORS.textDim,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.9,
    marginBottom: 8,
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 18,
  },
  input: {
    flex: 1,
    backgroundColor: COLORS.card,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 14,
    paddingVertical: 11,
    color: COLORS.text,
    fontSize: 14,
  },
  connectBtn: {
    backgroundColor: COLORS.cyan,
    borderRadius: RADII.md,
    paddingHorizontal: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  connectBtnText: { color: '#0B0F19', fontSize: 14, fontWeight: '800' },
  emptyBox: {
    backgroundColor: COLORS.card,
    borderRadius: RADII.md,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyText: { color: COLORS.textMuted, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.card,
    borderRadius: RADII.md,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 12,
  },
  deviceIcon: {
    width: 40,
    height: 40,
    borderRadius: RADII.md,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deviceName: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  deviceIp: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  linkPill: {
    backgroundColor: COLORS.emeraldSoft,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: RADII.full,
  },
  linkPillText: { color: COLORS.emerald, fontSize: 12, fontWeight: '800' },
  hotspotWrap: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  hotspotSub: {
    color: COLORS.textMuted,
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 18,
    marginBottom: 16,
  },
  qrFrame: {
    width: 214,
    height: 214,
    backgroundColor: '#FFFFFF',
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  ipBadge: {
    color: COLORS.cyan,
    fontSize: 14,
    fontWeight: '800',
    marginBottom: 14,
  },
  hotspotBtn: {
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.md,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  hotspotBtnText: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
});
