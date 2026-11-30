package com.fylo.mobile;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.StatFs;
import android.provider.Settings;
import android.util.Log;
import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.media.ThumbnailUtils;
import android.provider.MediaStore;
import java.util.Map;
import java.util.HashMap;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import android.os.StrictMode;
import android.content.ActivityNotFoundException;
import android.database.Cursor;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import android.media.MediaScannerConnection;
import android.webkit.MimeTypeMap;
import android.webkit.WebView;
import android.webkit.WebSettings;
import android.webkit.WebChromeClient;
import android.webkit.PermissionRequest;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.os.Handler;
import android.os.Looper;
import com.facebook.react.bridge.ActivityEventListener;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableArray;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import com.google.zxing.integration.android.IntentIntegrator;
import com.google.zxing.integration.android.IntentResult;
import com.journeyapps.barcodescanner.CaptureActivity;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.common.BitMatrix;
import android.graphics.Color;
import java.io.ByteArrayOutputStream;
import android.util.Base64;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import android.net.wifi.WifiManager;
import android.os.PowerManager;

public class FyloServerModule extends ReactContextBaseJavaModule implements ActivityEventListener {
    private static final String TAG = "FyloServerModule";
    private static volatile FyloServerModule sInstance;
    private static final List<WritableMap> sPendingSharedFiles = Collections.synchronizedList(new ArrayList<>());
    private final ReactApplicationContext reactContext;
    private SafePromise mScanPromise;

    private static final int UDP_DISCOVERY_PORT = 41234;
    private DatagramSocket mDiscoverySocket;
    private Thread mDiscoveryThread;
    private volatile boolean mIsDiscovering = false;
    private WifiManager.MulticastLock mMulticastLock;

    /**
     * Safe wrapper around React Native Promise to guarantee resolve() or reject()
     * is called at most once, preventing bridge crashes.
     */
    private static class SafePromise {
        private final Promise promise;
        private final AtomicBoolean resolved = new AtomicBoolean(false);

        public SafePromise(Promise promise) {
            this.promise = promise;
        }

        public void resolve(Object value) {
            if (promise != null && resolved.compareAndSet(false, true)) {
                try {
                    promise.resolve(value);
                } catch (Throwable t) {
                    Log.w(TAG, "SafePromise resolve error: " + t.getMessage());
                }
            }
        }

        public void reject(String code, String message) {
            if (promise != null && resolved.compareAndSet(false, true)) {
                try {
                    promise.reject(code, message != null ? message : "Unknown error");
                } catch (Throwable t) {
                    Log.w(TAG, "SafePromise reject error: " + t.getMessage());
                }
            }
        }
    }

    public FyloServerModule(ReactApplicationContext reactContext) {
        super(reactContext);
        this.reactContext = reactContext;
        this.reactContext.addActivityEventListener(this);
        sInstance = this;
    }

    /**
     * Safely emits events to React Native JS from native Java threads/services.
     */
    public static void emitToJs(String eventName, Object data) {
        try {
            FyloServerModule instance = sInstance;
            if (instance != null && instance.reactContext != null && instance.reactContext.hasActiveReactInstance()) {
                instance.reactContext
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                    .emit(eventName, data);
            }
        } catch (Throwable t) {
            Log.w(TAG, "emitToJs error for event " + eventName + ": " + t.getMessage());
        }
    }

    @NonNull
    @Override
    public String getName() {
        return "FyloModule";
    }

