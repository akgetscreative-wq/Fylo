import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  FlatList,
  TextInput,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  Alert,
} from 'react-native';
import { COLORS, RADII } from '../theme';
import { formatBytes, getFileVisual } from '../utils/api';

const PHONE_QUICK_FOLDERS = [
  { label: 'Internal', icon: '📱', path: '/storage/emulated/0' },
  { label: 'Downloads', icon: '⬇️', path: '/storage/emulated/0/Download' },
  { label: 'Camera', icon: '📷', path: '/storage/emulated/0/DCIM/Camera' },
  { label: 'Pictures', icon: '🖼️', path: '/storage/emulated/0/Pictures' },
  { label: 'Documents', icon: '📄', path: '/storage/emulated/0/Documents' },
  { label: 'Music', icon: '🎵', path: '/storage/emulated/0/Music' },
];

const FileRow = React.memo(({ item, selected, selectionMode, mode, onPress, onLongPress, onQuickAction }) => {
  const vis = getFileVisual(item.name, item.isDir);
  return (
    <TouchableOpacity
      style={[styles.row, selected && styles.rowSelected]}
      onPress={() => onPress(item)}
      onLongPress={() => onLongPress(item)}
      delayLongPress={240}
      activeOpacity={0.72}
    >
      {selectionMode ? (
        <View style={[styles.checkbox, selected && styles.checkboxChecked]}>
          {selected && <Text style={styles.checkmark}>✓</Text>}
        </View>
      ) : (
        <View style={[styles.fileIconBox, { backgroundColor: vis.bg }]}>
          <Text style={styles.fileIconText}>{vis.icon}</Text>
        </View>
      )}

      <View style={styles.fileMeta}>
        <Text style={styles.fileName} numberOfLines={1}>
          {item.name}
        </Text>
        <Text style={styles.fileSub} numberOfLines={1}>
          {item.isDir ? 'Folder' : formatBytes(item.size)}
        </Text>
      </View>

      {!selectionMode && (
        <TouchableOpacity
          style={styles.quickBtn}
          onPress={() => onQuickAction(item)}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <Text style={styles.quickBtnText}>{mode === 'pc' ? '⬇' : '📤'}</Text>
        </TouchableOpacity>
      )}
    </TouchableOpacity>
  );
});

