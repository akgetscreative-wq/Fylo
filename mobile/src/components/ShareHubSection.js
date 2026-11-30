import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { COLORS, RADII } from '../theme';
import { formatBytes, getFileVisual } from '../utils/api';

export default function ShareHubSection({
  paired = false,
  items = [],
  onSendFiles,
  onSendFolder,
  onDownloadItem,
  onRemoveItem,
  onRefresh,
  uploading = false,
}) {
  return (
    <View style={styles.wrap}>
      <View style={styles.headerRow}>
        <View>
          <Text style={styles.title}>⚡ Two-Way ShareHub</Text>
          <Text style={styles.sub}>Drop files or folders from Phone ↔ PC</Text>
        </View>
        {paired && (
          <TouchableOpacity style={styles.refreshBtn} onPress={onRefresh}>
            <Text style={styles.refreshText}>↻</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* SEND STRIP */}
      <View style={styles.sendRow}>
        <TouchableOpacity
          style={[styles.sendBtn, { backgroundColor: COLORS.primarySoft, borderColor: COLORS.borderBright }]}
          onPress={onSendFiles}
          disabled={uploading}
          activeOpacity={0.8}
        >
          <Text style={styles.sendIcon}>📄</Text>
          <Text style={styles.sendLabel}>{uploading ? 'Sending...' : 'Send Files'}</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.sendBtn, { backgroundColor: COLORS.cyanSoft, borderColor: 'rgba(34,211,238,0.35)' }]}
          onPress={onSendFolder}
          disabled={uploading}
          activeOpacity={0.8}
        >
          <Text style={styles.sendIcon}>📁</Text>
          <Text style={styles.sendLabel}>Send Folder</Text>
        </TouchableOpacity>
      </View>

      {/* SHARED FEED */}
      {!paired ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>Connect to your PC or another phone to share files & folders in real time.</Text>
        </View>
      ) : items.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>
            ShareHub is empty. Tap "Send Files" / "Send Folder" above or drop files on your PC.
          </Text>
        </View>
      ) : (
        items.slice(0, 15).map((item, idx) => {
          const isDir = item.type === 'folder' || item.ext === 'folder';
          const vis = getFileVisual(item.name, isDir);
          const fromLabel = item.uploadedBy || (item.ownerSessionId === 'mobile' ? 'Phone' : 'PC');
          return (
            <View key={item.id || `${item.name}_${idx}`} style={styles.itemCard}>
              <View style={[styles.itemIcon, { backgroundColor: vis.bg }]}>
                <Text style={{ fontSize: 18 }}>{vis.icon}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.itemName} numberOfLines={1}>
                  {item.name}
                </Text>
                <Text style={styles.itemMeta} numberOfLines={1}>
                  {fromLabel} • {item.sizeLabel || formatBytes(item.size)}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.dlBtn}
                onPress={() => onDownloadItem(item)}
                activeOpacity={0.75}
              >
                <Text style={styles.dlBtnText}>⬇</Text>
              </TouchableOpacity>
              {onRemoveItem && item.id && (
                <TouchableOpacity
                  style={styles.delBtn}
                  onPress={() => onRemoveItem(item.id)}
                  activeOpacity={0.75}
                >
                  <Text style={styles.delBtnText}>✕</Text>
                </TouchableOpacity>
              )}
            </View>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 18 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  title: { color: COLORS.text, fontSize: 16, fontWeight: '800' },
  sub: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  refreshBtn: {
    width: 34,
    height: 34,
    borderRadius: RADII.md,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  refreshText: { color: COLORS.text, fontSize: 16, fontWeight: '700' },
  sendRow: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  sendBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 13,
    borderRadius: RADII.lg,
    borderWidth: 1,
    gap: 8,
  },
  sendIcon: { fontSize: 17 },
  sendLabel: { color: COLORS.text, fontSize: 13, fontWeight: '800' },
  emptyCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADII.lg,
    padding: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyText: { color: COLORS.textMuted, fontSize: 12, textAlign: 'center', lineHeight: 18 },
  itemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.card,
    borderRadius: RADII.md,
    padding: 11,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 10,
  },
  itemIcon: {
    width: 38,
    height: 38,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemName: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
  itemMeta: { color: COLORS.textMuted, fontSize: 11, marginTop: 2 },
  dlBtn: {
    width: 34,
    height: 34,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.cyanSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dlBtnText: { color: COLORS.cyan, fontSize: 15, fontWeight: '800' },
  delBtn: {
    width: 30,
    height: 34,
    borderRadius: RADII.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  delBtnText: { color: COLORS.textDim, fontSize: 14, fontWeight: '700' },
});
