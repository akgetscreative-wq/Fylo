import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  ScrollView,
  StyleSheet,
  StatusBar,
  NativeModules,
  DeviceEventEmitter,
  AppState,
  BackHandler,
  RefreshControl,
  TextInput,
  Modal,
  Switch,
  ActivityIndicator,
  Platform,
  PanResponder,
} from 'react-native';
import { COLORS, RADII } from './src/theme';
import {
  apiFetch,
  safeJson,
  formatBytes,
  getMimeType,
  isImageFile,
  isVideoFile,
} from './src/utils/api';
import FileExplorer from './src/components/FileExplorer';
import ShareHubSection from './src/components/ShareHubSection';
import MediaViewerModal from './src/components/MediaViewerModal';
import PairModal from './src/components/PairModal';

const { FyloModule } = NativeModules;

const DEFAULT_PHONE_ROOT = '/storage/emulated/0';

export default function App() {
  // System Insets & UI
  const [topInset, setTopInset] = useState(28);
  const [bottomInset, setBottomInset] = useState(14);
  const [currentTab, setCurrentTab] = useState('home'); // 'home' | 'phone' | 'pc' | 'clipboard'
  const [toastMsg, setToastMsg] = useState('');
  const toastTimerRef = useRef(null);

  // Device / Server State
  const [hasPermission, setHasPermission] = useState(true);
  const [deviceIp, setDeviceIp] = useState('');
  const [serverPort] = useState(8080);
  const [serverRunning, setServerRunning] = useState(false);
  const [readOnlyMode, setReadOnlyMode] = useState(false);
  const [allowFullPhoneAccess, setAllowFullPhoneAccess] = useState(true);
  const [phoneModelName, setPhoneModelName] = useState(Platform.constants?.Model || 'Android Phone');
  const [phoneUniqueId, setPhoneUniqueId] = useState('');
  const [localAuthToken, setLocalAuthToken] = useState('');

  // Pairing & Discovery
  const [pairedPc, setPairedPc] = useState(null); // "ip:port"
  const [pairedName, setPairedName] = useState('Windows PC');
  const [pcAuthToken, setPcAuthToken] = useState('');
  const [isPcReachable, setIsPcReachable] = useState(false);
  const [discoveredDevices, setDiscoveredDevices] = useState([]);
  const [pairModalVisible, setPairModalVisible] = useState(false);
  const [settingsModalVisible, setSettingsModalVisible] = useState(false);

  // ShareHub
  const [shareHubItems, setShareHubItems] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [transferBanner, setTransferBanner] = useState('');

  // Phone Explorer
  const [phonePath, setPhonePath] = useState(DEFAULT_PHONE_ROOT);
  const [phoneParent, setPhoneParent] = useState('');
  const [phoneItems, setPhoneItems] = useState([]);
  const [phoneLoading, setPhoneLoading] = useState(false);
  const [phoneRefreshing, setPhoneRefreshing] = useState(false);

  // PC Explorer (empty pcPath => Drives & Quick Access Root!)
  const [pcPath, setPcPath] = useState('');
  const [pcParent, setPcParent] = useState('');
  const [pcItems, setPcItems] = useState([]);
  const [pcDrives, setPcDrives] = useState([]);
  const [pcShortcuts, setPcShortcuts] = useState([]);
  const [pcLoading, setPcLoading] = useState(false);
  const [pcRefreshing, setPcRefreshing] = useState(false);

  // Media Viewer
  const [viewerVisible, setViewerVisible] = useState(false);
  const [viewerItems, setViewerItems] = useState([]);
  const [viewerIndex, setViewerIndex] = useState(0);
  const [viewerDownloading, setViewerDownloading] = useState(false);

  // Clipboard
  const [clipboardText, setClipboardText] = useState('');
  const [clipboardUpdatedBy, setClipboardUpdatedBy] = useState('');
  const [clipboardInput, setClipboardInput] = useState('');
  const [clipboardAutoSync, setClipboardAutoSync] = useState(true);
  const lastSeenClipRef = useRef('');

  const lastBackPressRef = useRef(0);
  const lastToastRef = useRef({ msg: '', time: 0 });
  const bannerTimerRef = useRef(null);

  const showToast = useCallback((msg) => {
    if (!msg) return;
    const now = Date.now();
    if (lastToastRef.current.msg === msg && now - lastToastRef.current.time < 4000) {
      return;
    }
    lastToastRef.current = { msg, time: now };
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), 2800);
  }, []);

  const toastPan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gs) => Math.abs(gs.dx) > 10 || Math.abs(gs.dy) > 10,
      onPanResponderRelease: (_, gs) => {
        if (Math.abs(gs.dx) > 35 || gs.dy > 20) {
          if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
          setToastMsg('');
        }
      },
    })
  ).current;

  const settingsPan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gs) => gs.dy > 12 && Math.abs(gs.dy) > Math.abs(gs.dx),
      onPanResponderRelease: (_, gs) => {
        if (gs.dy > 60) setSettingsModalVisible(false);
      },
    })
  ).current;

  useEffect(() => {
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    if (transferBanner) {
      bannerTimerRef.current = setTimeout(() => setTransferBanner(''), 8000);
    }
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    };
  }, [transferBanner]);

  // 1. INITIALIZATION (Insets, Server Info, Saved Pairing, Discovery)
  useEffect(() => {
    const init = async () => {
      try {
        if (FyloModule?.setSystemUiMode) {
          FyloModule.setSystemUiMode(true, false).catch(() => {});
        }
        if (FyloModule?.getSystemInsets) {
          const insets = await FyloModule.getSystemInsets();
          if (insets) {
            if (insets.statusBarHeight > 0) setTopInset(Math.round(insets.statusBarHeight));
            if (insets.navigationBarHeight >= 0) setBottomInset(Math.max(10, Math.round(insets.navigationBarHeight)));
          }
        }
        if (FyloModule?.getServerInfo) {
          const info = await FyloModule.getServerInfo();
          if (info) {
            setHasPermission(!!info.hasPermission);
            if (info.ip) setDeviceIp(info.ip);
            if (info.running) setServerRunning(true);
            if (info.deviceName) setPhoneModelName(info.deviceName);
            if (info.deviceId) setPhoneUniqueId(info.deviceId);
            if (info.authToken) setLocalAuthToken(info.authToken);
            if (info.allowFullPhoneAccess !== undefined) setAllowFullPhoneAccess(!!info.allowFullPhoneAccess);
          }
        }
        // Start mobile server silently so PC & Phone-to-Phone work seamlessly
        if (FyloModule?.startServer) {
          const token = await FyloModule.getSetting?.('local_auth_token');
          const useToken = token || Math.random().toString(36).slice(2, 10);
          if (!token && FyloModule.setSetting) FyloModule.setSetting('local_auth_token', useToken);
          setLocalAuthToken(useToken);
          FyloModule.startServer(serverPort, false, useToken)
            .then((res) => {
              setServerRunning(true);
              if (res?.ip) setDeviceIp(res.ip);
            })
            .catch(() => {});
        }
        if (FyloModule?.getSavedPairedDevice) {
          const saved = await FyloModule.getSavedPairedDevice();
          if (saved?.hostPort) {
            setPairedPc(saved.hostPort);
            setPairedName(saved.hostName || 'Windows PC');
            setPcAuthToken(saved.authToken || '');
            setIsPcReachable(true);
          }
        }
        if (FyloModule?.startDiscovery) {
          FyloModule.startDiscovery().catch(() => {});
        }
      } catch {}
    };
    init();

    const subDisc = DeviceEventEmitter.addListener('onDeviceDiscovered', (dev) => {
      if (!dev?.ip) return;
      const now = Date.now();
      setDiscoveredDevices((prev) => {
        const fresh = prev.filter((x) => !x.lastSeen || now - x.lastSeen < 30000);
        const idx = fresh.findIndex((x) => x.ip === dev.ip);
        const entry = { ...dev, lastSeen: now };
        if (idx >= 0) {
          const copy = [...fresh];
          copy[idx] = { ...copy[idx], ...entry };
          return copy;
        }
        return [entry, ...fresh];
      });
    });

    const subUpload = DeviceEventEmitter.addListener('onUploadProgress', (ev) => {
      if (ev?.fileName && ev?.percent !== undefined) {
        setTransferBanner(`Uploading ${ev.fileName} (${Math.round(ev.percent)}%)`);
      }
    });

    const subDl = DeviceEventEmitter.addListener('onDownloadProgress', (ev) => {
      if (ev?.fileName && ev?.percent !== undefined) {
        setTransferBanner(`Saving ${ev.fileName} (${Math.round(ev.percent)}%)`);
      }
    });

    return () => {
      subDisc.remove();
      subUpload.remove();
      subDl.remove();
      FyloModule?.stopDiscovery?.().catch(() => {});
    };
  }, [serverPort]);

  // 2. SILENT HEARTBEAT (ZERO TOAST SPAM!)
  useEffect(() => {
    if (!pairedPc) {
      setIsPcReachable(false);
      return;
    }
    let active = true;
    const ping = async () => {
      try {
        const res = await apiFetch(
          `http://${pairedPc}/api/mobile/heartbeat`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Auth-Token': pcAuthToken || '',
            },
            body: JSON.stringify({
              deviceId: phoneUniqueId || phoneModelName,
              model: phoneModelName,
              ip: deviceIp,
              port: serverPort,
              phoneAuthToken: localAuthToken,
            }),
          },
          3500
        );
        if (!active) return;
        if (res.ok) {
          setIsPcReachable(true);
        } else if (res.status === 404) {
          // Silently re-register with PC without showing any toast!
          await apiFetch(
            `http://${pairedPc}/api/mobile/connect`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Auth-Token': pcAuthToken || '',
              },
              body: JSON.stringify({
                deviceId: phoneUniqueId || phoneModelName,
                deviceName: phoneModelName,
                model: phoneModelName,
                ip: deviceIp,
                port: serverPort,
                authToken: pcAuthToken || 'lan',
                phoneAuthToken: localAuthToken,
                readOnly: readOnlyMode,
                allowFullPhoneAccess,
              }),
            },
            4000
          ).catch(() => {});
        } else {
          setIsPcReachable(false);
        }
      } catch {
        if (active) setIsPcReachable(false);
      }
    };

    ping();
    const timer = setInterval(ping, 4500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [pairedPc, pcAuthToken, deviceIp, phoneModelName, phoneUniqueId, readOnlyMode, allowFullPhoneAccess, serverPort]);

  // 3. SHAREHUB SYNC
  const fetchShareHub = useCallback(async () => {
    if (!pairedPc) return;
    try {
      const res = await apiFetch(
        `http://${pairedPc}/api/files`,
        { headers: { 'X-Auth-Token': pcAuthToken || '' } },
        4500
      );
      if (res.ok) {
        const data = await safeJson(res);
        if (Array.isArray(data)) setShareHubItems(data);
      }
    } catch {}
  }, [pairedPc, pcAuthToken]);

  useEffect(() => {
    if (!pairedPc) {
      setShareHubItems([]);
      return;
    }
    fetchShareHub();
    const t = setInterval(fetchShareHub, 4000);
    return () => clearInterval(t);
  }, [pairedPc, fetchShareHub]);

  // 4. PHONE EXPLORER LOAD
  const loadPhoneDirectory = useCallback(async (targetPath = DEFAULT_PHONE_ROOT, isRefresh = false) => {
    if (!FyloModule?.listDirectory) return;
    if (isRefresh) setPhoneRefreshing(true);
    else setPhoneLoading(true);
    try {
      const data = await FyloModule.listDirectory(targetPath);
      if (data) {
        setPhonePath(data.path || targetPath);
        setPhoneParent(data.parent || '');
        const sorted = [...(data.items || [])].sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return (b.modified || 0) - (a.modified || 0);
        });
        setPhoneItems(sorted);
      }
    } catch (e) {
      showToast('Cannot open folder');
    } finally {
      setPhoneLoading(false);
      setPhoneRefreshing(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (currentTab === 'phone' && hasPermission && phoneItems.length === 0) {
      loadPhoneDirectory(phonePath);
    }
  }, [currentTab, hasPermission]);

  // 5. PC EXPLORER LOAD (Drives Root + Folder Listing)
  const loadPcQuickAccess = useCallback(async (isRefresh = false) => {
    if (!pairedPc) return;
    if (isRefresh) setPcRefreshing(true);
    else setPcLoading(true);
    try {
      const res = await apiFetch(
        `http://${pairedPc}/api/pc/explorer/quick-access?auth=${encodeURIComponent(pcAuthToken || '')}`,
        { headers: { 'X-Auth-Token': pcAuthToken || '' } },
        5000
      );
      if (res.ok) {
        const data = await safeJson(res);
        if (data) {
          setPcDrives(Array.isArray(data.drives) ? data.drives : []);
          setPcShortcuts(Array.isArray(data.shortcuts) ? data.shortcuts : []);
        }
      }
    } catch {
      showToast('Could not load PC drives');
    } finally {
      setPcLoading(false);
      setPcRefreshing(false);
    }
  }, [pairedPc, pcAuthToken, showToast]);

  const loadPcDirectory = useCallback(
    async (targetPath, isRefresh = false) => {
      if (!pairedPc) return;
      if (!targetPath) {
        setPcPath('');
        setPcParent('');
        setPcItems([]);
        loadPcQuickAccess(isRefresh);
        return;
      }
      if (isRefresh) setPcRefreshing(true);
      else setPcLoading(true);
      try {
        const res = await apiFetch(
          `http://${pairedPc}/api/pc/explorer/list?path=${encodeURIComponent(targetPath)}&auth=${encodeURIComponent(pcAuthToken || '')}`,
          { headers: { 'X-Auth-Token': pcAuthToken || '' } },
          6000
        );
        if (res.ok) {
          const data = await safeJson(res);
          if (data) {
            setPcPath(data.path || targetPath);
            setPcParent(data.parent || '');
            const sorted = [...(data.items || [])].sort((a, b) => {
              if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
              return (b.modified || 0) - (a.modified || 0);
            });
            setPcItems(sorted);
          }
        } else {
          showToast('Folder unavailable');
        }
      } catch {
        showToast('Failed to read PC folder');
      } finally {
        setPcLoading(false);
        setPcRefreshing(false);
      }
    },
    [pairedPc, pcAuthToken, loadPcQuickAccess, showToast]
  );

  useEffect(() => {
    if (currentTab === 'pc' && pairedPc && !pcPath && pcDrives.length === 0) {
      loadPcQuickAccess();
    }
  }, [currentTab, pairedPc]);

  // 6. CLIPBOARD SYNC
  const fetchClipboard = useCallback(async () => {
    if (!pairedPc) return;
    try {
      const res = await apiFetch(
        `http://${pairedPc}/api/clipboard`,
        { headers: { 'X-Auth-Token': pcAuthToken || '' } },
        3500
      );
      if (res.ok) {
        const data = await safeJson(res);
        if (data && data.text !== undefined && data.text !== lastSeenClipRef.current) {
          lastSeenClipRef.current = data.text;
          setClipboardText(data.text);
          setClipboardUpdatedBy(data.updatedBy || pairedName);
          if (clipboardAutoSync && data.text && FyloModule?.setClipboardText) {
            FyloModule.setClipboardText(data.text).catch(() => {});
          }
        }
      }
    } catch {}
  }, [pairedPc, pcAuthToken, pairedName, clipboardAutoSync]);

  useEffect(() => {
    if (!pairedPc || !clipboardAutoSync) return;
    fetchClipboard();
    const t = setInterval(fetchClipboard, 4000);
    return () => clearInterval(t);
  }, [pairedPc, clipboardAutoSync, fetchClipboard]);

  const pushClipboard = async (textOverride) => {
    const val = (textOverride !== undefined ? textOverride : clipboardInput).trim();
    if (!val) return showToast('Enter text to send');
    if (!pairedPc) return showToast('Connect a device first');
    try {
      lastSeenClipRef.current = val;
      const res = await apiFetch(
        `http://${pairedPc}/api/clipboard`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Auth-Token': pcAuthToken || '' },
          body: JSON.stringify({ text: val, updatedBy: phoneModelName }),
        },
        4000
      );
      if (res.ok) {
        setClipboardText(val);
        setClipboardUpdatedBy(phoneModelName);
        if (textOverride === undefined) setClipboardInput('');
        showToast('Clipboard synced');
      }
    } catch {
      showToast('Failed to send clipboard');
    }
  };

  // 7. CONNECT / PAIR / DISCONNECT
  const connectToDevice = async (rawHostPort, explicitToken = '') => {
    let hostPort = String(rawHostPort || '').trim();
    let token = explicitToken;

    if (hostPort.startsWith('{')) {
      try {
        const obj = JSON.parse(hostPort);
        hostPort = obj.host && obj.port ? `${obj.host}:${obj.port}` : obj.url || hostPort;
        token = obj.token || token;
      } catch {}
    }
    hostPort = hostPort.replace(/^https?:\/\//i, '').split('/')[0];
    if (!hostPort.includes(':')) hostPort = `${hostPort}:3000`;

    try {
      const start = Date.now();
      const res = await apiFetch(
        `http://${hostPort}/api/mobile/connect`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Auth-Token': token || '' },
          body: JSON.stringify({
            deviceId: phoneUniqueId || phoneModelName,
            deviceName: phoneModelName,
            model: phoneModelName,
            ip: deviceIp,
            port: serverPort,
            authToken: token || 'lan',
            phoneAuthToken: localAuthToken,
            readOnly: readOnlyMode,
            allowFullPhoneAccess,
          }),
        },
        5000
      );
      const data = await safeJson(res);
      if (res.ok && data) {
        const name = data.hostName || data.deviceName || 'Windows PC';
        setPairedPc(hostPort);
        setPairedName(name);
        setPcAuthToken(token || data.token || '');
        setIsPcReachable(true);
        setPcPath('');
        setPcDrives([]);
        FyloModule?.savePairedDevice?.(hostPort, name, token || data.token || '').catch(() => {});
        showToast(`Connected to ${name} (${Date.now() - start}ms)`);
      } else {
        showToast(data?.error || 'Connection rejected');
      }
    } catch {
      showToast(`Could not reach ${hostPort}`);
    }
  };

  const handleScanQr = async () => {
    if (!FyloModule?.scanQrCode) return showToast('Scanner unavailable');
    try {
      const raw = await FyloModule.scanQrCode();
      if (!raw) return;
      let target = raw;
      let token = '';
      if (raw.startsWith('http://') || raw.startsWith('https://')) {
        const urlObj = new URL(raw);
        target = `${urlObj.hostname}:${urlObj.port || 3000}`;
        token = urlObj.searchParams.get('auth') || '';
      } else if (raw.startsWith('{')) {
        const obj = JSON.parse(raw);
        target = `${obj.host || obj.ip}:${obj.port || 3000}`;
        token = obj.token || '';
      }
      await connectToDevice(target, token);
    } catch {
      showToast('Invalid QR code');
    }
  };

  const handleDisconnect = () => {
    setPairedPc(null);
    setIsPcReachable(false);
    setPcPath('');
    setPcItems([]);
    setPcDrives([]);
    setShareHubItems([]);
    FyloModule?.clearSavedPairedDevice?.().catch(() => {});
    showToast('Disconnected');
  };

  // 8. FILE & FOLDER TRANSFER HELPERS
  const uploadPathToPc = async (localPath, fileName) => {
    if (!pairedPc) {
      showToast('Connect to PC first');
      return false;
    }
    const url = `http://${pairedPc}/api/upload?name=${encodeURIComponent(fileName)}&auth=${encodeURIComponent(pcAuthToken || '')}`;
    await FyloModule.uploadFileToUrl(url, localPath, fileName);
    return true;
  };

  const handleSendFiles = async () => {
    if (!pairedPc) return setPairModalVisible(true);
    if (!FyloModule?.openNativeFilePicker) return;
    try {
      const picked = await FyloModule.openNativeFilePicker(true);
      if (!picked || picked.length === 0) return;
      setUploading(true);
      for (const f of picked) {
        setTransferBanner(`Sending ${f.name}...`);
        await uploadPathToPc(f.path, f.name);
      }
      setTransferBanner('');
      fetchShareHub();
      showToast(`Sent ${picked.length} file(s) to ${pairedName}`);
    } catch {
      setTransferBanner('');
      showToast('Failed to send file');
    } finally {
      setUploading(false);
    }
  };

  const handleSendFolder = async () => {
    if (!pairedPc) return setPairModalVisible(true);
    if (!FyloModule?.openNativeFolderPicker) return showToast('Folder picker unavailable');
    try {
      setTransferBanner('Preparing folder...');
      const zipInfo = await FyloModule.openNativeFolderPicker();
      if (!zipInfo || !zipInfo.path) {
        setTransferBanner('');
        return;
      }
      setUploading(true);
      setTransferBanner(`Sending ${zipInfo.name} (${zipInfo.fileCount || 0} files)...`);
      await uploadPathToPc(zipInfo.path, zipInfo.name);
      setTransferBanner('');
      fetchShareHub();
      showToast(`Sent folder ${zipInfo.name} to ${pairedName}`);
    } catch {
      setTransferBanner('');
      showToast('Failed to send folder');
    } finally {
      setUploading(false);
    }
  };

  const downloadFromPc = async (url, fileName) => {
    if (!FyloModule?.downloadFileFromUrl) return;
    try {
      setTransferBanner(`Downloading ${fileName}...`);
      const res = await FyloModule.downloadFileFromUrl(url, fileName);
      setTransferBanner('');
      if (res) showToast(`Saved ${fileName} to Downloads`);
    } catch {
      setTransferBanner('');
      showToast(`Failed to download ${fileName}`);
    }
  };

  // 9. OPEN / PREVIEW / BATCH ACTIONS FOR EXPLORER
  const buildPcFileUrl = (filePath, download = false) =>
    `http://${pairedPc}/api/pc/explorer/file?path=${encodeURIComponent(filePath)}&auth=${encodeURIComponent(pcAuthToken || '')}${download ? '&download=1' : ''}`;

  const handleOpenPhoneItem = async (item) => {
    if (isImageFile(item.name)) {
      const imgs = phoneItems
        .filter((x) => !x.isDir && isImageFile(x.name))
        .map((x) => ({
          ...x,
          uri: `file://${x.path}`,
          sourceMode: 'phone',
        }));
      const idx = imgs.findIndex((x) => x.path === item.path);
      setViewerItems(imgs);
      setViewerIndex(idx >= 0 ? idx : 0);
      setViewerVisible(true);
      return;
    }
    if (isVideoFile(item.name) && FyloModule?.openVideoPlayer) {
      FyloModule.openVideoPlayer(`file://${item.path}`, getMimeType(item.name)).catch(() => {});
      return;
    }
    if (FyloModule?.openFileWithChooser) {
      FyloModule.openFileWithChooser(item.path, getMimeType(item.name)).catch(() =>
        showToast('No app found to open this file')
      );
    }
  };

  const handleOpenPcItem = async (item) => {
    if (isImageFile(item.name)) {
      const imgs = pcItems
        .filter((x) => !x.isDir && isImageFile(x.name))
        .map((x) => ({
          ...x,
          uri: buildPcFileUrl(x.path, false),
          sourceMode: 'pc',
        }));
      const idx = imgs.findIndex((x) => x.path === item.path);
      setViewerItems(imgs);
      setViewerIndex(idx >= 0 ? idx : 0);
      setViewerVisible(true);
      return;
    }
    if (isVideoFile(item.name) && FyloModule?.openVideoPlayer) {
      FyloModule.openVideoPlayer(buildPcFileUrl(item.path, false), getMimeType(item.name)).catch(() => {});
      return;
    }
    // Other PC files: download directly to phone Downloads
    await downloadFromPc(buildPcFileUrl(item.path, true), item.name);
  };

  const handleQuickPhoneAction = async (item) => {
    if (!pairedPc) return setPairModalVisible(true);
    try {
      setUploading(true);
      if (item.isDir) {
        setTransferBanner(`Zipping ${item.name}...`);
        const zipInfo = await FyloModule.zipFolderToTemp(item.path);
        setTransferBanner(`Sending ${zipInfo.name}...`);
        await uploadPathToPc(zipInfo.path, zipInfo.name);
        showToast(`Sent folder ${item.name} to ${pairedName}`);
      } else {
        setTransferBanner(`Sending ${item.name}...`);
        await uploadPathToPc(item.path, item.name);
        showToast(`Sent ${item.name} to ${pairedName}`);
      }
      fetchShareHub();
    } catch {
      showToast(`Failed to send ${item.name}`);
    } finally {
      setTransferBanner('');
      setUploading(false);
    }
  };

  const handleQuickPcAction = async (item) => {
    const dlName = item.isDir ? `${item.name}.zip` : item.name;
    await downloadFromPc(buildPcFileUrl(item.path, true), dlName);
  };

  const handleBatchPhoneSend = async (list) => {
    if (!pairedPc) return setPairModalVisible(true);
    setUploading(true);
    let sent = 0;
    try {
      for (const item of list) {
        if (item.isDir) {
          setTransferBanner(`Zipping ${item.name}...`);
          const zipInfo = await FyloModule.zipFolderToTemp(item.path);
          setTransferBanner(`Sending ${zipInfo.name}...`);
          await uploadPathToPc(zipInfo.path, zipInfo.name);
        } else {
          setTransferBanner(`Sending ${item.name}...`);
          await uploadPathToPc(item.path, item.name);
        }
        sent++;
      }
      fetchShareHub();
      showToast(`Sent ${sent} item(s) to ${pairedName}`);
    } catch {
      showToast(`Sent ${sent}/${list.length} item(s)`);
    } finally {
      setTransferBanner('');
      setUploading(false);
    }
  };

  const handleBatchPcDownload = async (list) => {
    let saved = 0;
    for (const item of list) {
      const dlName = item.isDir ? `${item.name}.zip` : item.name;
      try {
        setTransferBanner(`Downloading ${dlName}...`);
        await FyloModule.downloadFileFromUrl(buildPcFileUrl(item.path, true), dlName);
        saved++;
      } catch {}
    }
    setTransferBanner('');
    showToast(`Saved ${saved} item(s) to Downloads`);
  };

  const handleBatchPhoneDelete = async (list) => {
    for (const item of list) {
      await FyloModule?.trashFile?.(item.path).catch(() => {});
    }
    loadPhoneDirectory(phonePath, true);
    showToast(`Deleted ${list.length} item(s)`);
  };

  const handleViewerDownload = async (item) => {
    setViewerDownloading(true);
    try {
      if (item.sourceMode === 'pc') {
        await downloadFromPc(buildPcFileUrl(item.path, true), item.name);
      } else {
        // Already on phone -> send to PC if paired, or notify path
        if (pairedPc) {
          await uploadPathToPc(item.path, item.name);
          fetchShareHub();
          showToast(`Sent ${item.name} to ${pairedName}`);
        } else {
          showToast(`Saved at ${item.path}`);
        }
      }
    } finally {
      setViewerDownloading(false);
    }
  };

  // 10. HARDWARE BACK BUTTON
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (viewerVisible) {
        setViewerVisible(false);
        return true;
      }
      if (pairModalVisible) {
        setPairModalVisible(false);
        return true;
      }
      if (settingsModalVisible) {
        setSettingsModalVisible(false);
        return true;
      }
      if (currentTab === 'pc' && pcPath) {
        loadPcDirectory(pcParent);
        return true;
      }
      if (currentTab === 'phone' && phonePath && phonePath !== DEFAULT_PHONE_ROOT && phoneParent) {
        loadPhoneDirectory(phoneParent);
        return true;
      }
      if (currentTab !== 'home') {
        setCurrentTab('home');
        return true;
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 1800) {
        return false;
      }
      lastBackPressRef.current = now;
      showToast('Press back again to exit Fylo');
      return true;
    });
    return () => sub.remove();
  }, [
    viewerVisible,
    pairModalVisible,
    settingsModalVisible,
    currentTab,
    pcPath,
    pcParent,
    phonePath,
    phoneParent,
    loadPcDirectory,
    loadPhoneDirectory,
    showToast,
  ]);

  // 11. RENDER
  return (
    <View style={[styles.root, { paddingTop: topInset }]}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.bg} translucent />

      {/* SUBTLE AURORA TOP GLOW */}
      <View style={styles.auroraGlow} pointerEvents="none" />

      {/* HEADER */}
      <View style={styles.topHeader}>
        <View style={styles.brandRow}>
          <View style={styles.logoBadge}>
            <Text style={styles.logoText}>F</Text>
          </View>
          <View>
            <Text style={styles.brandTitle}>fylo</Text>
            <View style={styles.statusRow}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: pairedPc && isPcReachable ? COLORS.emerald : COLORS.amber },
                ]}
              />
              <Text style={styles.statusLabel} numberOfLines={1}>
                {pairedPc
                  ? isPcReachable
                    ? pairedName
                    : `${pairedName} (Reconnecting...)`
                  : 'Not Connected'}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.headerActions}>
          <TouchableOpacity
            style={styles.headerBtn}
            onPress={() => setPairModalVisible(true)}
            activeOpacity={0.75}
          >
            <Text style={{ fontSize: 16 }}>📲</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.headerBtn}
            onPress={() => setSettingsModalVisible(true)}
            activeOpacity={0.75}
          >
            <Text style={{ fontSize: 16 }}>⚙️</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* ACTIVE TRANSFER PROGRESS BANNER */}
      {!!transferBanner && (
        <View style={styles.transferBanner}>
          <ActivityIndicator size="small" color={COLORS.cyan} />
          <Text style={styles.transferText} numberOfLines={1}>
            {transferBanner}
          </Text>
          <TouchableOpacity onPress={() => setTransferBanner('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={{ color: COLORS.textMuted, fontSize: 13, fontWeight: '800' }}>✕</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* MAIN CONTENT */}
      <View style={{ flex: 1 }}>
        {currentTab === 'home' && (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: 16, paddingBottom: 32 }}
            refreshControl={
              <RefreshControl
                refreshing={false}
                onRefresh={() => {
                  fetchShareHub();
                  if (pairedPc) loadPcQuickAccess();
                }}
                tintColor={COLORS.cyan}
              />
            }
          >
            {/* HERO CONNECTION CARD */}
            {pairedPc ? (
              <View style={styles.heroCard}>
                <View style={styles.heroTop}>
                  <View style={styles.heroIcon}>
                    <Text style={{ fontSize: 24 }}>💻</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.heroTitle}>{pairedName}</Text>
                    <Text style={styles.heroSub}>
                      {pairedPc} • {isPcReachable ? 'Online on LAN' : 'Checking...'}
                    </Text>
                  </View>
                  <TouchableOpacity style={styles.disconnectPill} onPress={handleDisconnect}>
                    <Text style={styles.disconnectText}>Unlink</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.heroBtnRow}>
                  <TouchableOpacity
                    style={[styles.heroAction, { backgroundColor: COLORS.primary }]}
                    onPress={() => setCurrentTab('pc')}
                  >
                    <Text style={styles.heroActionText}>💾 Browse PC Drives</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.heroAction, { backgroundColor: COLORS.bgElevated, borderWidth: 1, borderColor: COLORS.border }]}
                    onPress={() => setPairModalVisible(true)}
                  >
                    <Text style={styles.heroActionText}>📡 Hotspot QR</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.heroCard}>
                <Text style={styles.heroTitle}>Wireless LAN & Hotspot Beam</Text>
                <Text style={[styles.heroSub, { marginTop: 4, marginBottom: 14 }]}>
                  Pair with your Windows PC or another phone over Wi-Fi / Hotspot. Fast, zero-cloud, simple.
                </Text>
                <View style={styles.heroBtnRow}>
                  <TouchableOpacity
                    style={[styles.heroAction, { backgroundColor: COLORS.cyan }]}
                    onPress={handleScanQr}
                  >
                    <Text style={[styles.heroActionText, { color: '#0B0F19' }]}>📷 Scan QR</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.heroAction, { backgroundColor: COLORS.primary }]}
                    onPress={() => setPairModalVisible(true)}
                  >
                    <Text style={styles.heroActionText}>🔗 Manual / Hotspot</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* 2x2 QUICK ACCESS GRID */}
            <View style={styles.quickGrid}>
              <TouchableOpacity
                style={[styles.tile, { borderColor: 'rgba(99,102,241,0.35)' }]}
                onPress={() => setCurrentTab('phone')}
                activeOpacity={0.8}
              >
                <Text style={styles.tileIcon}>📱</Text>
                <Text style={styles.tileTitle}>Phone Files</Text>
                <Text style={styles.tileSub}>Browse & Send</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.tile, { borderColor: 'rgba(34,211,238,0.35)' }]}
                onPress={() => setCurrentTab('pc')}
                activeOpacity={0.8}
              >
                <Text style={styles.tileIcon}>💾</Text>
                <Text style={styles.tileTitle}>PC Drives</Text>
                <Text style={styles.tileSub}>C:, D: & Folders</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.tile, { borderColor: 'rgba(167,139,250,0.35)' }]}
                onPress={() => setCurrentTab('clipboard')}
                activeOpacity={0.8}
              >
                <Text style={styles.tileIcon}>📋</Text>
                <Text style={styles.tileTitle}>Clipboard</Text>
                <Text style={styles.tileSub}>Live Text Sync</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.tile, { borderColor: 'rgba(52,211,153,0.35)' }]}
                onPress={() => setPairModalVisible(true)}
                activeOpacity={0.8}
              >
                <Text style={styles.tileIcon}>🔥</Text>
                <Text style={styles.tileTitle}>Hotspot P2P</Text>
                <Text style={styles.tileSub}>Phone ↔ Phone QR</Text>
              </TouchableOpacity>
            </View>

            {/* TWO-WAY SHAREHUB */}
            <ShareHubSection
              paired={!!pairedPc}
              items={shareHubItems}
              uploading={uploading}
              onSendFiles={handleSendFiles}
              onSendFolder={handleSendFolder}
              onRefresh={fetchShareHub}
              onDownloadItem={(item) => {
                const url = `http://${pairedPc}${item.downloadUrl || `/api/download/${item.id}`}?auth=${encodeURIComponent(pcAuthToken || '')}`;
                const dlName = item.type === 'folder' && !item.name.endsWith('.zip') ? `${item.name}.zip` : item.name;
                downloadFromPc(url, dlName);
              }}
              onRemoveItem={async (id) => {
                try {
                  await apiFetch(`http://${pairedPc}/api/files/${id}?auth=${encodeURIComponent(pcAuthToken || '')}`, {
                    method: 'DELETE',
                  });
                  fetchShareHub();
                } catch {}
              }}
            />
          </ScrollView>
        )}

        {currentTab === 'phone' && (
          <FileExplorer
            mode="phone"
            hasPermission={hasPermission}
            onRequestPermission={() => FyloModule?.requestStoragePermission?.()}
            currentPath={phonePath}
            parentPath={phoneParent}
            items={phoneItems}
            loading={phoneLoading}
            refreshing={phoneRefreshing}
            onRefresh={() => loadPhoneDirectory(phonePath, true)}
            onNavigate={(p) => loadPhoneDirectory(p)}
            onGoBack={() => {
              if (phonePath !== DEFAULT_PHONE_ROOT && phoneParent) {
                loadPhoneDirectory(phoneParent);
              }
            }}
            onOpenItem={handleOpenPhoneItem}
            onQuickActionItem={handleQuickPhoneAction}
            onBatchAction={handleBatchPhoneSend}
            onBatchDelete={handleBatchPhoneDelete}
          />
        )}

        {currentTab === 'pc' && (
          <FileExplorer
            mode="pc"
            paired={!!pairedPc}
            onOpenPair={() => setPairModalVisible(true)}
            currentPath={pcPath}
            parentPath={pcParent}
            items={pcItems}
            drives={pcDrives}
            shortcuts={pcShortcuts}
            loading={pcLoading}
            refreshing={pcRefreshing}
            onRefresh={() => (pcPath ? loadPcDirectory(pcPath, true) : loadPcQuickAccess(true))}
            onNavigate={(p) => loadPcDirectory(p)}
            onGoBack={() => loadPcDirectory(pcParent)}
            onGoDrivesRoot={() => loadPcDirectory('')}
            onOpenItem={handleOpenPcItem}
            onQuickActionItem={handleQuickPcAction}
            onBatchAction={handleBatchPcDownload}
          />
        )}

        {currentTab === 'clipboard' && (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 32 }}>
            <View style={styles.clipCard}>
              <View style={styles.clipHeader}>
                <Text style={styles.clipTitle}>📋 Live Shared Clipboard</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ color: COLORS.textMuted, fontSize: 12 }}>Auto-Sync</Text>
                  <Switch
                    value={clipboardAutoSync}
                    onValueChange={setClipboardAutoSync}
                    trackColor={{ false: COLORS.bg, true: COLORS.primary }}
                    thumbColor="#FFF"
                  />
                </View>
              </View>

              <Text style={styles.clipMeta}>
                {clipboardUpdatedBy ? `Last updated by ${clipboardUpdatedBy}` : 'Synced across Phone & PC'}
              </Text>

              <View style={styles.clipDisplay}>
                <Text style={styles.clipDisplayText} selectable>
                  {clipboardText || 'Shared clipboard is empty.'}
                </Text>
              </View>

              <View style={styles.clipBtnRow}>
                <TouchableOpacity
                  style={[styles.clipBtn, { backgroundColor: COLORS.cyan }]}
                  onPress={async () => {
                    if (!clipboardText) return showToast('Nothing to copy');
                    await FyloModule?.setClipboardText?.(clipboardText);
                    showToast('Copied to Phone Clipboard');
                  }}
                >
                  <Text style={[styles.clipBtnText, { color: '#0B0F19' }]}>📋 Copy to Phone</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.clipBtn, { backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border }]}
                  onPress={fetchClipboard}
                >
                  <Text style={styles.clipBtnText}>↻ Refresh</Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={[styles.clipCard, { marginTop: 14 }]}>
              <Text style={styles.clipTitle}>Send Text to PC</Text>
              <TextInput
                style={styles.clipInput}
                value={clipboardInput}
                onChangeText={setClipboardInput}
                placeholder="Type or paste text, links, or notes..."
                placeholderTextColor={COLORS.textDim}
                multiline
              />
              <View style={styles.clipBtnRow}>
                <TouchableOpacity
                  style={[styles.clipBtn, { backgroundColor: COLORS.primary }]}
                  onPress={() => pushClipboard()}
                >
                  <Text style={styles.clipBtnText}>⚡ Push to PC</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.clipBtn, { backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border }]}
                  onPress={async () => {
                    const txt = await FyloModule?.getClipboardText?.();
                    if (txt) await pushClipboard(txt);
                    else showToast('Phone clipboard is empty');
                  }}
                >
                  <Text style={styles.clipBtnText}>📥 Paste & Send</Text>
                </TouchableOpacity>
              </View>
            </View>
          </ScrollView>
        )}
      </View>

      {/* BOTTOM NAVIGATION BAR (RESPECTS ANDROID SYSTEM NAV INSET) */}
      <View style={[styles.bottomNav, { paddingBottom: bottomInset }]}>
        {[
          { key: 'home', icon: '🏠', label: 'Home' },
          { key: 'phone', icon: '📱', label: 'Phone' },
          { key: 'pc', icon: '💻', label: 'PC' },
          { key: 'clipboard', icon: '📋', label: 'Clipboard' },
        ].map((t) => {
          const active = currentTab === t.key;
          return (
            <TouchableOpacity
              key={t.key}
              style={styles.navTab}
              onPress={() => setCurrentTab(t.key)}
              activeOpacity={0.75}
            >
              <View style={[styles.navPill, active && styles.navPillActive]}>
                <Text style={{ fontSize: 18 }}>{t.icon}</Text>
              </View>
              <Text style={[styles.navLabel, active && styles.navLabelActive]}>{t.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* SWIPABLE & TAPPABLE TOAST */}
      {!!toastMsg && (
        <View
          {...toastPan.panHandlers}
          style={[styles.toast, { bottom: bottomInset + 76 }]}
        >
          <TouchableOpacity
            onPress={() => {
              if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
              setToastMsg('');
            }}
            activeOpacity={0.85}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
          >
            <Text style={styles.toastText}>{toastMsg}</Text>
            <Text style={{ color: COLORS.textMuted, fontSize: 12, fontWeight: '800' }}>✕</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* MEDIA VIEWER MODAL */}
      <MediaViewerModal
        visible={viewerVisible}
        items={viewerItems}
        currentIndex={viewerIndex}
        onChangeIndex={setViewerIndex}
        onClose={() => setViewerVisible(false)}
        onDownload={handleViewerDownload}
        onShareOrOpen={(it) => {
          if (it.sourceMode === 'phone' && FyloModule?.openFileWithChooser) {
            FyloModule.openFileWithChooser(it.path, getMimeType(it.name)).catch(() => {});
          } else {
            handleViewerDownload(it);
          }
        }}
        downloading={viewerDownloading}
        topInset={topInset}
        bottomInset={bottomInset}
      />

      {/* PAIR / HOTSPOT MODAL */}
      <PairModal
        visible={pairModalVisible}
        onClose={() => setPairModalVisible(false)}
        onScanQr={handleScanQr}
        onConnectIp={connectToDevice}
        discoveredDevices={discoveredDevices}
        serverRunning={serverRunning}
        deviceIp={deviceIp}
        serverPort={serverPort}
        authToken={localAuthToken}
        phoneName={phoneModelName}
        onStartServer={() => FyloModule?.startServer?.(serverPort, readOnlyMode, localAuthToken)}
        onOpenHotspot={() => FyloModule?.openHotspotSettings?.()}
      />

      {/* SETTINGS MODAL */}
      <Modal
        visible={settingsModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setSettingsModalVisible(false)}
      >
        <TouchableWithoutFeedback onPress={() => setSettingsModalVisible(false)}>
          <View style={styles.modalBackdrop}>
            <TouchableWithoutFeedback>
              <View style={styles.settingsSheet}>
                <View {...settingsPan.panHandlers} style={{ alignItems: 'center', paddingBottom: 8 }}>
                  <View style={{ width: 42, height: 4, borderRadius: 2, backgroundColor: COLORS.textDim, marginBottom: 8 }} />
                </View>
                <View style={styles.settingsHeader}>
              <Text style={styles.settingsTitle}>Settings</Text>
              <TouchableOpacity
                style={styles.closeBtn}
                onPress={() => setSettingsModalVisible(false)}
              >
                <Text style={{ color: COLORS.textMuted, fontWeight: '700' }}>✕</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.settingRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.settingName}>Mobile Server</Text>
                <Text style={styles.settingSub}>
                  {serverRunning ? `Active on ${deviceIp || 'LAN'}:${serverPort}` : 'Stopped'}
                </Text>
              </View>
              <Switch
                value={serverRunning}
                onValueChange={async (val) => {
                  if (val) {
                    await FyloModule?.startServer?.(serverPort, readOnlyMode, localAuthToken);
                    setServerRunning(true);
                  } else {
                    await FyloModule?.stopServer?.();
                    setServerRunning(false);
                  }
                }}
                trackColor={{ false: COLORS.bg, true: COLORS.emerald }}
                thumbColor="#FFF"
              />
            </View>

            <View style={styles.settingRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.settingName}>Safe Mode (Read-Only)</Text>
                <Text style={styles.settingSub}>Block remote edits/deletes on phone files</Text>
              </View>
              <Switch
                value={readOnlyMode}
                onValueChange={(val) => {
                  setReadOnlyMode(val);
                  FyloModule?.setReadOnly?.(val).catch(() => {});
                }}
                trackColor={{ false: COLORS.bg, true: COLORS.primary }}
                thumbColor="#FFF"
              />
            </View>

            <View style={styles.settingRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.settingName}>Share Full Phone Storage</Text>
                <Text style={styles.settingSub}>Allow paired PC to browse phone folders</Text>
              </View>
              <Switch
                value={allowFullPhoneAccess}
                onValueChange={(val) => {
                  setAllowFullPhoneAccess(val);
                  FyloModule?.setAllowFullPhoneAccess?.(val).catch(() => {});
                }}
                trackColor={{ false: COLORS.bg, true: COLORS.cyan }}
                thumbColor="#FFF"
              />
            </View>

            <TouchableOpacity
              style={styles.settingsBtn}
              onPress={() => FyloModule?.openHotspotSettings?.()}
            >
              <Text style={styles.settingsBtnText}>🔥 Open Android Hotspot Settings</Text>
            </TouchableOpacity>

            <Text style={styles.versionFoot}>Fylo Mobile v4.6.0 • Fast LAN & Hotspot</Text>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  auroraGlow: {
    position: 'absolute',
    top: -120,
    left: -60,
    right: -60,
    height: 280,
    borderRadius: 200,
    backgroundColor: 'rgba(99, 102, 241, 0.14)',
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 11, flex: 1 },
  logoBadge: {
    width: 38,
    height: 38,
    borderRadius: RADII.md,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoText: { color: '#FFF', fontSize: 20, fontWeight: '900' },
  brandTitle: { color: COLORS.text, fontSize: 18, fontWeight: '900', letterSpacing: -0.3 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 1 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusLabel: { color: COLORS.textMuted, fontSize: 12, fontWeight: '600', maxWidth: 190 },
  headerActions: { flexDirection: 'row', gap: 8 },
  headerBtn: {
    width: 38,
    height: 38,
    borderRadius: RADII.md,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transferBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderBright,
  },
  transferText: { color: COLORS.cyan, fontSize: 12, fontWeight: '700', flex: 1 },
  heroCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADII.xl,
    padding: 18,
    borderWidth: 1,
    borderColor: COLORS.borderBright,
    marginBottom: 14,
  },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  heroIcon: {
    width: 46,
    height: 46,
    borderRadius: RADII.lg,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: { color: COLORS.text, fontSize: 17, fontWeight: '800' },
  heroSub: { color: COLORS.textMuted, fontSize: 12, marginTop: 2, lineHeight: 17 },
  disconnectPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: RADII.full,
    backgroundColor: COLORS.coralSoft,
  },
  disconnectText: { color: COLORS.coral, fontSize: 12, fontWeight: '800' },
  heroBtnRow: { flexDirection: 'row', gap: 10 },
  heroAction: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroActionText: { color: '#FFF', fontSize: 13, fontWeight: '800' },
  quickGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  tile: {
    width: '48.4%',
    backgroundColor: COLORS.card,
    borderRadius: RADII.lg,
    padding: 15,
    borderWidth: 1,
  },
  tileIcon: { fontSize: 24, marginBottom: 8 },
  tileTitle: { color: COLORS.text, fontSize: 14, fontWeight: '800' },
  tileSub: { color: COLORS.textMuted, fontSize: 11, marginTop: 2 },
  bottomNav: {
    flexDirection: 'row',
    backgroundColor: COLORS.bgElevated,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 8,
  },
  navTab: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  navPill: {
    paddingHorizontal: 16,
    paddingVertical: 4,
    borderRadius: RADII.full,
    marginBottom: 2,
  },
  navPillActive: {
    backgroundColor: COLORS.primarySoft,
  },
  navLabel: { color: COLORS.textDim, fontSize: 11, fontWeight: '700' },
  navLabelActive: { color: COLORS.cyan, fontWeight: '800' },
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    backgroundColor: COLORS.bgElevated,
    borderWidth: 1,
    borderColor: COLORS.borderBright,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: RADII.full,
    elevation: 12,
  },
  toastText: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
  clipCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADII.xl,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  clipHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  clipTitle: { color: COLORS.text, fontSize: 15, fontWeight: '800' },
  clipMeta: { color: COLORS.textMuted, fontSize: 12, marginTop: 4, marginBottom: 12 },
  clipDisplay: {
    backgroundColor: COLORS.bg,
    borderRadius: RADII.md,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    minHeight: 90,
    marginBottom: 12,
  },
  clipDisplayText: { color: COLORS.text, fontSize: 13, lineHeight: 20 },
  clipInput: {
    backgroundColor: COLORS.bg,
    borderRadius: RADII.md,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    color: COLORS.text,
    fontSize: 13,
    minHeight: 95,
    textAlignVertical: 'top',
    marginTop: 10,
    marginBottom: 12,
  },
  clipBtnRow: { flexDirection: 'row', gap: 10 },
  clipBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clipBtnText: { color: '#FFF', fontSize: 13, fontWeight: '800' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5,7,13,0.8)',
    justifyContent: 'flex-end',
  },
  settingsSheet: {
    backgroundColor: COLORS.bgElevated,
    borderTopLeftRadius: RADII.xl,
    borderTopRightRadius: RADII.xl,
    padding: 20,
    paddingBottom: 30,
    borderTopWidth: 1,
    borderColor: COLORS.border,
  },
  settingsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  settingsTitle: { color: COLORS.text, fontSize: 18, fontWeight: '800' },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: RADII.full,
    backgroundColor: COLORS.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.card,
    borderRadius: RADII.md,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 12,
  },
  settingName: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  settingSub: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  settingsBtn: {
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.borderBright,
    borderRadius: RADII.md,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 6,
  },
  settingsBtnText: { color: COLORS.text, fontSize: 13, fontWeight: '800' },
  versionFoot: {
    color: COLORS.textDim,
    fontSize: 11,
    textAlign: 'center',
    marginTop: 16,
  },
});