export default function FileExplorer({
  mode = 'phone', // 'phone' | 'pc'
  paired = false,
  hasPermission = true,
  onRequestPermission,
  onOpenPair,
  currentPath = '',
  parentPath = '',
  items = [],
  drives = [],
  shortcuts = [],
  loading = false,
  refreshing = false,
  onRefresh,
  onNavigate,
  onGoBack,
  onGoDrivesRoot,
  onOpenItem,
  onQuickActionItem,
  onBatchAction,
  onBatchDelete,
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMap, setSelectedMap] = useState({});

  const selectedItems = useMemo(
    () => items.filter((it) => selectedMap[it.path]),
    [items, selectedMap]
  );
  const selectionMode = selectedItems.length > 0;

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => (it.name || '').toLowerCase().includes(q));
  }, [items, searchQuery]);

  const clearSelection = () => setSelectedMap({});

  const toggleSelect = (item) => {
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (next[item.path]) delete next[item.path];
      else next[item.path] = true;
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedItems.length === filteredItems.length) {
      clearSelection();
      return;
    }
    const next = {};
    filteredItems.forEach((it) => {
      next[it.path] = true;
    });
    setSelectedMap(next);
  };

  const handlePress = (item) => {
    if (selectionMode) {
      toggleSelect(item);
    } else if (item.isDir) {
      setSearchQuery('');
      onNavigate(item.path);
    } else {
      onOpenItem(item);
    }
  };

  const handleLongPress = (item) => {
    toggleSelect(item);
  };

  if (mode === 'phone' && !hasPermission) {
    return (
      <View style={styles.centerBox}>
        <Text style={{ fontSize: 42, marginBottom: 12 }}>📂</Text>
        <Text style={styles.centerTitle}>Storage Access Needed</Text>
        <Text style={styles.centerSub}>
          Allow Fylo to browse your phone's folders, photos, and downloads.
        </Text>
        <TouchableOpacity style={styles.primaryBtn} onPress={onRequestPermission}>
          <Text style={styles.primaryBtnText}>Grant Storage Permission</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (mode === 'pc' && !paired) {
    return (
      <View style={styles.centerBox}>
        <Text style={{ fontSize: 42, marginBottom: 12 }}>💻</Text>
        <Text style={styles.centerTitle}>No PC Connected</Text>
        <Text style={styles.centerSub}>
          Pair with your Windows PC or another phone to browse C:, D: drives and download files or folders.
        </Text>
        <TouchableOpacity style={styles.primaryBtn} onPress={onOpenPair}>
          <Text style={styles.primaryBtnText}>Connect Device</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // PC Explorer Root: Drives & Quick Access
  const showPcRoot = mode === 'pc' && !currentPath;

  return (
    <View style={styles.container}>
      {/* TOP BAR: SELECTION MODE OR PATH NAVIGATION */}
      {selectionMode ? (
        <View style={styles.selectionHeader}>
          <TouchableOpacity style={styles.headerIconBtn} onPress={clearSelection}>
            <Text style={styles.headerIconText}>✕</Text>
          </TouchableOpacity>
          <Text style={styles.selectionCount}>{selectedItems.length} selected</Text>
          <TouchableOpacity style={styles.selectAllBtn} onPress={handleSelectAll}>
            <Text style={styles.selectAllText}>
              {selectedItems.length === filteredItems.length ? 'None' : 'Select All'}
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.navHeader}>
          {!showPcRoot && (
            <TouchableOpacity
              style={styles.headerIconBtn}
              onPress={() => {
                setSearchQuery('');
                onGoBack();
              }}
            >
              <Text style={styles.headerIconText}>‹</Text>
            </TouchableOpacity>
          )}

          {mode === 'pc' && !showPcRoot && (
            <TouchableOpacity
              style={styles.drivesChip}
              onPress={() => {
                setSearchQuery('');
                onGoDrivesRoot();
              }}
            >
              <Text style={styles.drivesChipText}>💾 Drives</Text>
            </TouchableOpacity>
          )}

          <View style={styles.pathPill}>
            <Text style={styles.pathText} numberOfLines={1}>
              {showPcRoot
                ? '💻 PC Drives & Quick Access'
                : currentPath || '/storage/emulated/0'}
            </Text>
          </View>

          <TouchableOpacity style={styles.headerIconBtn} onPress={onRefresh}>
            <Text style={styles.headerIconText}>↻</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* PHONE QUICK ACCESS STRIP */}
      {mode === 'phone' && !selectionMode && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.quickStrip}
          contentContainerStyle={{ paddingHorizontal: 14, gap: 8 }}
        >
          {PHONE_QUICK_FOLDERS.map((qf) => {
            const active = currentPath === qf.path;
            return (
              <TouchableOpacity
                key={qf.path}
                style={[styles.quickChip, active && styles.quickChipActive]}
                onPress={() => {
                  setSearchQuery('');
                  onNavigate(qf.path);
                }}
              >
                <Text style={styles.quickChipText}>
                  {qf.icon} {qf.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

      {/* SEARCH BAR (when browsing a folder) */}
      {!showPcRoot && (
        <View style={styles.searchWrap}>
          <Text style={styles.searchIcon}>🔍</Text>
          <TextInput
            style={styles.searchInput}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Filter files in this folder..."
            placeholderTextColor={COLORS.textDim}
          />
          {!!searchQuery && (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Text style={styles.clearSearch}>✕</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* CONTENT: PC DRIVES ROOT OR VIRTUALIZED FILE LIST */}
      {showPcRoot ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 14, paddingBottom: 32 }}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={COLORS.cyan} />
          }
        >
          <Text style={styles.sectionTitle}>LOCAL DRIVES</Text>
          {loading && drives.length === 0 ? (
            <ActivityIndicator size="large" color={COLORS.cyan} style={{ marginTop: 30 }} />
          ) : (
            <View style={styles.drivesGrid}>
              {drives.map((d, idx) => {
                const drivePath = d.path || (d.mount ? `${d.mount}\\` : 'C:\\');
                const usedPct =
                  d.total > 0 ? Math.min(100, Math.round(((d.total - d.free) / d.total) * 100)) : 0;
                return (
                  <TouchableOpacity
                    key={`${drivePath}_${idx}`}
                    style={styles.driveCard}
                    onPress={() => onNavigate(drivePath)}
                    activeOpacity={0.8}
                  >
                    <View style={styles.driveTop}>
                      <Text style={{ fontSize: 24 }}>💾</Text>
                      <Text style={styles.driveMount}>{d.mount || drivePath.slice(0, 2)}</Text>
                    </View>
                    <Text style={styles.driveLabel} numberOfLines={1}>
                      {d.label || d.name || 'Local Disk'}
                    </Text>
                    <Text style={styles.driveFree}>
                      {formatBytes(d.free)} free of {formatBytes(d.total)}
                    </Text>
                    <View style={styles.meterBg}>
                      <View style={[styles.meterFill, { width: `${usedPct}%` }]} />
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}

          {shortcuts.length > 0 && (
            <>
              <Text style={[styles.sectionTitle, { marginTop: 20 }]}>QUICK ACCESS FOLDERS</Text>
              <View style={styles.shortcutsWrap}>
                {shortcuts.map((sc, idx) => (
                  <TouchableOpacity
                    key={`${sc.path}_${idx}`}
                    style={styles.shortcutCard}
                    onPress={() => onNavigate(sc.path)}
                    activeOpacity={0.8}
                  >
                    <Text style={{ fontSize: 20 }}>📁</Text>
                    <Text style={styles.shortcutName} numberOfLines={1}>
                      {sc.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}
        </ScrollView>
      ) : loading && filteredItems.length === 0 ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={COLORS.cyan} />
          <Text style={[styles.centerSub, { marginTop: 12 }]}>Loading folder...</Text>
        </View>
      ) : (
        <FlatList
          data={filteredItems}
          keyExtractor={(it, idx) => it.path || `${it.name}_${idx}`}
          renderItem={({ item }) => (
            <FileRow
              item={item}
              selected={!!selectedMap[item.path]}
              selectionMode={selectionMode}
              mode={mode}
              onPress={handlePress}
              onLongPress={handleLongPress}
              onQuickAction={onQuickActionItem}
            />
          )}
          contentContainerStyle={{
            paddingHorizontal: 14,
            paddingTop: 4,
            paddingBottom: selectionMode ? 88 : 24,
          }}
          initialNumToRender={20}
          maxToRenderPerBatch={20}
          windowSize={9}
          removeClippedSubviews
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={COLORS.cyan} />
          }
          ListEmptyComponent={
            <View style={styles.emptyFolder}>
              <Text style={{ fontSize: 34, marginBottom: 8 }}>🗂️</Text>
              <Text style={styles.emptyFolderText}>
                {searchQuery ? 'No matching files found' : 'This folder is empty'}
              </Text>
            </View>
          }
        />
      )}

      {/* MULTI-SELECT ACTION BAR (CLEANLY ABOVE APP BOTTOM BAR, NEVER HIDDEN) */}
      {selectionMode && (
        <View style={styles.actionBar}>
          <TouchableOpacity
            style={styles.actionPrimary}
            onPress={() => {
              const list = [...selectedItems];
              clearSelection();
              onBatchAction(list);
            }}
          >
            <Text style={styles.actionPrimaryText}>
              {mode === 'pc'
                ? `⬇ Download (${selectedItems.length})`
                : `📤 Send to PC (${selectedItems.length})`}
            </Text>
          </TouchableOpacity>

          {onBatchDelete && (
            <TouchableOpacity
              style={styles.actionDanger}
              onPress={() => {
                const list = [...selectedItems];
                Alert.alert(
                  'Move to Trash?',
                  `Delete ${list.length} selected item(s)?`,
                  [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Delete',
                      style: 'destructive',
                      onPress: () => {
                        clearSelection();
                        onBatchDelete(list);
                      },
                    },
                  ]
                );
              }}
            >
              <Text style={styles.actionDangerText}>🗑</Text>
            </TouchableOpacity>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  navHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  selectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: COLORS.primarySoft,
    borderBottomWidth: 1,
    borderColor: COLORS.borderBright,
    gap: 10,
  },
  selectionCount: {
    flex: 1,
    color: COLORS.text,
    fontSize: 15,
    fontWeight: '800',
  },
  selectAllBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: RADII.full,
  },
  selectAllText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  headerIconBtn: {
    width: 36,
    height: 36,
    borderRadius: RADII.md,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerIconText: { color: COLORS.text, fontSize: 20, fontWeight: '700', lineHeight: 22 },
  drivesChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: RADII.md,
    backgroundColor: COLORS.cyanSoft,
    borderWidth: 1,
    borderColor: 'rgba(34, 211, 238, 0.35)',
  },
  drivesChipText: { color: COLORS.cyan, fontSize: 12, fontWeight: '800' },
  pathPill: {
    flex: 1,
    backgroundColor: COLORS.card,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  pathText: { color: COLORS.textMuted, fontSize: 12, fontWeight: '700' },
  quickStrip: { maxHeight: 42, marginBottom: 6 },
  quickChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: RADII.full,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
  },
  quickChipActive: {
    backgroundColor: COLORS.primarySoft,
    borderColor: COLORS.primary,
  },
  quickChipText: { color: COLORS.text, fontSize: 12, fontWeight: '700' },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 14,
    marginBottom: 8,
    paddingHorizontal: 12,
    borderRadius: RADII.md,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    height: 40,
    gap: 8,
  },
  searchIcon: { fontSize: 13 },
  searchInput: { flex: 1, color: COLORS.text, fontSize: 13, paddingVertical: 0 },
  clearSearch: { color: COLORS.textMuted, fontSize: 14, paddingHorizontal: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.card,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 7,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 12,
  },
  rowSelected: {
    backgroundColor: COLORS.primarySoft,
    borderColor: COLORS.primary,
  },
  fileIconBox: {
    width: 40,
    height: 40,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileIconText: { fontSize: 19 },
  checkbox: {
    width: 26,
    height: 26,
    borderRadius: RADII.sm,
    borderWidth: 2,
    borderColor: COLORS.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 7,
  },
  checkboxChecked: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  checkmark: { color: '#FFFFFF', fontSize: 14, fontWeight: '900' },
  fileMeta: { flex: 1 },
  fileName: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  fileSub: { color: COLORS.textMuted, fontSize: 11, marginTop: 2 },
  quickBtn: {
    width: 34,
    height: 34,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.bgElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickBtnText: { fontSize: 15 },
  sectionTitle: {
    color: COLORS.textDim,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 10,
  },
  drivesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  driveCard: {
    width: '48%',
    backgroundColor: COLORS.card,
    borderRadius: RADII.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  driveTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  driveMount: { color: COLORS.cyan, fontSize: 16, fontWeight: '900' },
  driveLabel: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  driveFree: { color: COLORS.textMuted, fontSize: 11, marginTop: 3, marginBottom: 8 },
  meterBg: {
    height: 5,
    borderRadius: 3,
    backgroundColor: COLORS.bg,
    overflow: 'hidden',
  },
  meterFill: {
    height: '100%',
    backgroundColor: COLORS.primary,
    borderRadius: 3,
  },
  shortcutsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  shortcutCard: {
    width: '48%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.card,
    borderRadius: RADII.md,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 10,
  },
  shortcutName: { flex: 1, color: COLORS.text, fontSize: 13, fontWeight: '700' },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 30,
  },
  centerTitle: { color: COLORS.text, fontSize: 18, fontWeight: '800', marginBottom: 6 },
  centerSub: { color: COLORS.textMuted, fontSize: 13, textAlign: 'center', lineHeight: 19, marginBottom: 18 },
  primaryBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: RADII.md,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  emptyFolder: { alignItems: 'center', paddingTop: 50 },
  emptyFolderText: { color: COLORS.textMuted, fontSize: 13, fontWeight: '600' },
  actionBar: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 12,
    flexDirection: 'row',
    gap: 10,
    backgroundColor: COLORS.bgElevated,
    borderRadius: RADII.lg,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.borderBright,
    elevation: 10,
  },
  actionPrimary: {
    flex: 1,
    backgroundColor: COLORS.cyan,
    borderRadius: RADII.md,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionPrimaryText: { color: '#0B0F19', fontSize: 14, fontWeight: '800' },
  actionDanger: {
    width: 48,
    backgroundColor: COLORS.coralSoft,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: 'rgba(251, 113, 133, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionDangerText: { fontSize: 18 },
});