    @ReactMethod
    public void startServer(int port, boolean readOnly, String authToken, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            boolean allowFull = prefs.getBoolean("allow_full_phone_access", true);

            Intent intent = new Intent(reactContext, FyloForegroundService.class);
            intent.putExtra("port", port > 0 ? port : 8080);
            intent.putExtra("readOnly", readOnly);
            intent.putExtra("allowFullPhoneAccess", allowFull);
            if (authToken != null && !authToken.trim().isEmpty()) {
                intent.putExtra("authToken", authToken.trim());
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                reactContext.startForegroundService(intent);
            } else {
                reactContext.startService(intent);
            }
            safePromise.resolve(true);
        } catch (Throwable e) {
            Log.e(TAG, "startServer error: " + e.getMessage(), e);
            safePromise.reject("START_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void setAuthToken(String authToken, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            FyloHttpServer server = FyloForegroundService.getHttpServer();
            if (server != null) {
                server.setAuthToken(authToken != null ? authToken.trim() : null);
            }
            safePromise.resolve(true);
        } catch (Throwable e) {
            Log.e(TAG, "setAuthToken error: " + e.getMessage(), e);
            safePromise.reject("CONFIG_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void stopServer(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            Intent intent = new Intent(reactContext, FyloForegroundService.class);
            reactContext.stopService(intent);
            safePromise.resolve(true);
        } catch (Throwable e) {
            Log.e(TAG, "stopServer error: " + e.getMessage(), e);
            safePromise.reject("STOP_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void setReadOnly(boolean readOnly, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            FyloHttpServer server = FyloForegroundService.getHttpServer();
            if (server != null) {
                server.setReadOnly(readOnly);
            }
            safePromise.resolve(true);
        } catch (Throwable e) {
            Log.e(TAG, "setReadOnly error: " + e.getMessage(), e);
            safePromise.reject("CONFIG_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void setAllowFullPhoneAccess(boolean allow, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            prefs.edit().putBoolean("allow_full_phone_access", allow).apply();
            FyloHttpServer server = FyloForegroundService.getHttpServer();
            if (server != null) {
                server.setAllowFullPhoneAccess(allow);
            }
            safePromise.resolve(true);
        } catch (Throwable e) {
            Log.e(TAG, "setAllowFullPhoneAccess error: " + e.getMessage(), e);
            safePromise.reject("CONFIG_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void getAllowFullPhoneAccess(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            if (!prefs.contains("allow_full_phone_access")) {
                safePromise.resolve(null);
            } else {
                safePromise.resolve(prefs.getBoolean("allow_full_phone_access", true));
            }
        } catch (Throwable e) {
            Log.e(TAG, "getAllowFullPhoneAccess error: " + e.getMessage(), e);
            safePromise.reject("CONFIG_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void setSetting(String key, String value, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            if (value == null) {
                prefs.edit().remove(key).apply();
            } else {
                prefs.edit().putString(key, value).apply();
            }
            safePromise.resolve(true);
        } catch (Throwable e) {
            safePromise.reject("PREF_ERROR", e.getMessage());
        }
    }

    @ReactMethod
    public void getSetting(String key, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            if (!prefs.contains(key)) {
                safePromise.resolve(null);
            } else {
                safePromise.resolve(prefs.getString(key, null));
            }
        } catch (Throwable e) {
            safePromise.reject("PREF_ERROR", e.getMessage());
        }
    }

    @ReactMethod
    public void removeSetting(String key, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            prefs.edit().remove(key).apply();
            safePromise.resolve(true);
        } catch (Throwable e) {
            safePromise.reject("PREF_ERROR", e.getMessage());
        }
    }

    @ReactMethod
    public void getClipboardText(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            reactContext.runOnUiQueueThread(() -> {
                try {
                    ClipboardManager cm = (ClipboardManager) reactContext.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip().getItemCount() > 0) {
                        CharSequence text = cm.getPrimaryClip().getItemAt(0).getText();
                        safePromise.resolve(text != null ? text.toString() : "");
                    } else {
                        safePromise.resolve("");
                    }
                } catch (Throwable e) {
                    safePromise.resolve("");
                }
            });
        } catch (Throwable e) {
            safePromise.resolve("");
        }
    }

    @ReactMethod
    public void setClipboardText(String text, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            reactContext.runOnUiQueueThread(() -> {
                try {
                    ClipboardManager cm = (ClipboardManager) reactContext.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) {
                        ClipData clip = ClipData.newPlainText("fylo", text != null ? text : "");
                        cm.setPrimaryClip(clip);
                    }
                    safePromise.resolve(true);
                } catch (Throwable e) {
                    safePromise.reject("CLIP_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
                }
            });
        } catch (Throwable e) {
            safePromise.reject("CLIP_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void savePairedDevice(String hostPort, String hostName, String authToken, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            SharedPreferences.Editor editor = prefs.edit();
            editor.putString("paired_pc", hostPort != null ? hostPort.trim() : "");
            editor.putString("pc_hostname", hostName != null ? hostName.trim() : "");
            editor.putString("pc_token", authToken != null ? authToken.trim() : "");
            editor.apply();
            safePromise.resolve(true);
        } catch (Throwable e) {
            Log.e(TAG, "savePairedDevice error: " + e.getMessage(), e);
            safePromise.reject("PREF_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void setDeviceId(String id, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            prefs.edit().putString("device_id", id != null ? id.trim() : "").apply();
            safePromise.resolve(true);
        } catch (Throwable e) {
            safePromise.reject("PREF_ERROR", e.getMessage());
        }
    }

    @ReactMethod
    public void getSavedPairedDevice(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            WritableMap map = Arguments.createMap();
            map.putString("paired_pc", prefs.getString("paired_pc", ""));
            map.putString("pc_hostname", prefs.getString("pc_hostname", ""));
            map.putString("pc_token", prefs.getString("pc_token", ""));
            safePromise.resolve(map);
        } catch (Throwable e) {
            Log.e(TAG, "getSavedPairedDevice error: " + e.getMessage(), e);
            safePromise.reject("PREF_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void clearSavedPairedDevice(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
            prefs.edit().clear().apply();
            safePromise.resolve(true);
        } catch (Throwable e) {
            Log.e(TAG, "clearSavedPairedDevice error: " + e.getMessage(), e);
            safePromise.reject("PREF_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void getServerInfo(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            WritableMap map = Arguments.createMap();
            FyloHttpServer server = FyloForegroundService.getHttpServer();
            map.putBoolean("running", server != null);
            map.putString("ip", getDeviceIpAddress());
            map.putInt("port", 8080);
            map.putBoolean("hasStoragePermission", checkStoragePermission());

            // Friendly device name and model
            String brand = Build.MANUFACTURER != null ? Build.MANUFACTURER : "";
            String model = Build.MODEL != null ? Build.MODEL : "Android";
            String deviceName = (!brand.isEmpty() && !model.toLowerCase().contains(brand.toLowerCase()))
                ? (brand.substring(0, 1).toUpperCase() + brand.substring(1) + " " + model)
                : model;
            map.putString("deviceName", deviceName);
            map.putString("model", model);

            // Battery percentage query
            int batteryPct = -1;
            try {
                IntentFilter ifilter = new IntentFilter(Intent.ACTION_BATTERY_CHANGED);
                Intent batteryStatus = reactContext.registerReceiver(null, ifilter);
                if (batteryStatus != null) {
                    int level = batteryStatus.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                    int scale = batteryStatus.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
                    if (level >= 0 && scale > 0) {
                        batteryPct = Math.round((level / (float) scale) * 100);
                    }
                }
            } catch (Throwable ignored) {}
            map.putInt("battery", batteryPct);

            long totalGB = 0;
            long freeGB = 0;
            long totalBytes = 0;
            long freeBytes = 0;
            try {
                File path = Environment.getExternalStorageDirectory();
                if (path != null && path.exists()) {
                    StatFs stat = new StatFs(path.getPath());
                    long blockSize = stat.getBlockSizeLong();
                    totalBytes = stat.getBlockCountLong() * blockSize;
                    freeBytes = stat.getAvailableBlocksLong() * blockSize;
                    totalGB = totalBytes / (1024 * 1024 * 1024);
                    freeGB = freeBytes / (1024 * 1024 * 1024);
                }
            } catch (Throwable ignored) {}

            WritableMap storageMap = Arguments.createMap();
            storageMap.putString("totalGB", totalGB > 0 ? (totalGB + " GB") : "--");
            storageMap.putString("freeGB", freeGB > 0 ? (freeGB + " GB") : "--");
            storageMap.putDouble("totalBytes", (double) totalBytes);
            storageMap.putDouble("freeBytes", (double) freeBytes);
            map.putMap("storage", storageMap);

            safePromise.resolve(map);
        } catch (Throwable e) {
            Log.e(TAG, "getServerInfo error: " + e.getMessage(), e);
            safePromise.reject("INFO_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void openHotspotSettings() {
        try {
            Context ctx = getCurrentActivity() != null ? getCurrentActivity() : reactContext;

            // Try TetherSettings directly
            try {
                Intent intent = new Intent();
                intent.setClassName("com.android.settings", "com.android.settings.TetherSettings");
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                return;
            } catch (Throwable ignored) {}

            // Try standard Tether settings action
            try {
                Intent intent = new Intent("android.intent.action.TETHER_SETTINGS");
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                return;
            } catch (Throwable ignored) {}

            // Try wireless settings
            try {
                Intent intent = new Intent(Settings.ACTION_WIRELESS_SETTINGS);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                return;
            } catch (Throwable ignored) {}

            // Fallback to general settings
            Intent intent = new Intent(Settings.ACTION_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        } catch (Throwable e) {
            Log.e(TAG, "openHotspotSettings error: " + e.getMessage(), e);
        }
    }

    @ReactMethod
    public void getNetworkDetails(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            String ip = getDeviceIpAddress();
            boolean isHotspot = false;

            if (ip != null && (ip.startsWith("192.168.43.") || ip.startsWith("192.168.49.") || ip.startsWith("192.168.50."))) {
                isHotspot = true;
            } else {
                try {
                    List<NetworkInterface> interfaces = Collections.list(NetworkInterface.getNetworkInterfaces());
                    for (NetworkInterface intf : interfaces) {
                        if (intf == null || !intf.isUp() || intf.isLoopback()) continue;
                        String name = intf.getName().toLowerCase();
                        if (name.contains("ap") || name.contains("swlan") || name.contains("softap") || name.contains("tether")) {
                            List<InetAddress> addrs = Collections.list(intf.getInetAddresses());
                            for (InetAddress addr : addrs) {
                                if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                                    isHotspot = true;
                                    break;
                                }
                            }
                        }
                        if (isHotspot) break;
                    }
                } catch (Throwable ignored) {}
            }

            WritableMap map = Arguments.createMap();
            map.putString("ip", ip != null ? ip : "127.0.0.1");
            map.putInt("port", 8080);
            map.putBoolean("isHotspot", isHotspot);
            safePromise.resolve(map);
        } catch (Throwable e) {
            Log.e(TAG, "getNetworkDetails error: " + e.getMessage(), e);
            safePromise.reject("NET_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void listDirectory(String targetPath, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            if (targetPath == null || targetPath.trim().isEmpty() ||
                "undefined".equalsIgnoreCase(targetPath.trim()) || "null".equalsIgnoreCase(targetPath.trim())) {
                File ext = Environment.getExternalStorageDirectory();
                targetPath = ext != null ? ext.getAbsolutePath() : "/storage/emulated/0";
            }

            File folder = new File(targetPath);
            if (!folder.exists() || !folder.isDirectory()) {
                // Intelligent fallback for common Android folder variations across OEMs
                if (targetPath.endsWith("/DCIM/Camera") && new File("/storage/emulated/0/DCIM").isDirectory()) {
                    folder = new File("/storage/emulated/0/DCIM");
                } else if (targetPath.endsWith("/Download") && new File("/storage/emulated/0/Downloads").isDirectory()) {
                    folder = new File("/storage/emulated/0/Downloads");
                } else if (targetPath.endsWith("/Downloads") && new File("/storage/emulated/0/Download").isDirectory()) {
                    folder = new File("/storage/emulated/0/Download");
                } else if (targetPath.endsWith("/Movies") && new File("/storage/emulated/0/Video").isDirectory()) {
                    folder = new File("/storage/emulated/0/Video");
                } else if (targetPath.endsWith("/Documents") && new File("/storage/emulated/0/Document").isDirectory()) {
                    folder = new File("/storage/emulated/0/Document");
                }
            }

            if (!folder.exists() || !folder.isDirectory()) {
                safePromise.reject("NOT_FOUND", "Folder not found or is not a directory");
                return;
            }

            File[] files = null;
            try {
                files = folder.listFiles();
            } catch (SecurityException se) {
                safePromise.reject("PERMISSION_DENIED", "Access to folder denied by security policy");
                return;
            }

            WritableArray items = Arguments.createArray();
            if (files != null) {
                Arrays.sort(files, (a, b) -> {
                    if (a == null && b == null) return 0;
                    if (a == null) return 1;
                    if (b == null) return -1;
                    boolean aDir = false;
                    boolean bDir = false;
                    try { aDir = a.isDirectory(); } catch (Exception ignored) {}
                    try { bDir = b.isDirectory(); } catch (Exception ignored) {}
                    if (aDir != bDir) {
                        return aDir ? -1 : 1;
                    }
                    String aName = a.getName() != null ? a.getName() : "";
                    String bName = b.getName() != null ? b.getName() : "";
                    return aName.compareToIgnoreCase(bName);
                });

                for (File f : files) {
                    if (f == null) continue;
                    String fName = f.getName();
                    if (fName == null || fName.startsWith(".")) continue;

                    WritableMap item = Arguments.createMap();
                    item.putString("name", fName);
                    item.putString("path", f.getAbsolutePath());

                    boolean isDir = false;
                    try { isDir = f.isDirectory(); } catch (Exception ignored) {}
                    item.putBoolean("isDir", isDir);
                    item.putDouble("size", isDir ? 0 : (double) f.length());
                    item.putDouble("modified", (double) f.lastModified());
                    item.putDouble("mtime", (double) f.lastModified());

                    String ext = "";
                    int dotIdx = fName.lastIndexOf('.');
                    if (dotIdx > 0 && dotIdx < fName.length() - 1) {
                        ext = fName.substring(dotIdx + 1).toLowerCase();
                    }
                    item.putString("ext", ext);
                    items.pushMap(item);
                }
            }

            WritableMap result = Arguments.createMap();
            result.putString("path", folder.getAbsolutePath());
            File parent = folder.getParentFile();
            result.putString("parent", parent != null ? parent.getAbsolutePath() : "");
            result.putArray("items", items);

            safePromise.resolve(result);
        } catch (Throwable e) {
            Log.e(TAG, "listDirectory error: " + e.getMessage(), e);
            safePromise.reject("LIST_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void trashFile(String filePath, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            if (filePath == null || filePath.trim().isEmpty() ||
                "undefined".equalsIgnoreCase(filePath.trim()) || "null".equalsIgnoreCase(filePath.trim())) {
                safePromise.reject("INVALID_PATH", "Path cannot be empty");
                return;
            }

            File file = new File(filePath);
            if (!file.exists()) {
                safePromise.reject("NOT_FOUND", "File not found: " + filePath);
                return;
            }

            File extStorage = Environment.getExternalStorageDirectory();
            File parentDir = file.getParentFile();
            File baseDir = extStorage != null ? extStorage : (parentDir != null ? parentDir : reactContext.getFilesDir());
            File trashDir = new File(baseDir, ".trash");
            if (!trashDir.exists()) {
                trashDir.mkdirs();
            }

            File destination = new File(trashDir, System.currentTimeMillis() + "_" + file.getName());
            boolean success = file.renameTo(destination);
            if (!success) {
                // Cross-volume or permissions fallback: copy and delete
                try (FileInputStream in = new FileInputStream(file);
                     FileOutputStream out = new FileOutputStream(destination)) {
                    byte[] buf = new byte[65536];
                    int len;
                    while ((len = in.read(buf)) > 0) {
                        out.write(buf, 0, len);
                    }
                    success = file.delete();
                } catch (Throwable t) {
                    Log.w(TAG, "Fallback trash copy error: " + t.getMessage());
                }
            }

            if (success) {
                safePromise.resolve(destination.getAbsolutePath());
            } else {
                safePromise.reject("TRASH_FAILED", "Could not move file to .trash directory");
            }
        } catch (Throwable e) {
            Log.e(TAG, "trashFile error: " + e.getMessage(), e);
            safePromise.reject("TRASH_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void requestStoragePermission() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                    intent.setData(Uri.parse("package:" + reactContext.getPackageName()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    reactContext.startActivity(intent);
                } catch (Throwable e) {
                    Intent intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    reactContext.startActivity(intent);
                }
            } else {
                Activity currentActivity = getCurrentActivity();
                if (currentActivity != null) {
                    ActivityCompat.requestPermissions(
                        currentActivity,
                        new String[]{
                            android.Manifest.permission.READ_EXTERNAL_STORAGE,
                            android.Manifest.permission.WRITE_EXTERNAL_STORAGE
                        },
                        1001
                    );
                } else {
                    Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    intent.setData(Uri.parse("package:" + reactContext.getPackageName()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    reactContext.startActivity(intent);
                }
            }
        } catch (Throwable e) {
            Log.e(TAG, "requestStoragePermission error: " + e.getMessage(), e);
        }
    }

    private boolean checkStoragePermission() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                return Environment.isExternalStorageManager();
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                int readPerm = ContextCompat.checkSelfPermission(
                    reactContext, android.Manifest.permission.READ_EXTERNAL_STORAGE
                );
                return readPerm == PackageManager.PERMISSION_GRANTED;
            } else {
                return true;
            }
        } catch (Throwable e) {
            Log.w(TAG, "checkStoragePermission error: " + e.getMessage());
            return false;
        }
    }

    @ReactMethod
    public void scanQrCode(Promise promise) {
        Activity currentActivity = getCurrentActivity();
        if (currentActivity == null) {
            SafePromise safePromise = new SafePromise(promise);
            safePromise.reject("NO_ACTIVITY", "Current Android activity is unavailable.");
            return;
        }

        if (this.mScanPromise != null) {
            this.mScanPromise.resolve("");
            this.mScanPromise = null;
        }
        this.mScanPromise = new SafePromise(promise);

        try {
            IntentIntegrator integrator = new IntentIntegrator(currentActivity);
            integrator.setPrompt("Scan Fylo QR Code on your PC screen");
            integrator.setBeepEnabled(true);
            integrator.setOrientationLocked(true);
            integrator.setDesiredBarcodeFormats(IntentIntegrator.QR_CODE);
            integrator.setCaptureActivity(CaptureActivity.class);
            integrator.initiateScan();
        } catch (Throwable t) {
            Log.e(TAG, "scanQrCode error: " + t.getMessage(), t);
            if (this.mScanPromise != null) {
                this.mScanPromise.reject("SCAN_ERROR", t.getMessage() != null ? t.getMessage() : t.toString());
                this.mScanPromise = null;
            }
        }
    }

    @ReactMethod
    public void openAppSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + reactContext.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            reactContext.startActivity(intent);
        } catch (Throwable e) {
            Log.e(TAG, "openAppSettings error: " + e.getMessage(), e);
        }
    }

    private static final int REQUEST_CODE_FILE_PICKER = 8842;
    private static final int REQUEST_CODE_FOLDER_PICKER = 8843;
    private SafePromise mPickerPromise;
    private SafePromise mFolderPickerPromise;

    @ReactMethod
    public void openNativeFolderPicker(Promise promise) {
        Activity currentActivity = getCurrentActivity();
        if (currentActivity == null) {
            new SafePromise(promise).reject("NO_ACTIVITY", "Current activity is unavailable");
            return;
        }
        if (this.mFolderPickerPromise != null) {
            this.mFolderPickerPromise.resolve(null);
            this.mFolderPickerPromise = null;
        }
        this.mFolderPickerPromise = new SafePromise(promise);
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            currentActivity.startActivityForResult(intent, REQUEST_CODE_FOLDER_PICKER);
        } catch (Throwable t) {
            if (this.mFolderPickerPromise != null) {
                this.mFolderPickerPromise.reject("FOLDER_PICKER_ERROR", t.getMessage());
                this.mFolderPickerPromise = null;
            }
        }
    }

    @ReactMethod
    public void zipFolderToTemp(String folderPath, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        new Thread(() -> {
            try {
                if (folderPath == null || folderPath.trim().isEmpty()) {
                    safePromise.reject("INVALID_PATH", "Folder path is empty");
                    return;
                }
                File folder = new File(folderPath);
                if (!folder.exists() || !folder.isDirectory()) {
                    safePromise.reject("NOT_A_DIR", "Selected path is not a folder");
                    return;
                }
                File outZip = new File(reactContext.getCacheDir(), folder.getName() + ".zip");
                if (outZip.exists()) outZip.delete();
                int[] count = {0};
                try (ZipOutputStream zos = new ZipOutputStream(new java.io.BufferedOutputStream(new java.io.FileOutputStream(outZip)))) {
                    zipLocalDirRecursive(folder, folder.getName(), zos, count);
                }
                WritableMap map = Arguments.createMap();
                map.putString("name", folder.getName() + ".zip");
                map.putString("path", outZip.getAbsolutePath());
                map.putDouble("size", outZip.length());
                map.putInt("fileCount", count[0]);
                safePromise.resolve(map);
            } catch (Throwable e) {
                safePromise.reject("ZIP_ERROR", e.getMessage());
            }
        }).start();
    }

    private void zipLocalDirRecursive(File dir, String baseName, ZipOutputStream zos, int[] count) throws Exception {
        File[] children = dir.listFiles();
        if (children == null) return;
        byte[] buf = new byte[32768];
        for (File f : children) {
            String entryName = baseName + "/" + f.getName();
            if (f.isDirectory()) {
                zipLocalDirRecursive(f, entryName, zos, count);
            } else if (f.isFile()) {
                zos.putNextEntry(new ZipEntry(entryName));
                try (java.io.FileInputStream fis = new java.io.FileInputStream(f)) {
                    int len;
                    while ((len = fis.read(buf)) > 0) {
                        zos.write(buf, 0, len);
                    }
                }
                zos.closeEntry();
                count[0]++;
            }
        }
    }

    private void zipDocumentTreeRecursive(Uri treeUri, String docId, String basePath, ZipOutputStream zos, int[] count) throws Exception {
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, docId);
        String[] projection = new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE
        };
        try (Cursor c = reactContext.getContentResolver().query(childrenUri, projection, null, null, null)) {
            if (c == null) return;
            byte[] buf = new byte[32768];
            while (c.moveToNext()) {
                String childDocId = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                if (name == null) name = "item";
                String entryPath = basePath + "/" + name;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    zipDocumentTreeRecursive(treeUri, childDocId, entryPath, zos, count);
                } else {
                    Uri fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, childDocId);
                    zos.putNextEntry(new ZipEntry(entryPath));
                    try (java.io.InputStream is = reactContext.getContentResolver().openInputStream(fileUri)) {
                        if (is != null) {
                            int len;
                            while ((len = is.read(buf)) > 0) {
                                zos.write(buf, 0, len);
                            }
                        }
                    }
                    zos.closeEntry();
                    count[0]++;
                }
            }
        }
    }

    @ReactMethod
    public void openNativeFilePicker(boolean allowMultiple, Promise promise) {
        Activity currentActivity = getCurrentActivity();
        if (currentActivity == null) {
            SafePromise safePromise = new SafePromise(promise);
            safePromise.reject("NO_ACTIVITY", "Current activity is unavailable");
            return;
        }

        if (this.mPickerPromise != null) {
            this.mPickerPromise.resolve(Arguments.createArray());
            this.mPickerPromise = null;
        }
        this.mPickerPromise = new SafePromise(promise);

        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            if (allowMultiple) {
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }
            currentActivity.startActivityForResult(intent, REQUEST_CODE_FILE_PICKER);
        } catch (Throwable t) {
            try {
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                if (allowMultiple) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                currentActivity.startActivityForResult(intent, REQUEST_CODE_FILE_PICKER);
            } catch (Throwable t2) {
                Log.e(TAG, "openNativeFilePicker error: " + t2.getMessage(), t2);
                if (this.mPickerPromise != null) {
                    this.mPickerPromise.reject("PICKER_ERROR", t2.getMessage());
                    this.mPickerPromise = null;
                }
            }
        }
    }

    @Override
    public void onActivityResult(Activity activity, int requestCode, int resultCode, Intent data) {
        if (requestCode == REQUEST_CODE_FOLDER_PICKER) {
            if (mFolderPickerPromise != null) {
                if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
                    final Uri treeUri = data.getData();
                    new Thread(() -> {
                        try {
                            String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                            String folderName = rootDocId;
                            int colonIdx = rootDocId.lastIndexOf(':');
                            if (colonIdx >= 0 && colonIdx + 1 < rootDocId.length()) {
                                String sub = rootDocId.substring(colonIdx + 1);
                                int slashIdx = sub.lastIndexOf('/');
                                folderName = slashIdx >= 0 ? sub.substring(slashIdx + 1) : sub;
                            }
                            if (folderName == null || folderName.trim().isEmpty()) folderName = "SharedFolder";
                            folderName = folderName.replaceAll("[^a-zA-Z0-9._-]", "_");
                            File outZip = new File(reactContext.getCacheDir(), folderName + ".zip");
                            if (outZip.exists()) outZip.delete();
                            int[] count = {0};
                            try (ZipOutputStream zos = new ZipOutputStream(new java.io.BufferedOutputStream(new java.io.FileOutputStream(outZip)))) {
                                zipDocumentTreeRecursive(treeUri, rootDocId, folderName, zos, count);
                            }
                            WritableMap map = Arguments.createMap();
                            map.putString("name", folderName + ".zip");
                            map.putString("path", outZip.getAbsolutePath());
                            map.putDouble("size", outZip.length());
                            map.putInt("fileCount", count[0]);
                            if (mFolderPickerPromise != null) {
                                mFolderPickerPromise.resolve(map);
                                mFolderPickerPromise = null;
                            }
                        } catch (Throwable e) {
                            Log.e(TAG, "Folder picker zip error: " + e.getMessage(), e);
                            if (mFolderPickerPromise != null) {
                                mFolderPickerPromise.reject("FOLDER_ERROR", e.getMessage());
                                mFolderPickerPromise = null;
                            }
                        }
                    }).start();
                } else {
                    mFolderPickerPromise.resolve(null);
                    mFolderPickerPromise = null;
                }
            }
            return;
        }
        if (requestCode == REQUEST_CODE_FILE_PICKER) {
            if (mPickerPromise != null) {
                if (resultCode == Activity.RESULT_OK && data != null) {
                    final Intent finalData = data;
                    new Thread(() -> {
                        WritableArray result = Arguments.createArray();
                        try {
                            List<Uri> uris = new ArrayList<>();
                            if (finalData.getClipData() != null) {
                                ClipData clipData = finalData.getClipData();
                                for (int i = 0; i < clipData.getItemCount(); i++) {
                                    Uri uri = clipData.getItemAt(i).getUri();
                                    if (uri != null) uris.add(uri);
                                }
                            } else if (finalData.getData() != null) {
                                uris.add(finalData.getData());
                            }

                            File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                            File sharedDir = new File(downloadsDir, "FyloShared");
                            if (!sharedDir.exists()) sharedDir.mkdirs();
                            if (!sharedDir.canWrite()) {
                                File externalFiles = reactContext.getExternalFilesDir(null);
                                sharedDir = new File(externalFiles != null ? externalFiles : reactContext.getFilesDir(), "FyloShared");
                                sharedDir.mkdirs();
                            }

                            for (Uri uri : uris) {
                                WritableMap map = copySingleUri(uri, reactContext, sharedDir);
                                if (map != null) {
                                    result.pushMap(map);
                                }
                            }
                        } catch (Throwable e) {
                            Log.e(TAG, "Native file picker processing error: " + e.getMessage(), e);
                        }
                        if (mPickerPromise != null) {
                            mPickerPromise.resolve(result);
                            mPickerPromise = null;
                        }
                    }).start();
                } else {
                    mPickerPromise.resolve(Arguments.createArray());
                    mPickerPromise = null;
                }
            }
            return;
        }

        try {
            IntentResult result = IntentIntegrator.parseActivityResult(requestCode, resultCode, data);
            if (result != null) {
                if (mScanPromise != null) {
                    String contents = result.getContents();
                    if (contents != null && !contents.trim().isEmpty()) {
                        mScanPromise.resolve(contents.trim());
                    } else {
                        // User cancelled scan (e.g. pressed back button)
                        mScanPromise.resolve("");
                    }
                    mScanPromise = null;
                }
            }
        } catch (Throwable t) {
            Log.e(TAG, "onActivityResult QR parse error: " + t.getMessage(), t);
            if (mScanPromise != null) {
                mScanPromise.resolve("");
                mScanPromise = null;
            }
        }
    }

    @ReactMethod
    public void getPendingSharedFiles(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            WritableArray array = Arguments.createArray();
            synchronized (sPendingSharedFiles) {
                for (WritableMap item : sPendingSharedFiles) {
                    WritableMap copy = Arguments.createMap();
                    copy.merge(item);
                    array.pushMap(copy);
                }
                sPendingSharedFiles.clear();
            }
            safePromise.resolve(array);
        } catch (Throwable e) {
            safePromise.reject("GET_SHARED_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void clearPendingSharedFiles(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            sPendingSharedFiles.clear();
            safePromise.resolve(true);
        } catch (Throwable e) {
            safePromise.reject("CLEAR_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @Override
    public void onNewIntent(Intent intent) {
        processShareIntent(intent, reactContext);
    }

    @Override
    public void invalidate() {
        super.invalidate();
        if (sInstance == this) {
            sInstance = null;
        }
        try {
            reactContext.removeActivityEventListener(this);
        } catch (Throwable ignored) {}
    }

    @ReactMethod
    public void openVideoPlayer(String urlOrPath, String mimeType, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            if (urlOrPath == null || urlOrPath.trim().isEmpty()) {
                safePromise.reject("INVALID_URL", "Video URL or path is empty");
                return;
            }

            Intent intent = new Intent(reactContext, FyloPlayerActivity.class);
            intent.putExtra("url", urlOrPath.trim());
            intent.putExtra("mimeType", mimeType);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            Activity currentActivity = getCurrentActivity();
            if (currentActivity != null) {
                currentActivity.startActivity(intent);
            } else {
                reactContext.startActivity(intent);
            }
            safePromise.resolve(true);
        } catch (Throwable e) {
            Log.e(TAG, "openVideoPlayer error: " + e.getMessage(), e);
            safePromise.reject("PLAYER_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    public static String resolveMimeType(String pathOrName, String fallbackMime) {
        if (fallbackMime != null && !fallbackMime.trim().isEmpty() && !"*/*".equals(fallbackMime.trim())) {
            return fallbackMime.trim();
        }
        if (pathOrName == null) return "*/*";
        String clean = pathOrName;

        // If it's a URL with path= query param, extract the real target path
        if (clean.contains("path=")) {
            try {
                int pIdx = clean.indexOf("path=");
                String sub = clean.substring(pIdx + 5);
                int amp = sub.indexOf('&');
                if (amp >= 0) sub = sub.substring(0, amp);
                clean = java.net.URLDecoder.decode(sub, "UTF-8");
            } catch (Throwable ignored) {}
        } else {
            int q = clean.indexOf('?');
            if (q >= 0) clean = clean.substring(0, q);
        }

        int dot = clean.lastIndexOf('.');
        if (dot >= 0 && dot < clean.length() - 1) {
            String ext = clean.substring(dot + 1).toLowerCase();
            try {
                String mimeFromMap = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                if (mimeFromMap != null && !mimeFromMap.trim().isEmpty()) {
                    return mimeFromMap.trim();
                }
            } catch (Throwable ignored) {}

            switch (ext) {
                case "pdf": return "application/pdf";
                case "doc": return "application/msword";
                case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
                case "xls": return "application/vnd.ms-excel";
                case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
                case "ppt": return "application/vnd.ms-powerpoint";
                case "pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
                case "txt": return "text/plain";
                case "csv": return "text/csv";
                case "json": return "application/json";
                case "xml": return "application/xml";
                case "html":
                case "htm": return "text/html";
                case "mp3": return "audio/mpeg";
                case "wav": return "audio/wav";
                case "ogg": return "audio/ogg";
                case "m4a": return "audio/mp4";
                case "flac": return "audio/flac";
                case "aac": return "audio/aac";
                case "opus": return "audio/opus";
                case "wma": return "audio/x-ms-wma";
                case "mp4": return "video/mp4";
                case "mkv": return "video/x-matroska";
                case "webm": return "video/webm";
                case "avi": return "video/avi";
                case "mov": return "video/quicktime";
                case "3gp": return "video/3gpp";
                case "ts": return "video/mp2t";
                case "wmv": return "video/x-ms-wmv";
                case "flv": return "video/x-flv";
                case "m4v": return "video/mp4";
                case "zip": return "application/zip";
                case "rar": return "application/x-rar-compressed";
                case "7z": return "application/x-7z-compressed";
                case "tar": return "application/x-tar";
                case "gz": return "application/gzip";
                case "apk": return "application/vnd.android.package-archive";
                case "epub": return "application/epub+zip";
            }
        }
        return "*/*";
    }

    @ReactMethod
    public void openFileWithChooser(String filePath, String mimeType, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            if (filePath == null || filePath.trim().isEmpty()) {
                safePromise.reject("INVALID_PATH", "File path is empty");
                return;
            }

            File file = new File(filePath.trim());
            if (!file.exists()) {
                safePromise.reject("FILE_NOT_FOUND", "File does not exist: " + filePath);
                return;
            }

            String finalMimeType = resolveMimeType(file.getName(), mimeType);
            Context ctx = getCurrentActivity() != null ? getCurrentActivity() : reactContext;

            Uri uri = null;
            String[] authorities = new String[] {
                "com.fylo.mobile.fileprovider",
                ctx.getPackageName() + ".fileprovider",
                ctx.getPackageName() + ".provider",
                "com.fylo.mobile.provider"
            };

            for (String auth : authorities) {
                try {
                    uri = FileProvider.getUriForFile(ctx, auth, file);
                    if (uri != null) break;
                } catch (Throwable ignored) {}
            }

            if (uri == null) {
                try {
                    StrictMode.VmPolicy.Builder builder = new StrictMode.VmPolicy.Builder();
                    StrictMode.setVmPolicy(builder.build());
                    uri = Uri.fromFile(file);
                } catch (Throwable t) {
                    safePromise.reject("URI_ERROR", "Could not create content URI for file: " + t.getMessage());
                    return;
                }
            }

            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, finalMimeType);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                intent.setClipData(ClipData.newRawUri(file.getName(), uri));
            } catch (Throwable ignored) {}

            Intent chooser = Intent.createChooser(intent, "Open with...");
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            Activity currentActivity = getCurrentActivity();
            if (currentActivity != null) {
                currentActivity.startActivity(chooser);
            } else {
                reactContext.startActivity(chooser);
            }
            safePromise.resolve(true);
        } catch (ActivityNotFoundException anf) {
            Log.w(TAG, "No app found to open file: " + anf.getMessage());
            safePromise.reject("NO_APP", "No application found on your phone to open this file format");
        } catch (Throwable e) {
            Log.e(TAG, "openFileWithChooser error: " + e.getMessage(), e);
            safePromise.reject("OPEN_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void openDocumentWithApp(String filePath, String mimeType, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            if (filePath == null || filePath.trim().isEmpty()) {
                safePromise.reject("INVALID_PATH", "Document path is empty");
                return;
            }

            File file = new File(filePath.trim());
            if (!file.exists()) {
                safePromise.reject("FILE_NOT_FOUND", "Document not found: " + filePath);
                return;
            }

            String finalMimeType = resolveMimeType(file.getName(), mimeType);
            Context ctx = getCurrentActivity() != null ? getCurrentActivity() : reactContext;

            Uri uri = null;
            String[] authorities = new String[] {
                ctx.getPackageName() + ".fileprovider",
                "com.fylo.mobile.fileprovider",
                ctx.getPackageName() + ".provider",
                "com.fylo.mobile.provider"
            };

            for (String auth : authorities) {
                try {
                    uri = FileProvider.getUriForFile(ctx, auth, file);
                    if (uri != null) break;
                } catch (Throwable ignored) {}
            }

            if (uri == null) {
                try {
                    StrictMode.VmPolicy.Builder builder = new StrictMode.VmPolicy.Builder();
                    StrictMode.setVmPolicy(builder.build());
                    uri = Uri.fromFile(file);
                } catch (Throwable t) {
                    safePromise.reject("URI_ERROR", "Could not create URI for document: " + t.getMessage());
                    return;
                }
            }

            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, finalMimeType);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                intent.setClipData(ClipData.newRawUri(file.getName(), uri));
            } catch (Throwable ignored) {}

            Intent chooser = Intent.createChooser(intent, "Open with...");
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            Activity currentActivity = getCurrentActivity();
            if (currentActivity != null) {
                currentActivity.startActivity(chooser);
            } else {
                reactContext.startActivity(chooser);
            }
            safePromise.resolve(true);
        } catch (ActivityNotFoundException anf) {
            Log.w(TAG, "No document reader app found: " + anf.getMessage());
            safePromise.reject("NO_APP", "No app found to open this document");
        } catch (Throwable e) {
            Log.e(TAG, "openDocumentWithApp error: " + e.getMessage(), e);
            safePromise.reject("OPEN_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void checkIfFileSaved(String fileName, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            if (fileName == null || fileName.trim().isEmpty()) {
                safePromise.resolve(null);
                return;
            }
            String cleanName = fileName.trim().replaceAll("[\\\\/:*?\"<>|]", "_");
            File publicDownloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            File fyloDir = new File(publicDownloads, "Fylo");
            File fyloSharedDir = new File(publicDownloads, "FyloShared");
            File appExtFiles = reactContext.getExternalFilesDir(null);
            File appFylo = new File(appExtFiles != null ? appExtFiles : reactContext.getFilesDir(), "Fylo");

            File[] candidates = new File[] {
                new File(fyloDir, cleanName),
                new File(publicDownloads, cleanName),
                new File(fyloSharedDir, cleanName),
                new File(appFylo, cleanName)
            };

            for (File cand : candidates) {
                if (cand.exists() && cand.length() > 0) {
                    safePromise.resolve(cand.getAbsolutePath());
                    return;
                }
            }
            safePromise.resolve(null);
        } catch (Throwable t) {
            safePromise.resolve(null);
        }
    }

    @ReactMethod
    public void checkIfFilesSaved(ReadableArray fileNames, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            WritableMap result = Arguments.createMap();
            if (fileNames == null || fileNames.size() == 0) {
                safePromise.resolve(result);
                return;
            }
            File publicDownloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            File fyloDir = new File(publicDownloads, "Fylo");
            File fyloSharedDir = new File(publicDownloads, "FyloShared");
            File appExtFiles = reactContext.getExternalFilesDir(null);
            File appFylo = new File(appExtFiles != null ? appExtFiles : reactContext.getFilesDir(), "Fylo");

            for (int i = 0; i < fileNames.size(); i++) {
                String fileName = fileNames.getString(i);
                if (fileName == null || fileName.trim().isEmpty()) continue;
                String cleanName = fileName.trim().replaceAll("[\\\\/:*?\"<>|]", "_");

                File[] candidates = new File[] {
                    new File(fyloDir, cleanName),
                    new File(publicDownloads, cleanName),
                    new File(fyloSharedDir, cleanName),
                    new File(appFylo, cleanName)
                };

                for (File cand : candidates) {
                    if (cand.exists() && cand.length() > 0) {
                        result.putString(fileName, cand.getAbsolutePath());
                        break;
                    }
                }
            }
            safePromise.resolve(result);
        } catch (Throwable t) {
            Log.w(TAG, "checkIfFilesSaved error: " + t.getMessage());
            safePromise.resolve(Arguments.createMap());
        }
    }

    @ReactMethod
    public void getRecentMedia(int limit, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        new Thread(() -> {
            WritableArray results = Arguments.createArray();
            try {
                Context ctx = reactContext.getApplicationContext();
                Uri queryUri = MediaStore.Files.getContentUri("external");
                String[] projection = {
                    MediaStore.Files.FileColumns._ID,
                    MediaStore.Files.FileColumns.DATA,
                    MediaStore.Files.FileColumns.DISPLAY_NAME,
                    MediaStore.Files.FileColumns.DATE_MODIFIED,
                    MediaStore.Files.FileColumns.SIZE,
                    MediaStore.Files.FileColumns.MEDIA_TYPE
                };
                String selection = MediaStore.Files.FileColumns.MEDIA_TYPE + "=" + MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE
                        + " OR " + MediaStore.Files.FileColumns.MEDIA_TYPE + "=" + MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO;
                String sortOrder = MediaStore.MediaColumns.DATE_MODIFIED + " DESC";

                int max = limit > 0 ? limit : 25;
                try (Cursor cursor = ctx.getContentResolver().query(queryUri, projection, selection, null, sortOrder)) {
                    if (cursor != null) {
                        int pathCol = cursor.getColumnIndex(MediaStore.Files.FileColumns.DATA);
                        int nameCol = cursor.getColumnIndex(MediaStore.Files.FileColumns.DISPLAY_NAME);
                        int dateCol = cursor.getColumnIndex(MediaStore.Files.FileColumns.DATE_MODIFIED);
                        int sizeCol = cursor.getColumnIndex(MediaStore.Files.FileColumns.SIZE);
                        int typeCol = cursor.getColumnIndex(MediaStore.Files.FileColumns.MEDIA_TYPE);

                        int count = 0;
                        while (cursor.moveToNext() && count < max) {
                            String path = pathCol != -1 ? cursor.getString(pathCol) : null;
                            if (path == null) continue;
                            File f = new File(path);
                            if (!f.exists()) continue;

                            String name = nameCol != -1 ? cursor.getString(nameCol) : f.getName();
                            long dateSec = dateCol != -1 ? cursor.getLong(dateCol) : 0;
                            long dateMs = dateSec > 0 ? dateSec * 1000L : f.lastModified();
                            long size = sizeCol != -1 ? cursor.getLong(sizeCol) : f.length();
                            int mediaType = typeCol != -1 ? cursor.getInt(typeCol) : 0;

                            String ext = "";
                            int dot = name.lastIndexOf('.');
                            if (dot > 0 && dot < name.length() - 1) {
                                ext = name.substring(dot + 1).toLowerCase();
                            }

                            WritableMap item = Arguments.createMap();
                            item.putString("name", name);
                            item.putString("path", path);
                            item.putBoolean("isDir", false);
                            item.putDouble("size", (double) size);
                            item.putDouble("modified", (double) dateMs);
                            item.putDouble("mtime", (double) dateMs);
                            item.putString("ext", ext);
                            item.putBoolean("isVideo", mediaType == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO);

                            results.pushMap(item);
                            count++;
                        }
                    }
                }
                safePromise.resolve(results);
            } catch (Throwable e) {
                Log.w(TAG, "getRecentMedia MediaStore error: " + e.getMessage());
                safePromise.resolve(results);
            }
        }).start();
    }

    @ReactMethod
    public void openUrlWithChooser(String urlString, String mimeType, String title, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            if (urlString == null || urlString.trim().isEmpty()) {
                safePromise.reject("INVALID_URL", "URL is empty");
                return;
            }

            String trimmedUrl = urlString.trim();
            Uri uri = Uri.parse(trimmedUrl);
            String finalMimeType = resolveMimeType(trimmedUrl, mimeType);

            // If it's video or audio, ensure we have video/* or audio/* so all installed players (VLC, MX Player, etc.) match
            if (finalMimeType != null && finalMimeType.startsWith("video/")) {
                finalMimeType = "video/*";
            } else if (finalMimeType != null && finalMimeType.startsWith("audio/")) {
                finalMimeType = "audio/*";
            }

            Intent intent = new Intent(Intent.ACTION_VIEW);
            if (finalMimeType != null && !finalMimeType.trim().isEmpty() && !"*/*".equals(finalMimeType.trim())) {
                intent.setDataAndType(uri, finalMimeType.trim());
            } else {
                intent.setData(uri);
            }
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            String chooserTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "Stream / Open with...";
            Intent chooser = Intent.createChooser(intent, chooserTitle);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            Activity currentActivity = getCurrentActivity();
            if (currentActivity != null) {
                currentActivity.startActivity(chooser);
            } else {
                reactContext.startActivity(chooser);
            }
            safePromise.resolve(true);
        } catch (ActivityNotFoundException anf) {
            Log.w(TAG, "No app found to open URL: " + anf.getMessage());
            safePromise.reject("NO_APP", "No application found on your phone to open this file/link");
        } catch (Throwable e) {
            Log.e(TAG, "openUrlWithChooser error: " + e.getMessage(), e);
            safePromise.reject("OPEN_ERROR", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    @ReactMethod
    public void startDiscovery(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            if (mIsDiscovering) {
                safePromise.resolve(true);
                return;
            }
            mIsDiscovering = true;

            try {
                WifiManager wm = (WifiManager) reactContext.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    mMulticastLock = wm.createMulticastLock("FyloDiscoveryLock");
                    mMulticastLock.setReferenceCounted(true);
                    mMulticastLock.acquire();
                }
            } catch (Throwable ignored) {}

            mDiscoveryThread = new Thread(() -> {
                try {
                    mDiscoverySocket = new DatagramSocket(null);
                    mDiscoverySocket.setReuseAddress(true);
                    mDiscoverySocket.setBroadcast(true);
                    mDiscoverySocket.bind(new InetSocketAddress(UDP_DISCOVERY_PORT));
                    mDiscoverySocket.setSoTimeout(3000);

                    // Send initial ping broadcast
                    sendDiscoveryPing();

                    byte[] buffer = new byte[2048];
                    while (mIsDiscovering && !Thread.currentThread().isInterrupted()) {
                        try {
                            DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                            mDiscoverySocket.receive(packet);
                            String data = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8);
                            if (data.contains("FYLO_PC_BEACON")) {
                                org.json.JSONObject obj = new org.json.JSONObject(data);
                                WritableMap map = Arguments.createMap();
                                map.putString("name", obj.optString("name", "Windows PC"));
                                String ip = obj.optString("ip", packet.getAddress().getHostAddress());
                                if (ip == null || ip.isEmpty() || ip.equals("127.0.0.1")) {
                                    ip = packet.getAddress().getHostAddress();
                                }
                                map.putString("ip", ip);
                                map.putInt("port", obj.optInt("port", 3000));
                                map.putString("token", obj.optString("token", ""));
                                map.putString("version", obj.optString("version", "4.0.0"));
                                map.putString("kind", "pc");

                                emitToJs("onDeviceDiscovered", map);
                            } else if (data.contains("FYLO_PHONE_BEACON")) {
                                org.json.JSONObject obj = new org.json.JSONObject(data);
                                String beaconIp = obj.optString("ip", packet.getAddress().getHostAddress());
                                if (beaconIp == null || beaconIp.isEmpty() || beaconIp.equals("127.0.0.1")) {
                                    beaconIp = packet.getAddress().getHostAddress();
                                }
                                String myIp = getDeviceIpAddress();
                                if (!beaconIp.equals(myIp) && !beaconIp.equals("127.0.0.1")) {
                                    WritableMap map = Arguments.createMap();
                                    map.putString("name", obj.optString("name", "Android Phone"));
                                    map.putString("ip", beaconIp);
                                    map.putInt("port", obj.optInt("port", 8080));
                                    map.putString("token", obj.optString("token", ""));
                                    map.putString("kind", "phone");

                                    emitToJs("onDeviceDiscovered", map);
                                }
                            } else if (data.contains("FYLO_DISCOVERY_PING")) {
                                org.json.JSONObject obj = new org.json.JSONObject(data);
                                Context ctx = reactContext != null ? reactContext : getReactApplicationContext();
                                SharedPreferences prefs = ctx.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
                                String myDeviceId = prefs.getString("device_id", "");
                                String pingDeviceId = obj.optString("deviceId", "");
                                String myIp = getDeviceIpAddress();
                                String senderIp = packet.getAddress() != null ? packet.getAddress().getHostAddress() : "";

                                boolean isSelf = (!myDeviceId.isEmpty() && myDeviceId.equals(pingDeviceId))
                                        || (senderIp != null && senderIp.equals(myIp));

                                if (!isSelf) {
                                    String brand = Build.MANUFACTURER != null ? Build.MANUFACTURER : "";
                                    String model = Build.MODEL != null ? Build.MODEL : "Android";
                                    String myName = (!brand.isEmpty() && !model.toLowerCase().contains(brand.toLowerCase()))
                                        ? (brand.substring(0, 1).toUpperCase() + brand.substring(1) + " " + model)
                                        : model;

                                    FyloHttpServer server = FyloForegroundService.getHttpServer();
                                    String authToken = (server != null && server.getAuthToken() != null)
                                        ? server.getAuthToken()
                                        : prefs.getString("pc_token", "");

                                    org.json.JSONObject beaconObj = new org.json.JSONObject();
                                    beaconObj.put("type", "FYLO_PHONE_BEACON");
                                    beaconObj.put("name", myName);
                                    beaconObj.put("ip", myIp);
                                    beaconObj.put("port", 8080);
                                    beaconObj.put("token", authToken != null ? authToken : "");
                                    beaconObj.put("kind", "phone");

                                    byte[] beaconBytes = beaconObj.toString().getBytes(StandardCharsets.UTF_8);

                                    try {
                                        DatagramPacket replyPacket = new DatagramPacket(
                                            beaconBytes,
                                            beaconBytes.length,
                                            packet.getAddress(),
                                            UDP_DISCOVERY_PORT
                                        );
                                        mDiscoverySocket.send(replyPacket);
                                    } catch (Throwable ignored) {}

                                    if (packet.getPort() != UDP_DISCOVERY_PORT && packet.getPort() > 0) {
                                        try {
                                            DatagramPacket replyPortPacket = new DatagramPacket(
                                                beaconBytes,
                                                beaconBytes.length,
                                                packet.getAddress(),
                                                packet.getPort()
                                            );
                                            mDiscoverySocket.send(replyPortPacket);
                                        } catch (Throwable ignored) {}
                                    }
                                }
                            }
                        } catch (java.net.SocketTimeoutException ste) {
                            if (mIsDiscovering) {
                                sendDiscoveryPing();
                            }
                        } catch (Throwable e) {
                            if (!mIsDiscovering) break;
                        }
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "Discovery socket error: " + t.getMessage());
                } finally {
                    closeDiscoverySocket();
                }
            });
            mDiscoveryThread.start();
            safePromise.resolve(true);
        } catch (Throwable t) {
            safePromise.reject("DISCOVERY_ERROR", t.getMessage());
        }
    }

    private void sendDiscoveryPing() {
        try {
            if (mDiscoverySocket != null && !mDiscoverySocket.isClosed()) {
                Context ctx = reactContext != null ? reactContext : getReactApplicationContext();
                SharedPreferences prefs = ctx.getSharedPreferences("fylo_prefs", Context.MODE_PRIVATE);
                String deviceId = prefs.getString("device_id", "");
                String savedPc = prefs.getString("paired_pc", "");
                String brand = Build.MANUFACTURER != null ? Build.MANUFACTURER : "";
                String model = Build.MODEL != null ? Build.MODEL : "Android";
                String name = brand.isEmpty() ? model : (brand + " " + model);

                org.json.JSONObject pingObj = new org.json.JSONObject();
                pingObj.put("type", "FYLO_DISCOVERY_PING");
                pingObj.put("deviceId", deviceId);
                pingObj.put("name", name);
                pingObj.put("model", model);
                pingObj.put("port", 8080);

                byte[] pingBytes = pingObj.toString().getBytes(StandardCharsets.UTF_8);

                // Broadcast discovery knock to local subnet
                DatagramPacket pingPacket = new DatagramPacket(
                    pingBytes,
                    pingBytes.length,
                    InetAddress.getByName("255.255.255.255"),
                    UDP_DISCOVERY_PORT
                );
                mDiscoverySocket.send(pingPacket);

                String myIp = getDeviceIpAddress();
                if (myIp != null && myIp.contains(".")) {
                    try {
                        int lastDot = myIp.lastIndexOf('.');
                        String subnetBroadcast = myIp.substring(0, lastDot) + ".255";
                        DatagramPacket subnetPacket = new DatagramPacket(
                            pingBytes,
                            pingBytes.length,
                            InetAddress.getByName(subnetBroadcast),
                            UDP_DISCOVERY_PORT
                        );
                        mDiscoverySocket.send(subnetPacket);
                    } catch (Throwable ignored) {}
                }

                // Also knock directly to saved PC host IP (bypasses any router AP isolation delays)
                if (savedPc != null && !savedPc.isEmpty()) {
                    String pcHost = savedPc;
                    if (pcHost.contains(":")) {
                        pcHost = pcHost.split(":")[0];
                    }
                    pcHost = pcHost.trim();
                    if (!pcHost.isEmpty() && !pcHost.equals("127.0.0.1")) {
                        try {
                            DatagramPacket directPacket = new DatagramPacket(
                                pingBytes,
                                pingBytes.length,
                                InetAddress.getByName(pcHost),
                                UDP_DISCOVERY_PORT
                            );
                            mDiscoverySocket.send(directPacket);
                        } catch (Throwable ignored) {}
                    }
                }
            }
        } catch (Throwable ignored) {}
    }

    @ReactMethod
    public void stopDiscovery(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        mIsDiscovering = false;
        closeDiscoverySocket();
        safePromise.resolve(true);
    }

    private void closeDiscoverySocket() {
        try {
            if (mDiscoverySocket != null && !mDiscoverySocket.isClosed()) {
                mDiscoverySocket.close();
            }
        } catch (Throwable ignored) {}
        try {
            if (mMulticastLock != null && mMulticastLock.isHeld()) {
                mMulticastLock.release();
            }
        } catch (Throwable ignored) {}
    }

    @ReactMethod
    public void downloadFileFromUrl(String fileUrl, String fileName, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        new Thread(() -> {
            PowerManager.WakeLock wakeLock = null;
            WifiManager.WifiLock wifiLock = null;
            try {
                // Keep CPU and Wi-Fi active in background / screen locked mode
                PowerManager pm = (PowerManager) reactContext.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Fylo:TransferWakeLock");
                    wakeLock.acquire(15 * 60 * 1000L); // 15 min safety timeout
                }
                WifiManager wm = (WifiManager) reactContext.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Fylo:TransferWifiLock");
                    wifiLock.acquire();
                }

                if (fileUrl == null || fileUrl.trim().isEmpty()) {
                    safePromise.reject("INVALID_URL", "File URL is empty");
                    return;
                }
                String cleanName = (fileName != null && !fileName.trim().isEmpty()) ? fileName.trim() : "downloaded_file";
                cleanName = cleanName.replaceAll("[\\\\/:*?\"<>|]", "_");

                File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                File fyloDir = new File(downloadsDir, "Fylo");
                if (!fyloDir.exists()) fyloDir.mkdirs();
                if (!fyloDir.canWrite()) {
                    File ext = reactContext.getExternalFilesDir(null);
                    fyloDir = new File(ext != null ? ext : reactContext.getFilesDir(), "Fylo");
                    fyloDir.mkdirs();
                }

                File destFile = new File(fyloDir, cleanName);
                File partFile = new File(fyloDir, cleanName + ".part");

                if (destFile.exists() && destFile.length() > 0) {
                    safePromise.resolve(destFile.getAbsolutePath());
                    return;
                }

                long existingBytes = partFile.exists() ? partFile.length() : 0;

                java.net.URL url = new java.net.URL(fileUrl);
                java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(60000);

                if (existingBytes > 0) {
                    conn.setRequestProperty("Range", "bytes=" + existingBytes + "-");
                }

                conn.connect();
                int responseCode = conn.getResponseCode();

                boolean isPartial = (responseCode == 206);
                boolean append = isPartial && existingBytes > 0;

                if (responseCode != 200 && responseCode != 206) {
                    if (responseCode == 416) {
                        // Range not satisfiable, file might have changed or finished
                        partFile.delete();
                        existingBytes = 0;
                        conn.disconnect();
                        conn = (java.net.HttpURLConnection) url.openConnection();
                        conn.setConnectTimeout(10000);
                        conn.setReadTimeout(60000);
                        conn.connect();
                        responseCode = conn.getResponseCode();
                    } else {
                        safePromise.reject("HTTP_ERR", "Server responded with HTTP " + responseCode);
                        return;
                    }
                }

                long contentLength = conn.getContentLengthLong();
                long totalExpected = isPartial ? (existingBytes + (contentLength > 0 ? contentLength : 0)) : (contentLength > 0 ? contentLength : 0);

                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(partFile, append)) {
                    byte[] buf = new byte[65536];
                    int len;
                    long bytesTransferred = append ? existingBytes : 0;
                    long lastEmitTime = 0;

                    while ((len = in.read(buf)) > 0) {
                        out.write(buf, 0, len);
                        bytesTransferred += len;

                        long now = System.currentTimeMillis();
                        if (now - lastEmitTime > 300) {
                            lastEmitTime = now;
                            WritableMap progressMap = Arguments.createMap();
                            progressMap.putString("fileName", cleanName);
                            progressMap.putDouble("transferred", (double) bytesTransferred);
                            progressMap.putDouble("total", (double) totalExpected);
                            int pct = totalExpected > 0 ? (int) ((bytesTransferred * 100) / totalExpected) : 0;
                            progressMap.putInt("percent", Math.min(100, Math.max(0, pct)));
                            if (reactContext != null) {
                                reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                                    .emit("onTransferProgress", progressMap);
                            }
                        }
                    }
                    out.flush();
                }

                // If folder archive (streamed zip from folder download), extract folder maintaining structure
                if (cleanName.toLowerCase().endsWith(".zip") && (cleanName.startsWith("folder_") || fileUrl.contains("/api/download/"))) {
                    String folderBase = cleanName.substring(0, cleanName.length() - 4).replaceFirst("^folder_", "");
                    File folderDest = new File(fyloDir, folderBase);
                    folderDest.mkdirs();
                    unzipArchive(partFile, folderDest);
                    partFile.delete();
                    destFile = folderDest;
                } else {
                    if (destFile.exists()) destFile.delete();
                    partFile.renameTo(destFile);
                }

                try {
                    MediaScannerConnection.scanFile(
                        reactContext,
                        new String[]{ destFile.getAbsolutePath() },
                        null,
                        null
                    );
                } catch (Throwable ignored) {}

                safePromise.resolve(destFile.getAbsolutePath());
            } catch (Throwable t) {
                Log.e(TAG, "downloadFileFromUrl error: " + t.getMessage(), t);
                safePromise.reject("DL_ERROR", t.getMessage() != null ? t.getMessage() : t.toString());
            } finally {
                if (wakeLock != null && wakeLock.isHeld()) {
                    try { wakeLock.release(); } catch (Throwable ignored) {}
                }
                if (wifiLock != null && wifiLock.isHeld()) {
                    try { wifiLock.release(); } catch (Throwable ignored) {}
                }
            }
        }).start();
    }

    @ReactMethod
    public void uploadFileToUrl(String targetUrl, String filePath, String fileName, Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        new Thread(() -> {
            PowerManager.WakeLock wakeLock = null;
            WifiManager.WifiLock wifiLock = null;
            HttpURLConnection conn = null;
            try {
                PowerManager pm = (PowerManager) reactContext.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Fylo:UploadWakeLock");
                    wakeLock.acquire(15 * 60 * 1000L); // 15 min safety timeout
                }
                WifiManager wm = (WifiManager) reactContext.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Fylo:UploadWifiLock");
                    wifiLock.acquire();
                }

                if (targetUrl == null || targetUrl.trim().isEmpty()) {
                    safePromise.reject("INVALID_URL", "Target URL is empty");
                    return;
                }
                if (filePath == null || filePath.trim().isEmpty()) {
                    safePromise.reject("INVALID_PATH", "File path is empty");
                    return;
                }

                File file = new File(filePath.trim());
                if (!file.exists() || !file.canRead()) {
                    safePromise.reject("FILE_NOT_FOUND", "File not found or cannot be read: " + filePath);
                    return;
                }

                String cleanName = (fileName != null && !fileName.trim().isEmpty()) ? fileName.trim() : file.getName();
                cleanName = cleanName.replaceAll("[\\/:*?\"<>|]", "_");
                long total = file.length();

                URL url = new URL(targetUrl.trim());
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(60000);
                conn.setFixedLengthStreamingMode(total);
                conn.setRequestProperty("Content-Type", "application/octet-stream");
                conn.setRequestProperty("Content-Length", String.valueOf(total));
                conn.setRequestProperty("User-Agent", "FyloMobile/4.0");

                try (FileInputStream fis = new FileInputStream(file);
                     OutputStream out = conn.getOutputStream()) {
                    byte[] buf = new byte[65536];
                    int len;
                    long transferred = 0;
                    long lastEmitTime = 0;

                    while ((len = fis.read(buf)) > 0) {
                        out.write(buf, 0, len);
                        transferred += len;

                        long now = System.currentTimeMillis();
                        if (now - lastEmitTime > 300 || transferred == total) {
                            lastEmitTime = now;
                            WritableMap progressMap = Arguments.createMap();
                            progressMap.putString("fileName", cleanName);
                            progressMap.putDouble("transferred", (double) transferred);
                            progressMap.putDouble("total", (double) total);
                            int pct = total > 0 ? (int) ((transferred * 100) / total) : 0;
                            progressMap.putInt("percent", Math.min(100, Math.max(0, pct)));
                            progressMap.putString("direction", "upload");
                            emitToJs("onTransferProgress", progressMap);
                        }
                    }
                    out.flush();
                }

                int responseCode = conn.getResponseCode();
                if (responseCode >= 200 && responseCode < 300) {
                    safePromise.resolve(true);
                } else {
                    safePromise.reject("HTTP_ERR", "Upload failed with HTTP response code " + responseCode);
                }

            } catch (Throwable t) {
                Log.e(TAG, "uploadFileToUrl error: " + t.getMessage(), t);
                safePromise.reject("UPLOAD_ERROR", t.getMessage() != null ? t.getMessage() : t.toString());
            } finally {
                if (conn != null) {
                    try { conn.disconnect(); } catch (Throwable ignored) {}
                }
                if (wakeLock != null && wakeLock.isHeld()) {
                    try { wakeLock.release(); } catch (Throwable ignored) {}
                }
                if (wifiLock != null && wifiLock.isHeld()) {
                    try { wifiLock.release(); } catch (Throwable ignored) {}
                }
            }
        }).start();
    }

    private void unzipArchive(File zipFile, File targetDir) {
        try (ZipInputStream zis = new ZipInputStream(new FileInputStream(zipFile))) {
            ZipEntry entry;
            byte[] buffer = new byte[65536];
            while ((entry = zis.getNextEntry()) != null) {
                File file = new File(targetDir, entry.getName());
                // Protect against Zip Slip directory traversal
                if (!file.getCanonicalPath().startsWith(targetDir.getCanonicalPath())) {
                    continue;
                }
                if (entry.isDirectory()) {
                    file.mkdirs();
                } else {
                    file.getParentFile().mkdirs();
                    try (FileOutputStream fos = new FileOutputStream(file)) {
                        int count;
                        while ((count = zis.read(buffer)) > 0) {
                            fos.write(buffer, 0, count);
                        }
                    }
                }
                zis.closeEntry();
            }
        } catch (Throwable e) {
            Log.e(TAG, "unzipArchive error: " + e.getMessage(), e);
        }
    }

    public static WritableMap copySingleUri(Uri uri, Context context, File sharedDir) {
        if (uri == null || context == null || sharedDir == null) return null;
        try {
            String displayName = null;
            long fileSize = 0;

            try (Cursor cursor = context.getContentResolver().query(uri, null, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);
                    if (nameIndex >= 0) displayName = cursor.getString(nameIndex);
                    if (sizeIndex >= 0) fileSize = cursor.getLong(sizeIndex);
                }
            } catch (Throwable ignored) {}

            if (displayName == null || displayName.trim().isEmpty()) {
                displayName = uri.getLastPathSegment();
            }
            if (displayName == null || displayName.trim().isEmpty()) {
                displayName = "shared_file_" + System.currentTimeMillis();
            }
            // Sanitize file name
            displayName = displayName.replaceAll("[\\\\/:*?\"<>|]", "_");

            File targetFile = new File(sharedDir, displayName);
            // Avoid overwriting existing files with same name
            if (targetFile.exists()) {
                String nameWithoutExt = displayName;
                String ext = "";
                int dot = displayName.lastIndexOf('.');
                if (dot > 0) {
                    nameWithoutExt = displayName.substring(0, dot);
                    ext = displayName.substring(dot);
                }
                targetFile = new File(sharedDir, nameWithoutExt + "_" + System.currentTimeMillis() + ext);
            }

            try (InputStream in = context.getContentResolver().openInputStream(uri);
                 FileOutputStream out = new FileOutputStream(targetFile)) {
                if (in != null) {
                    byte[] buf = new byte[65536];
                    int len;
                    while ((len = in.read(buf)) > 0) {
                        out.write(buf, 0, len);
                    }
                    out.flush();
                }
            }

            if (fileSize <= 0) {
                fileSize = targetFile.length();
            }

            String mimeType = context.getContentResolver().getType(uri);
            if (mimeType == null) {
                mimeType = "application/octet-stream";
            }

            WritableMap map = Arguments.createMap();
            map.putString("name", targetFile.getName());
            map.putString("path", targetFile.getAbsolutePath());
            map.putDouble("size", (double) fileSize);
            map.putString("mimeType", mimeType);
            map.putString("uri", uri.toString());
            return map;
        } catch (Throwable t) {
            Log.e(TAG, "copySingleUri error: " + uri, t);
            return null;
        }
    }

    /**
     * Process incoming Android SEND and SEND_MULTIPLE share intents from any app
     */
    public static void processShareIntent(Intent intent, Context context) {
        if (intent == null || context == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }

        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri streamUri = null;
            try {
                streamUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            } catch (Throwable ignored) {}
            if (streamUri != null) {
                uris.add(streamUri);
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            try {
                ArrayList<Uri> streamUris = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (streamUris != null) {
                    uris.addAll(streamUris);
                }
            } catch (Throwable ignored) {}
        }

        ClipData clipData = intent.getClipData();
        if (clipData != null) {
            for (int i = 0; i < clipData.getItemCount(); i++) {
                ClipData.Item item = clipData.getItemAt(i);
                if (item != null && item.getUri() != null && !uris.contains(item.getUri())) {
                    uris.add(item.getUri());
                }
            }
        }

        // Shared text fallback (e.g. sharing URL or note)
        String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);

        // Process files in a background worker thread to prevent UI freezing
        new Thread(() -> {
            try {
                File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                File sharedDir = new File(downloadsDir, "FyloShared");
                if (!sharedDir.exists()) {
                    sharedDir.mkdirs();
                }
                if (!sharedDir.canWrite()) {
                    File externalFiles = context.getExternalFilesDir(null);
                    sharedDir = new File(externalFiles != null ? externalFiles : context.getFilesDir(), "FyloShared");
                    sharedDir.mkdirs();
                }

                List<WritableMap> processedFiles = new ArrayList<>();

                for (Uri uri : uris) {
                    if (uri == null) continue;
                    WritableMap map = copySingleUri(uri, context, sharedDir);
                    if (map != null) {
                        processedFiles.add(map);
                    }
                }

                // If no file URIs but shared text was provided, create a text file or text item
                if (processedFiles.isEmpty() && sharedText != null && !sharedText.trim().isEmpty()) {
                    try {
                        String txtName = "shared_text_" + System.currentTimeMillis() + ".txt";
                        File txtFile = new File(sharedDir, txtName);
                        try (FileOutputStream fos = new FileOutputStream(txtFile)) {
                            fos.write(sharedText.getBytes(StandardCharsets.UTF_8));
                        }
                        WritableMap map = Arguments.createMap();
                        map.putString("name", txtName);
                        map.putString("path", txtFile.getAbsolutePath());
                        map.putDouble("size", (double) txtFile.length());
                        map.putString("mimeType", "text/plain");
                        map.putString("text", sharedText);
                        processedFiles.add(map);
                    } catch (Throwable t) {
                        Log.e(TAG, "Error saving shared text", t);
                    }
                }

                if (!processedFiles.isEmpty()) {
                    sPendingSharedFiles.addAll(processedFiles);

                    // Emit event to React Native JS if instance is active
                    if (sInstance != null && sInstance.reactContext != null) {
                        WritableArray eventArray = Arguments.createArray();
                        for (WritableMap item : processedFiles) {
                            WritableMap copy = Arguments.createMap();
                            copy.merge(item);
                            eventArray.pushMap(copy);
                        }
                        try {
                            sInstance.reactContext
                                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                                .emit("onFilesShared", eventArray);
                        } catch (Throwable t) {
                            Log.w(TAG, "Error emitting onFilesShared: " + t.getMessage());
                        }
                        try {
                            WritableArray eventArray2 = Arguments.createArray();
                            for (WritableMap item : processedFiles) {
                                WritableMap copy = Arguments.createMap();
                                copy.merge(item);
                                eventArray2.pushMap(copy);
                            }
                            sInstance.reactContext
                                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                                .emit("onDirectShare", eventArray2);
                        } catch (Throwable ignored) {}
                    }
                }
            } catch (Throwable t) {
                Log.e(TAG, "processShareIntent error", t);
            }
        }).start();
    }

    public static String getDeviceIpAddress() {
        try {
            List<NetworkInterface> interfaces = Collections.list(NetworkInterface.getNetworkInterfaces());
            String fallbackIp = null;
            for (NetworkInterface intf : interfaces) {
                if (intf == null || !intf.isUp() || intf.isLoopback()) continue;
                String name = intf.getName().toLowerCase();
                boolean isWirelessOrAp = name.startsWith("wlan") || name.contains("ap") || name.contains("softap") || name.contains("swlan") || name.contains("tether");
                List<InetAddress> addrs = Collections.list(intf.getInetAddresses());
                for (InetAddress addr : addrs) {
                    if (addr != null && !addr.isLoopbackAddress() && addr instanceof Inet4Address) {
                        String ip = addr.getHostAddress();
                        if (ip != null && !ip.startsWith("127.")) {
                            if (isWirelessOrAp) {
                                return ip;
                            }
                            if (fallbackIp == null) {
                                fallbackIp = ip;
                            }
                        }
                    }
                }
            }
            if (fallbackIp != null) return fallbackIp;
        } catch (Throwable ignored) {}
        return "127.0.0.1";
    }

    @ReactMethod
    public void getVideoThumbnail(String uriOrPath, String authToken, Promise promise) {
        if (uriOrPath == null || uriOrPath.trim().isEmpty()) {
            promise.resolve(null);
            return;
        }

        new Thread(() -> {
            try {
                Context context = getReactApplicationContext();
                File cacheDir = new File(context.getCacheDir(), "thumbs");
                if (!cacheDir.exists()) cacheDir.mkdirs();

                String cleanKey = "vt_" + Math.abs(uriOrPath.hashCode()) + ".jpg";
                File cacheFile = new File(cacheDir, cleanKey);
                if (cacheFile.exists() && cacheFile.length() > 0) {
                    promise.resolve("file://" + cacheFile.getAbsolutePath());
                    return;
                }

                Bitmap bitmap = null;
                if (uriOrPath.startsWith("http://") || uriOrPath.startsWith("https://")) {
                    MediaMetadataRetriever mmr = null;
                    try {
                        mmr = new MediaMetadataRetriever();
                        Map<String, String> headers = new HashMap<>();
                        if (authToken != null && !authToken.trim().isEmpty()) {
                            headers.put("X-Auth-Token", authToken.trim());
                        }
                        mmr.setDataSource(uriOrPath, headers);
                        bitmap = mmr.getFrameAtTime(1000000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                        if (bitmap == null) {
                            bitmap = mmr.getFrameAtTime(-1);
                        }
                    } catch (Throwable t) {
                        Log.w(TAG, "Remote video thumb error for " + uriOrPath + ": " + t.getMessage());
                    } finally {
                        if (mmr != null) {
                            try { mmr.release(); } catch (Throwable ignored) {}
                        }
                    }
                } else {
                    File file = new File(uriOrPath);
                    if (file.exists()) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            try {
                                bitmap = ThumbnailUtils.createVideoThumbnail(file, new android.util.Size(320, 320), null);
                            } catch (Throwable ignored) {}
                        }
                        if (bitmap == null) {
                            MediaMetadataRetriever mmr = null;
                            try {
                                mmr = new MediaMetadataRetriever();
                                mmr.setDataSource(file.getAbsolutePath());
                                bitmap = mmr.getFrameAtTime(1000000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                                if (bitmap == null) {
                                    bitmap = mmr.getFrameAtTime(-1);
                                }
                            } catch (Throwable ignored) {
                            } finally {
                                if (mmr != null) {
                                    try { mmr.release(); } catch (Throwable ignored) {}
                                }
                            }
                        }
                        if (bitmap == null) {
                            try {
                                bitmap = ThumbnailUtils.createVideoThumbnail(file.getAbsolutePath(), MediaStore.Video.Thumbnails.MINI_KIND);
                            } catch (Throwable ignored) {}
                        }
                    }
                }

                if (bitmap != null) {
                    try (FileOutputStream fos = new FileOutputStream(cacheFile)) {
                        bitmap.compress(Bitmap.CompressFormat.JPEG, 80, fos);
                    }
                    if (!bitmap.isRecycled()) {
                        bitmap.recycle();
                    }
                    promise.resolve("file://" + cacheFile.getAbsolutePath());
                } else {
                    promise.resolve(null);
                }
            } catch (Throwable t) {
                Log.w(TAG, "Error in getVideoThumbnail: " + t.getMessage());
                promise.resolve(null);
            }
        }).start();
    }

    @ReactMethod
    public void getSystemInsets(Promise promise) {
        SafePromise safePromise = new SafePromise(promise);
        try {
            Activity activity = getCurrentActivity();
            if (activity == null) {
                WritableMap map = Arguments.createMap();
                map.putDouble("statusBarHeight", 24);
                map.putDouble("navigationBarHeight", 0);
                safePromise.resolve(map);
                return;
            }

            float density = activity.getResources().getDisplayMetrics().density;
            if (density <= 0) density = 1.0f;

            int statusBarHeight = 0;
            int navBarHeight = 0;

            View decorView = activity.getWindow().getDecorView();
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(decorView);
            if (insets != null) {
                androidx.core.graphics.Insets barInsets = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars()
                );
                statusBarHeight = barInsets.top;
                navBarHeight = barInsets.bottom;
            }

            if (statusBarHeight <= 0) {
                int resourceId = activity.getResources().getIdentifier("status_bar_height", "dimen", "android");
                if (resourceId > 0) {
                    statusBarHeight = activity.getResources().getDimensionPixelSize(resourceId);
                }
            }
            if (navBarHeight <= 0) {
                int resourceId = activity.getResources().getIdentifier("navigation_bar_height", "dimen", "android");
                if (resourceId > 0) {
                    navBarHeight = activity.getResources().getDimensionPixelSize(resourceId);
                }
            }

            WritableMap map = Arguments.createMap();
            map.putDouble("statusBarHeight", statusBarHeight / density);
            map.putDouble("navigationBarHeight", navBarHeight / density);
            safePromise.resolve(map);
        } catch (Exception e) {
            safePromise.reject("INSETS_ERROR", e.getMessage());
        }
    }

    @ReactMethod
    public void setSystemUiMode(final boolean isDark, final boolean isImmersive, final Promise promise) {
        final SafePromise safePromise = new SafePromise(promise);
        final Activity activity = getCurrentActivity();
        if (activity == null) {
            safePromise.resolve(false);
            return;
        }

        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Window window = activity.getWindow();
                    View decorView = window.getDecorView();
                    WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decorView);

                    if (controller != null) {
                        if (isImmersive) {
                            controller.hide(WindowInsetsCompat.Type.systemBars());
                            controller.setSystemBarsBehavior(
                                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                            );
                        } else {
                            controller.show(WindowInsetsCompat.Type.systemBars());
                            controller.setAppearanceLightStatusBars(!isDark);
                            controller.setAppearanceLightNavigationBars(!isDark);
                        }
                    }

                    safePromise.resolve(true);
                } catch (Exception e) {
                    safePromise.reject("UI_MODE_ERROR", e.getMessage());
                }
            }
        });
    }

    @ReactMethod
    public void generateQrCode(final String content, final int size, final Promise promise) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    int qrSize = size > 0 ? size : 260;
                    QRCodeWriter writer = new QRCodeWriter();
                    BitMatrix bitMatrix = writer.encode(content, BarcodeFormat.QR_CODE, qrSize, qrSize);
                    int width = bitMatrix.getWidth();
                    int height = bitMatrix.getHeight();
                    Bitmap bmp = Bitmap.createBitmap(width, height, Bitmap.Config.RGB_565);
                    for (int x = 0; x < width; x++) {
                        for (int y = 0; y < height; y++) {
                            bmp.setPixel(x, y, bitMatrix.get(x, y) ? Color.BLACK : Color.WHITE);
                        }
                    }
                    ByteArrayOutputStream os = new ByteArrayOutputStream();
                    bmp.compress(Bitmap.CompressFormat.PNG, 100, os);
                    byte[] bytes = os.toByteArray();
                    String base64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
                    bmp.recycle();
                    promise.resolve("data:image/png;base64," + base64);
                } catch (Throwable t) {
                    Log.w(TAG, "generateQrCode error: " + t.getMessage());
                    promise.reject("QR_GEN_ERROR", t.getMessage());
                }
            }
        }).start();
    }

    // ==========================================
    // WebRTC Native Bridge via Headless WebView
    // ==========================================
    private WebView mWebBridgeView;
    private volatile boolean mIsWebBridgeReady = false;
    private volatile boolean mIsWebConnected = false;
    private String mActiveWebRemotePeer = null;

    // Incoming file assembly
    private String mCurrentInboundFileId = null;
    private String mCurrentInboundFileName = null;
    private long mCurrentInboundFileSize = 0;
    private long mCurrentInboundReceivedBytes = 0;
    private FileOutputStream mInboundFileOutputStream = null;
    private File mInboundTargetFile = null;
    private final List<Runnable> mPendingBridgeTasks = new ArrayList<>();

    private void ensureWebBridge(final Runnable onReady) {
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                if (mWebBridgeView == null) {
                    try {
                        mWebBridgeView = new WebView(reactContext);
                        WebSettings settings = mWebBridgeView.getSettings();
                        settings.setJavaScriptEnabled(true);
                        settings.setDomStorageEnabled(true);
                        settings.setAllowFileAccess(true);
                        settings.setAllowContentAccess(true);
                        settings.setAllowFileAccessFromFileURLs(true);
                        settings.setAllowUniversalAccessFromFileURLs(true);
                        settings.setDatabaseEnabled(true);
                        settings.setMediaPlaybackRequiresUserGesture(false);
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
                        }
                        mWebBridgeView.setWebChromeClient(new WebChromeClient() {
                            @Override
                            public void onPermissionRequest(final PermissionRequest request) {
                                try {
                                    request.grant(request.getResources());
                                } catch (Throwable t) {
                                    Log.e(TAG, "onPermissionRequest grant error: " + t.getMessage());
                                }
                            }
                            @Override
                            public boolean onConsoleMessage(ConsoleMessage cm) {
                                Log.d(TAG, "[WebRTCBridgeJS] " + (cm != null ? cm.message() : "") + " (line " + (cm != null ? cm.lineNumber() : 0) + ")");
                                return true;
                            }
                        });
                        mWebBridgeView.addJavascriptInterface(new WebBridgeInterface(), "AndroidBridge");
                        mWebBridgeView.loadUrl("file:///android_asset/webrtc_bridge.html");
                    } catch (Throwable t) {
                        Log.e(TAG, "Failed to initialize WebBridge WebView: " + t.getMessage(), t);
                    }
                }
                if (onReady != null) {
                    if (mIsWebBridgeReady) {
                        onReady.run();
                    } else {
                        synchronized (mPendingBridgeTasks) {
                            mPendingBridgeTasks.add(onReady);
                        }
                        // Fallback flush after 2.5s in case onBridgeReady callback was missed
                        new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                            @Override
                            public void run() {
                                flushPendingBridgeTasks();
                            }
                        }, 2500);
                    }
                }
            }
        });
    }

    private void flushPendingBridgeTasks() {
        List<Runnable> tasksToRun = new ArrayList<>();
        synchronized (mPendingBridgeTasks) {
            tasksToRun.addAll(mPendingBridgeTasks);
            mPendingBridgeTasks.clear();
        }
        for (Runnable r : tasksToRun) {
            try {
                r.run();
            } catch (Throwable t) {
                Log.e(TAG, "Error executing pending bridge task: " + t.getMessage(), t);
            }
        }
    }

    private class WebBridgeInterface {
        @JavascriptInterface
        public void onBridgeReady() {
            mIsWebBridgeReady = true;
            Log.d(TAG, "WebRTC bridge HTML ready");
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    flushPendingBridgeTasks();
                }
            });
        }

        @JavascriptInterface
        public void onLog(String msg) {
            Log.d(TAG, "[WebRTCBridgeJS] " + msg);
        }

        @JavascriptInterface
        public void onPeerReady(String peerId) {
            Log.d(TAG, "WebRTC Peer opened: " + peerId);
            WritableMap map = Arguments.createMap();
            map.putString("peerId", peerId);
            emitWebEvent("onWebPeerReady", map);
        }

        @JavascriptInterface
        public void onPeerConnected(String remotePeerId) {
            mIsWebConnected = true;
            mActiveWebRemotePeer = remotePeerId;
            Log.d(TAG, "WebRTC Peer connected: " + remotePeerId);
            WritableMap map = Arguments.createMap();
            map.putString("remotePeerId", remotePeerId);
            String pin = remotePeerId != null ? remotePeerId.replace("fylo-sharehub-", "").replace("fylo-phone-", "") : "";
            map.putString("pin", pin);
            emitWebEvent("onWebPeerConnected", map);
        }

        @JavascriptInterface
        public void onPeerDisconnected() {
            mIsWebConnected = false;
            mActiveWebRemotePeer = null;
            closeInboundFile();
            Log.d(TAG, "WebRTC Peer disconnected");
            emitWebEvent("onWebPeerDisconnected", Arguments.createMap());
        }

        @JavascriptInterface
        public void onPeerError(String error) {
            Log.w(TAG, "WebRTC Peer error: " + error);
            WritableMap map = Arguments.createMap();
            map.putString("error", error);
            emitWebEvent("onWebPeerError", map);
        }

        @JavascriptInterface
        public void onFileMeta(String fileId, String fileName, double fileSize, String mimeType) {
            try {
                closeInboundFile();
                mCurrentInboundFileId = fileId;
                mCurrentInboundFileName = fileName;
                mCurrentInboundFileSize = (long) fileSize;
                mCurrentInboundReceivedBytes = 0;

                File downloadsDir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Fylo");
                if (!downloadsDir.exists()) downloadsDir.mkdirs();

                String cleanName = (fileName != null && !fileName.isEmpty()) ? fileName.replaceAll("[\\\\/:*?\"<>|]", "_") : ("fylo_web_" + System.currentTimeMillis());
                mInboundTargetFile = new File(downloadsDir, cleanName);
                mInboundFileOutputStream = new FileOutputStream(mInboundTargetFile);

                WritableMap map = Arguments.createMap();
                map.putString("fileId", fileId);
                map.putString("name", cleanName);
                map.putDouble("size", fileSize);
                emitWebEvent("onWebFileReceiveStart", map);
            } catch (Throwable t) {
                Log.e(TAG, "Error starting inbound file: " + t.getMessage(), t);
                closeInboundFile();
            }
        }

        @JavascriptInterface
        public void onFileChunk(String base64Chunk) {
            if (mInboundFileOutputStream != null && base64Chunk != null) {
                try {
                    byte[] bytes = Base64.decode(base64Chunk, Base64.NO_WRAP);
                    mInboundFileOutputStream.write(bytes);
                    mCurrentInboundReceivedBytes += bytes.length;

                    WritableMap map = Arguments.createMap();
                    map.putString("fileId", mCurrentInboundFileId);
                    map.putDouble("receivedBytes", mCurrentInboundReceivedBytes);
                    map.putDouble("totalBytes", mCurrentInboundFileSize);
                    emitWebEvent("onWebReceiveProgress", map);
                } catch (Throwable t) {
                    Log.e(TAG, "Error writing inbound chunk: " + t.getMessage(), t);
                }
            }
        }

        @JavascriptInterface
        public void onFileComplete(String fileId) {
            try {
                if (mInboundFileOutputStream != null) {
                    mInboundFileOutputStream.flush();
                    mInboundFileOutputStream.close();
                    mInboundFileOutputStream = null;
                }
                if (mInboundTargetFile != null && mInboundTargetFile.exists()) {
                    try {
                        MediaScannerConnection.scanFile(reactContext, new String[]{ mInboundTargetFile.getAbsolutePath() }, null, null);
                    } catch (Throwable ignored) {}

                    WritableMap map = Arguments.createMap();
                    map.putString("fileId", fileId);
                    map.putString("name", mInboundTargetFile.getName());
                    map.putString("path", mInboundTargetFile.getAbsolutePath());
                    map.putDouble("size", mInboundTargetFile.length());
                    emitWebEvent("onWebFileReceived", map);
                }
            } catch (Throwable t) {
                Log.e(TAG, "Error completing inbound file: " + t.getMessage(), t);
            } finally {
                closeInboundFile();
            }
        }
    }

    private void closeInboundFile() {
        try {
            if (mInboundFileOutputStream != null) {
                mInboundFileOutputStream.close();
                mInboundFileOutputStream = null;
            }
        } catch (Throwable ignored) {}
        mCurrentInboundFileId = null;
        mCurrentInboundFileName = null;
        mInboundTargetFile = null;
    }

    private void emitWebEvent(String eventName, WritableMap params) {
        try {
            if (reactContext != null && reactContext.hasActiveReactInstance()) {
                reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                    .emit(eventName, params);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Failed to emit event " + eventName + ": " + t.getMessage());
        }
    }

    private String getFileMimeType(String path) {
        try {
            String ext = MimeTypeMap.getFileExtensionFromUrl(path);
            if (ext == null || ext.isEmpty()) {
                int i = path.lastIndexOf('.');
                if (i > 0) ext = path.substring(i + 1).toLowerCase();
            }
            if (ext != null) {
                String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
                if (mime != null) return mime;
            }
        } catch (Throwable ignored) {}
        return "application/octet-stream";
    }

    @ReactMethod
    public void initWebBridge(final Promise promise) {
        ensureWebBridge(new Runnable() {
            @Override
            public void run() {
                if (mWebBridgeView != null) {
                    mWebBridgeView.evaluateJavascript("window.initPeer();", null);
                }
                promise.resolve(true);
            }
        });
    }

    @ReactMethod
    public void connectWebPeer(final String remotePin, final Promise promise) {
        if (remotePin == null || remotePin.trim().isEmpty()) {
            promise.reject("INVALID_PIN", "PIN cannot be empty");
            return;
        }
        final String cleanPin = remotePin.trim();
        ensureWebBridge(new Runnable() {
            @Override
            public void run() {
                if (mWebBridgeView != null) {
                    String targetPeerId = "fylo-sharehub-" + cleanPin;
                    mWebBridgeView.evaluateJavascript("window.connectToPeer('" + targetPeerId + "');", null);
                    promise.resolve(true);
                } else {
                    promise.reject("BRIDGE_ERROR", "WebBridge is not ready");
                }
            }
        });
    }

    @ReactMethod
    public void disconnectWebSession(final Promise promise) {
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                if (mWebBridgeView != null) {
                    mWebBridgeView.evaluateJavascript("window.disconnectPeer();", null);
                }
                mIsWebConnected = false;
                mActiveWebRemotePeer = null;
                promise.resolve(true);
            }
        });
    }

    @ReactMethod
    public void sendWebFile(final String filePath, final Promise promise) {
        if (!mIsWebConnected || mWebBridgeView == null) {
            promise.reject("NOT_CONNECTED", "Web P2P session is not connected");
            return;
        }

        new Thread(new Runnable() {
            @Override
            public void run() {
                FileInputStream fis = null;
                try {
                    File file = new File(filePath);
                    if (!file.exists() || !file.canRead()) {
                        promise.reject("FILE_NOT_FOUND", "File does not exist or cannot be read: " + filePath);
                        return;
                    }

                    final String fileId = "web-" + System.currentTimeMillis() + "-" + (int)(Math.random() * 1000);
                    final String fileName = file.getName();
                    final long fileSize = file.length();
                    final String mimeType = getFileMimeType(filePath);

                    org.json.JSONObject metaObj = new org.json.JSONObject();
                    metaObj.put("type", "file-meta");
                    metaObj.put("fileId", fileId);
                    metaObj.put("name", fileName);
                    metaObj.put("size", fileSize);
                    metaObj.put("mimeType", mimeType);
                    final String metaJson = metaObj.toString();
                    final String base64Meta = Base64.encodeToString(metaJson.getBytes("UTF-8"), Base64.NO_WRAP);

                    final Handler mainHandler = new Handler(Looper.getMainLooper());
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            if (mWebBridgeView != null) {
                                mWebBridgeView.evaluateJavascript("window.sendMeta(decodeURIComponent(escape(window.atob('" + base64Meta + "'))));", null);
                            }
                        }
                    });

                    Thread.sleep(40);

                    fis = new FileInputStream(file);
                    byte[] buffer = new byte[64 * 1024];
                    int bytesRead;
                    long totalSent = 0;

                    while ((bytesRead = fis.read(buffer)) != -1) {
                        if (!mIsWebConnected) {
                            promise.reject("DISCONNECTED", "Connection dropped during transfer");
                            return;
                        }

                        byte[] chunk = bytesRead == buffer.length ? buffer : Arrays.copyOf(buffer, bytesRead);
                        final String base64Chunk = Base64.encodeToString(chunk, Base64.NO_WRAP);
                        totalSent += bytesRead;
                        final long currentTotal = totalSent;

                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                if (mWebBridgeView != null) {
                                    mWebBridgeView.evaluateJavascript("window.sendChunk('" + base64Chunk + "');", null);
                                }
                            }
                        });

                        WritableMap pMap = Arguments.createMap();
                        pMap.putString("fileId", fileId);
                        pMap.putDouble("sentBytes", currentTotal);
                        pMap.putDouble("totalBytes", fileSize);
                        emitWebEvent("onWebSendProgress", pMap);

                        Thread.sleep(8);
                    }

                    Thread.sleep(30);
                    org.json.JSONObject completeObj = new org.json.JSONObject();
                    completeObj.put("type", "file-complete");
                    completeObj.put("fileId", fileId);
                    final String completeJson = completeObj.toString();
                    final String base64Complete = Base64.encodeToString(completeJson.getBytes("UTF-8"), Base64.NO_WRAP);
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            if (mWebBridgeView != null) {
                                mWebBridgeView.evaluateJavascript("window.sendComplete(decodeURIComponent(escape(window.atob('" + base64Complete + "'))));", null);
                            }
                        }
                    });

                    WritableMap res = Arguments.createMap();
                    res.putBoolean("success", true);
                    res.putString("fileId", fileId);
                    res.putString("fileName", fileName);
                    res.putDouble("size", fileSize);
                    promise.resolve(res);

                } catch (Throwable t) {
                    Log.e(TAG, "sendWebFile failed: " + t.getMessage(), t);
                    promise.reject("SEND_ERROR", t.getMessage());
                } finally {
                    if (fis != null) {
                        try { fis.close(); } catch (Throwable ignored) {}
                    }
                }
            }
        }).start();
    }
}
