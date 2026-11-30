const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const qrcode = require('qrcode');
const archiver = require('archiver');
const http = require('http');
const dgram = require('dgram');
const { app: electronApp, BrowserWindow, ipcMain, dialog, clipboard, shell, Tray, Menu, Notification, nativeImage } = require('electron');

// Single-instance lock for Windows Tray & Startup
if (electronApp && typeof electronApp.requestSingleInstanceLock === 'function') {
    const gotTheLock = electronApp.requestSingleInstanceLock();
    if (!gotTheLock) {
        console.log('[Fylo] Another instance is already running. Handing over and exiting.');
        electronApp.quit();
    } else {
        electronApp.on('second-instance', () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                if (!mainWindow.isVisible()) mainWindow.show();
                if (mainWindow.isMinimized()) mainWindow.restore();
                mainWindow.focus();
                wakeServerFromDormancy('Second instance opened');
            }
        });
    }
}

const app = express();
const PORT = 3000;
const pkgJson = require('./package.json');
const APP_VERSION = pkgJson.version || '4.2.0';
let secretToken;
const tokenPath = path.join(os.homedir(), '.fylo-token');
try {
    if (fs.existsSync(tokenPath)) {
        secretToken = fs.readFileSync(tokenPath, 'utf8').trim();
    } else {
        secretToken = crypto.randomBytes(16).toString('hex');
        fs.writeFileSync(tokenPath, secretToken, 'utf8');
    }
} catch (e) {
    secretToken = crypto.randomBytes(16).toString('hex');
}

let adminPassword = "fylo";
const adminPassPath = path.join(os.homedir(), '.fylo-admin');
try {
    if (fs.existsSync(adminPassPath)) {
        adminPassword = fs.readFileSync(adminPassPath, 'utf8').trim();
    } else {
        fs.writeFileSync(adminPassPath, adminPassword, 'utf8');
    }
} catch (e) {}

// System Settings (Startup, Tray, Standby Power Mode)
const SETTINGS_PATH = path.join(os.homedir(), '.fylo-settings.json');
let systemSettings = {
    startOnBoot: false,
    startMinimized: false,
    dormantMode: true
};

function loadSystemSettings() {
    try {
        if (fs.existsSync(SETTINGS_PATH)) {
            const data = fs.readFileSync(SETTINGS_PATH, 'utf8');
            systemSettings = { ...systemSettings, ...JSON.parse(data) };
        }
    } catch (e) {
        console.warn('[Settings] Failed to load settings:', e.message);
    }
}

function persistSystemSettings(newSettings) {
    if (newSettings && typeof newSettings === 'object') {
        systemSettings = { ...systemSettings, ...newSettings };
    }
    try {
        fs.writeFileSync(SETTINGS_PATH, JSON.stringify(systemSettings, null, 2), 'utf8');
    } catch (e) {
        console.warn('[Settings] Failed to save settings:', e.message);
    }
    applyStartupSettings(systemSettings);
}

function applyStartupSettings(settings) {
    if (electronApp && typeof electronApp.setLoginItemSettings === 'function') {
        try {
            electronApp.setLoginItemSettings({
                openAtLogin: !!settings.startOnBoot,
                openAsHidden: !!settings.startMinimized,
                args: settings.startMinimized ? ['--hidden'] : []
            });
            console.log(`[Startup] setLoginItemSettings: openAtLogin=${!!settings.startOnBoot}, openAsHidden=${!!settings.startMinimized}`);
        } catch (e) {
            console.warn('[Startup] Failed to apply setLoginItemSettings:', e.message);
        }
    }
}

loadSystemSettings();

app.use(express.json());

let clipboardText = "";
let clipboardUpdatedBy = "";
let maxFileSizeMB = 500;
let devices = {};
let blockedDevices = {};
let mobileDevices = {};
let fileRegistry = [];
let pendingDownloads = {};
let streamRequests = new Set();
let webrtcSessions = {};
let downloadFolder = path.join(os.homedir(), 'Downloads');

const SAVED_DEVICES_PATH = path.join(os.homedir(), '.fylo-devices.json');
let savedDevices = {};
let currentWebPin = '';
let authorizedDevices = {};
let pendingAuthRequests = {};

function refreshAuthorizedDevices() {
    for (const [id, dev] of Object.entries(savedDevices)) {
        if (dev && dev.authorized !== false && !dev.blocked) {
            authorizedDevices[id] = true;
            const cleanIp = (dev.ip || '').replace(/^::ffff:/, '').trim();
            if (cleanIp) authorizedDevices[cleanIp] = true;
        }
    }
}

function isClientAuthorized(req) {
    if (isLocalHostIp(req.ip)) return true;
    const cleanIp = (req.socket.remoteAddress || req.ip || '').replace(/^::ffff:/, '').trim();
    if (authorizedDevices[cleanIp]) return true;

    const cookies = parseCookies(req);
    const token = (req.query.auth || req.query.token || req.headers['x-auth-token'] || req.headers['authorization'] || cookies['fylo_session'] || '').replace('Bearer ', '').trim();
    const devId = (req.query.deviceId || req.headers['x-device-id'] || '').trim();

    if (devId && authorizedDevices[devId]) return true;
    if (token && token === secretToken && savedDevices[cleanIp]?.authorized !== false) return true;
    return false;
}

function requireClientAuthorized(req, res, next) {
    if (isClientAuthorized(req)) return next();
    const cleanIp = (req.socket.remoteAddress || req.ip || '').replace(/^::ffff:/, '').trim();
    const devName = req.query.deviceName || req.headers['x-device-name'] || (mobileDevices[cleanIp]?.name) || (devices[cleanIp]?.name) || 'Remote Device';
    const devModel = req.query.model || req.headers['x-device-model'] || (mobileDevices[cleanIp]?.model) || 'LAN Client';

    pendingAuthRequests[cleanIp] = {
        id: cleanIp,
        ip: cleanIp,
        name: devName,
        model: devModel,
        requestedAt: Date.now(),
        endpoint: req.originalUrl
    };

    if (mainWindow && mainWindow.webContents) {
        mainWindow.webContents.send('security-auth-request', pendingAuthRequests[cleanIp]);
    }

    return res.status(403).json({
        securityRequired: true,
        error: 'Device authorization required by PC host. Please confirm on PC.',
        clientIp: cleanIp
    });
}

function deduplicateSavedDevices() {
    const seen = new Map();
    const clean = {};
    for (const [id, dev] of Object.entries(savedDevices)) {
        if (!dev) continue;
        // Fingerprint by clean IP or by (model + name)
        const cleanIp = (dev.ip || '').replace(/^::ffff:/, '').trim();
        const key = cleanIp || `${dev.model || ''}_${dev.name || ''}` || id;
        if (seen.has(key)) {
            const existingId = seen.get(key);
            // Retain the one with more recent activity or lastSeen
            if ((dev.lastSeen || 0) > (clean[existingId]?.lastSeen || 0)) {
                delete clean[existingId];
                clean[id] = dev;
                seen.set(key, id);
            }
        } else {
            clean[id] = dev;
            seen.set(key, id);
        }
    }
    savedDevices = clean;
}

function loadSavedDevices() {
    try {
        if (fs.existsSync(SAVED_DEVICES_PATH)) {
            const data = fs.readFileSync(SAVED_DEVICES_PATH, 'utf8');
            savedDevices = JSON.parse(data) || {};
            deduplicateSavedDevices();
            persistSavedDevices();
        }
    } catch (e) {
        console.warn('[Saved Devices] Error reading .fylo-devices.json:', e.message);
        savedDevices = {};
    }
}

function persistSavedDevices() {
    try {
        deduplicateSavedDevices();
        fs.writeFileSync(SAVED_DEVICES_PATH, JSON.stringify(savedDevices, null, 2), 'utf8');
    } catch (e) {
        console.warn('[Saved Devices] Error writing .fylo-devices.json:', e.message);
    }
}

loadSavedDevices();
refreshAuthorizedDevices();

function probeAndActivateDevice(device) {
    return new Promise((resolve) => {
        if (!device || !device.ip || !device.port) return resolve(false);
        const probeUrl = `http://${device.ip}:${device.port}/api/info?auth=${secretToken}`;
        const probeReq = http.get(probeUrl, (pRes) => {
            if (pRes.statusCode === 200) {
                let pData = '';
                pRes.on('data', c => pData += c);
                pRes.on('end', () => {
                    try {
                        const parsed = JSON.parse(pData);
                        const phoneName = parsed.name || device.name || device.model || 'Android Phone';
                        const phoneModel = parsed.model || device.model || 'Android Device';
                        mobileDevices[device.id] = {
                            id: device.id,
                            name: phoneName,
                            model: phoneModel,
                            ip: device.ip,
                            port: device.port,
                            readOnly: parsed.readOnly !== undefined ? parsed.readOnly : (device.readOnly !== undefined ? device.readOnly : false),
                            allowFullPhoneAccess: parsed.allowFullPhoneAccess !== undefined ? !!parsed.allowFullPhoneAccess : true,
                            storage: parsed.storage || device.storage || { total: 0, free: 0 },
                            battery: parsed.battery !== undefined ? parsed.battery : null,
                            lastActive: Date.now()
                        };
                        devices[device.id] = {
                            id: device.id,
                            name: phoneName,
                            kind: 'android',
                            isHost: false,
                            lastActive: Date.now()
                        };
                        if (savedDevices[device.id]) {
                            savedDevices[device.id].name = phoneName;
                            savedDevices[device.id].model = phoneModel;
                            savedDevices[device.id].lastSeen = Date.now();
                            persistSavedDevices();
                        }
                        authorizedDevices[device.id] = true;
                        if (device.ip) authorizedDevices[device.ip] = true;
                        if (typeof wakeServerFromDormancy === 'function') {
                            wakeServerFromDormancy(phoneName);
                        }
                        console.log(`[AutoConnect] Successfully linked device: ${phoneName} (${device.ip}:${device.port})`);
                        resolve(true);
                    } catch (e) {
                        resolve(false);
                    }
                });
            } else {
                resolve(false);
            }
        });
        probeReq.on('error', () => resolve(false));
        probeReq.setTimeout(2500, () => {
            probeReq.destroy();
            resolve(false);
        });
    });
}

function getLocalIp() {
    const interfaces = os.networkInterfaces();
    
    // Pass 1: Look specifically for Windows Mobile Hotspot signatures (e.g., standard IPs or Wi-Fi Direct names containing '*')
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                const isHotspotIp = iface.address === '192.168.137.1' || iface.address === '192.168.173.1';
                const isVirtualAdapter = name.includes('*');
                if (isHotspotIp || isVirtualAdapter) {
                    return iface.address;
                }
            }
        }
    }

    // Pass 2: Fallback to the first non-internal IPv4 interface
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return '127.0.0.1';
}

let selectedIp = null;

function getActiveIp() {
    return selectedIp || getLocalIp();
}

function getSecureAccessUrl() {
    return `http://${getActiveIp()}:${PORT}/?auth=${secretToken}`;
}

function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader) return cookies;
    cookieHeader.split(';').forEach(cookie => {
        const [key, value] = cookie.split('=');
        if (key && value) cookies[key.trim()] = value.trim();
    });
    return cookies;
}

function isLocalHostIp(ip) {
    if (!ip) return false;
    let cleanIp = ip.trim();
    if (cleanIp.startsWith('::ffff:')) cleanIp = cleanIp.substring(7);
    if (cleanIp === '127.0.0.1' || cleanIp === 'localhost' || ip === '::1') return true;
    const activeIp = (getActiveIp() || '').trim();
    const baselineIp = (getLocalIp() || '').trim();
    if (cleanIp === activeIp || cleanIp === baselineIp) return true;
    return false;
}

function parseDeviceDetails(userAgent = '', customName = '') {
    if (customName && typeof customName === 'string' && customName.trim()) {
        const trimmed = customName.trim();
        const isIos = /iphone|ipad|ipod/i.test(userAgent);
        const isAndroid = /android/i.test(userAgent);
        const isMobile = isIos || isAndroid || /mobile|tablet/i.test(userAgent);
        return {
            name: trimmed,
            kind: isIos ? 'ios' : (isAndroid ? 'android' : (isMobile ? 'mobile' : 'desktop')),
            model: trimmed
        };
    }

    const ua = userAgent || '';
    let kind = 'desktop';
    let baseModel = '';

    const isIos = /iphone|ipad|ipod/i.test(ua);
    const isAndroid = /android/i.test(ua);
    const isMobile = isIos || isAndroid || /mobile|tablet/i.test(ua);

    if (isIos) {
        kind = 'ios';
        if (/iphone/i.test(ua)) baseModel = 'iPhone';
        else if (/ipad/i.test(ua)) baseModel = 'iPad';
        else if (/ipod/i.test(ua)) baseModel = 'iPod';
        else baseModel = 'Apple iOS Device';
    } else if (isAndroid) {
        kind = 'android';
        
        // Samsung SM- Model Code Lookup
        const smMatch = ua.match(/SM-([A-Z0-9]+)/i);
        if (smMatch) {
            const smCode = ('SM-' + smMatch[1]).toUpperCase();
            if (smCode.startsWith('SM-S928')) baseModel = 'Samsung Galaxy S24 Ultra';
            else if (smCode.startsWith('SM-S926')) baseModel = 'Samsung Galaxy S24+';
            else if (smCode.startsWith('SM-S921')) baseModel = 'Samsung Galaxy S24';
            else if (smCode.startsWith('SM-S918')) baseModel = 'Samsung Galaxy S23 Ultra';
            else if (smCode.startsWith('SM-S916')) baseModel = 'Samsung Galaxy S23+';
            else if (smCode.startsWith('SM-S911')) baseModel = 'Samsung Galaxy S23';
            else if (smCode.startsWith('SM-S908')) baseModel = 'Samsung Galaxy S22 Ultra';
            else if (smCode.startsWith('SM-S906')) baseModel = 'Samsung Galaxy S22+';
            else if (smCode.startsWith('SM-S901')) baseModel = 'Samsung Galaxy S22';
            else if (smCode.startsWith('SM-G998')) baseModel = 'Samsung Galaxy S21 Ultra';
            else if (smCode.startsWith('SM-G996')) baseModel = 'Samsung Galaxy S21+';
            else if (smCode.startsWith('SM-G991')) baseModel = 'Samsung Galaxy S21';
            else if (smCode.startsWith('SM-G990')) baseModel = 'Samsung Galaxy S21 FE';
            else if (smCode.startsWith('SM-G988')) baseModel = 'Samsung Galaxy S20 Ultra';
            else if (smCode.startsWith('SM-G986')) baseModel = 'Samsung Galaxy S20+';
            else if (smCode.startsWith('SM-G980') || smCode.startsWith('SM-G981')) baseModel = 'Samsung Galaxy S20';
            else if (smCode.startsWith('SM-G975')) baseModel = 'Samsung Galaxy S10+';
            else if (smCode.startsWith('SM-G973')) baseModel = 'Samsung Galaxy S10';
            else if (smCode.startsWith('SM-G970')) baseModel = 'Samsung Galaxy S10e';
            else if (smCode.startsWith('SM-F946')) baseModel = 'Samsung Galaxy Z Fold 5';
            else if (smCode.startsWith('SM-F936')) baseModel = 'Samsung Galaxy Z Fold 4';
            else if (smCode.startsWith('SM-F926')) baseModel = 'Samsung Galaxy Z Fold 3';
            else if (smCode.startsWith('SM-F731')) baseModel = 'Samsung Galaxy Z Flip 5';
            else if (smCode.startsWith('SM-F721')) baseModel = 'Samsung Galaxy Z Flip 4';
            else if (smCode.startsWith('SM-F711')) baseModel = 'Samsung Galaxy Z Flip 3';
            else if (smCode.startsWith('SM-N986')) baseModel = 'Samsung Galaxy Note 20 Ultra';
            else if (smCode.startsWith('SM-N98')) baseModel = 'Samsung Galaxy Note 20';
            else if (smCode.startsWith('SM-N97')) baseModel = 'Samsung Galaxy Note 10';
            else if (smCode.startsWith('SM-A546')) baseModel = 'Samsung Galaxy A54';
            else if (smCode.startsWith('SM-A536')) baseModel = 'Samsung Galaxy A53';
            else if (smCode.startsWith('SM-A52')) baseModel = 'Samsung Galaxy A52';
            else if (smCode.startsWith('SM-A51')) baseModel = 'Samsung Galaxy A51';
            else if (smCode.startsWith('SM-A34')) baseModel = 'Samsung Galaxy A34';
            else if (smCode.startsWith('SM-A33')) baseModel = 'Samsung Galaxy A33';
            else if (smCode.startsWith('SM-S')) baseModel = 'Samsung Galaxy S-Series';
            else if (smCode.startsWith('SM-A')) baseModel = 'Samsung Galaxy A-Series';
            else if (smCode.startsWith('SM-M')) baseModel = 'Samsung Galaxy M-Series';
            else if (smCode.startsWith('SM-F')) baseModel = 'Samsung Galaxy Z Series';
            else if (smCode.startsWith('SM-T')) baseModel = 'Samsung Galaxy Tab';
            else baseModel = `Samsung ${smCode}`;
        }

        // Google Pixel
        if (!baseModel) {
            const pixelMatch = ua.match(/Pixel\s*([0-9a-zA-Z\s]+?)(?=\sBuild|\s*;\s*|\)|\/|$)/i);
            if (pixelMatch) baseModel = `Google Pixel ${pixelMatch[1].trim()}`;
        }

        // OnePlus
        if (!baseModel) {
            const opMatch = ua.match(/(?:OnePlus|ONEPLUS)\s*([0-9a-zA-Z\s+]+?)(?=\sBuild|\s*;\s*|\)|\/|$)/i);
            if (opMatch) baseModel = `OnePlus ${opMatch[1].trim()}`;
            else if (/OnePlus/i.test(ua)) baseModel = 'OnePlus Phone';
        }

        // Xiaomi / Redmi / POCO
        if (!baseModel) {
            const redmiMatch = ua.match(/Redmi\s*([0-9a-zA-Z\s]+?)(?=\sBuild|\s*;\s*|\)|\/|$)/i);
            if (redmiMatch) baseModel = `Redmi ${redmiMatch[1].trim()}`;
            else {
                const pocoMatch = ua.match(/POCO\s*([0-9a-zA-Z\s]+?)(?=\sBuild|\s*;\s*|\)|\/|$)/i);
                if (pocoMatch) baseModel = `POCO ${pocoMatch[1].trim()}`;
                else {
                    const miMatch = ua.match(/(?:Xiaomi|Mi)\s*([0-9a-zA-Z\s]+?)(?=\sBuild|\s*;\s*|\)|\/|$)/i);
                    if (miMatch) baseModel = `Xiaomi ${miMatch[1].trim()}`;
                }
            }
        }

        // Motorola
        if (!baseModel) {
            const motoMatch = ua.match(/moto\s*([0-9a-zA-Z\s]+?)(?=\sBuild|\s*;\s*|\)|\/|$)/i);
            if (motoMatch) baseModel = `Motorola ${motoMatch[1].trim()}`;
        }

        // OPPO / Vivo / Realme
        if (!baseModel) {
            const realmeMatch = ua.match(/Realme\s*([0-9a-zA-Z\s]+?)(?=\sBuild|\s*;\s*|\)|\/|$)/i);
            if (realmeMatch) baseModel = `Realme ${realmeMatch[1].trim()}`;
            else {
                const oppoMatch = ua.match(/OPPO\s*([0-9a-zA-Z\s]+?)(?=\sBuild|\s*;\s*|\)|\/|$)/i);
                if (oppoMatch) baseModel = `OPPO ${oppoMatch[1].trim()}`;
                else {
                    const vivoMatch = ua.match(/vivo\s*([0-9a-zA-Z\s]+?)(?=\sBuild|\s*;\s*|\)|\/|$)/i);
                    if (vivoMatch) baseModel = `Vivo ${vivoMatch[1].trim()}`;
                }
            }
        }

        // Fallback Android model extraction
        if (!baseModel) {
            const uaMatch = ua.match(/Android[^;]+;\s*([^;\)]+)/i);
            if (uaMatch && uaMatch[1]) {
                const rawModel = uaMatch[1].replace(/Build\/.*$/i, '').trim();
                if (rawModel && rawModel.length < 35 && !rawModel.toLowerCase().startsWith('wv') && rawModel !== 'K') {
                    baseModel = rawModel;
                }
            }
        }

        if (!baseModel) baseModel = 'Android Phone';
    } else if (isMobile) {
        kind = 'mobile';
        baseModel = 'Mobile Device';
    } else {
        kind = 'desktop';
        baseModel = 'PC Browser';
    }

    const detectedModelName = `${baseModel} (Web Companion)`;
    return { name: detectedModelName, kind, model: baseModel };
}

app.use((req, res, next) => {
    if (req.socket) req.socket.setNoDelay(true);

    // High performance CORS headers for LAN/Mobile communication
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Auth-Token, X-Session-Id, X-Client-Name, Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, Content-Disposition');

    if (req.method === 'OPTIONS') {
        return res.sendStatus(204);
    }

    const cookies = parseCookies(req.headers.cookie);
    let sessionId = req.headers['x-session-id'] ||
                    req.headers['session-id'] ||
                    (req.query && (req.query['x-session-id'] || req.query.sessionId || req.query.session || req.query.deviceId)) ||
                    (cookies && (cookies['x-session-id'] || cookies['fylo_session_id'] || cookies['sessionId'] || cookies['deviceId'])) ||
                    (req.body && (req.body.sessionId || req.body['x-session-id'] || req.body.deviceId)) ||
                    '';

    const isHost = isLocalHostIp(req.ip);

    if (!sessionId) {
        if (!isHost) {
            sessionId = 'client_' + req.ip.replace(/[^a-zA-Z0-9]/g, '_');
            res.setHeader('Set-Cookie', `fylo_session_id=${sessionId}; Path=/; SameSite=Lax`);
        } else {
            sessionId = 'host_pc';
        }
    }
    sessionId = String(sessionId).trim();
    req.sessionId = sessionId;

    // Device registration in middleware:
    // When ANY request arrives from a non-host IP with x-session-id (or query or cookie),
    // immediately record/update devices[sessionId]. Never skip this, even for public APIs!
    if (!isHost && sessionId) {
        if (blockedDevices[sessionId]) {
            return res.status(403).json({ error: 'kicked' });
        }

        const existingDev = devices[sessionId];
        const clientNameHeader = req.headers['x-client-name'];
        let customName = '';
        if (clientNameHeader) {
            try { customName = decodeURIComponent(clientNameHeader).trim(); } catch (e) {}
        } else if (existingDev && existingDev.name && !existingDev.name.includes('(Web Companion)') && existingDev.name !== 'Mobile Companion') {
            customName = existingDev.name;
        }

        const detected = parseDeviceDetails(req.headers['user-agent'] || '', customName);
        const detectedModelName = customName || detected.name;
        const detectedKind = detected.kind;
        const isNative = !!(mobileDevices[sessionId]);

        devices[sessionId] = {
            id: sessionId,
            ip: req.ip,
            name: isNative ? (mobileDevices[sessionId].name || detectedModelName) : (detectedModelName || 'Mobile Companion'),
            kind: isNative ? 'android' : detectedKind,
            isHost: false,
            lastActive: Date.now(),
            isWebClient: !isNative,
            model: isNative ? (mobileDevices[sessionId].model || detected.model) : (detected.model || 'Web Companion')
        };

        if (isNative && mobileDevices[sessionId]) {
            mobileDevices[sessionId].lastActive = Date.now();
        }
    }

    if (isHost) {
        return next();
    }

    // Admin Security Lockdown: Remote clients must NEVER be allowed to access admin management endpoints
    if (!isHost && req.path.startsWith('/api/admin')) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }

    // Public / Handshake API endpoints that must be reachable by mobile apps and clients without prior session cookie
    const isPublicApi = req.path.startsWith('/api/mobile/') ||
                        req.path.startsWith('/api/pc/explorer') ||
                        req.path.startsWith('/api/download') ||
                        req.path === '/api/files' ||
                        req.path.startsWith('/api/files/') ||
                        req.path === '/api/clipboard' ||
                        req.path === '/api/qrcode' ||
                        req.path === '/api/connection-info' ||
                        req.path === '/api/network-url' ||
                        req.path === '/api/network-interfaces' ||
                        req.path === '/api/heartbeat' ||
                        req.path === '/api/me' ||
                        req.path === '/fylo.apk' ||
                        req.path === '/api/apk/download';

    if (isPublicApi) {
        return next();
    }

    const urlToken = req.query.auth;
    const sessionToken = cookies['fylo_session'];
    const headerToken = req.headers['x-auth-token'] || req.headers['authorization'];

    const isTokenMatch = (urlToken && (urlToken === secretToken || (currentWebPin && urlToken === currentWebPin)));
    if (isTokenMatch) {
        const newSessionId = sessionId || (crypto.randomBytes(8).toString('hex') + Date.now().toString(36));
        res.setHeader('Set-Cookie', [
            `fylo_session=${secretToken}; Path=/; HttpOnly; Max-Age=86400`,
            `fylo_session_id=${newSessionId}; Path=/; Max-Age=86400`
        ]);
        const detected = parseDeviceDetails(req.headers['user-agent'] || '');
        devices[newSessionId] = {
            id: newSessionId,
            ip: req.ip,
            name: detected.name || 'Mobile Companion',
            kind: detected.kind,
            isHost: false,
            lastActive: Date.now(),
            isWebClient: true,
            model: detected.model || 'Web Companion'
        };
        return res.redirect('/');
    }

    if (sessionToken === secretToken || (currentWebPin && sessionToken === currentWebPin) || headerToken === secretToken || (headerToken && headerToken.includes(secretToken)) || (currentWebPin && headerToken && headerToken.includes(currentWebPin))) {
        return next();
    }

    // Friendly, beautiful landing page if accessing web UI without token
    return res.status(403).send(`
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>Fylo - Pair Device</title>
            <style>
                body { background: #090d16; color: #ffffff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }
                .card { background: #0e1726; border: 1px solid rgba(255,255,255,0.08); border-radius: 20px; padding: 32px; max-width: 420px; width: 100%; text-align: center; box-shadow: 0 20px 40px rgba(0,0,0,0.5); }
                h2 { color: #06b6d4; margin-top: 0; font-size: 24px; font-weight: 800; }
                p { color: #94a3b8; font-size: 14px; line-height: 1.6; }
                .token-form { margin-top: 24px; display: flex; flex-direction: column; gap: 12px; }
                input { background: #090d16; border: 1px solid rgba(255,255,255,0.15); border-radius: 12px; padding: 12px 16px; color: #fff; font-size: 15px; outline: none; }
                input:focus { border-color: #06b6d4; }
                button { background: #06b6d4; color: #000; font-weight: 700; border: none; border-radius: 12px; padding: 14px; font-size: 15px; cursor: pointer; transition: transform 0.15s cubic-bezier(0.34, 1.56, 0.64, 1); }
                button:hover { transform: scale(1.02); }
                .tip { font-size: 12px; color: #64748b; margin-top: 16px; }
            </style>
        </head>
        <body>
            <div class="card">
                <h2>⚡ Pair with Fylo PC</h2>
                <p>To connect this browser to your Fylo host, please scan the QR code displayed on your PC screen, or enter the connection token below:</p>
                <form class="token-form" method="GET" action="/">
                    <input type="text" name="auth" placeholder="Enter 6-digit Web PIN or Token..." required autofocus />
                    <button type="submit">Connect & Share Files</button>
                </form>
                <div class="tip">💡 Tip: You can also use the Fylo Android App for seamless 1-tap connection.</div>
            </div>
        </body>
        </html>
    `);
});

app.get('/', (req, res) => {
    try {
        const basePath = (electronApp && typeof electronApp.getAppPath === 'function') ? electronApp.getAppPath() : __dirname;
        const htmlPath = path.join(basePath, 'public', 'index.html');
        const html = fs.readFileSync(htmlPath, 'utf8');
        res.send(html);
    } catch (err) {
        res.status(500).send('Internal Server Error: Missing interface payload asset.');
    }
});

app.get('/web-sharehub.html', (req, res) => {
    try {
        const basePath = (electronApp && typeof electronApp.getAppPath === 'function') ? electronApp.getAppPath() : __dirname;
        const htmlPath = path.join(basePath, 'public', 'web-sharehub.html');
        if (fs.existsSync(htmlPath)) {
            return res.sendFile(htmlPath);
        }
        res.status(404).send('Web ShareHub asset not found');
    } catch (err) {
        res.status(500).send('Internal Server Error loading Web ShareHub');
    }
});

// Serve other public assets safely
// Web PIN sync endpoints
app.post('/api/web-pin', (req, res) => {
    const pin = (req.body && req.body.pin) ? String(req.body.pin).trim() : '';
    if (pin && /^\d{6}$/.test(pin)) {
        currentWebPin = pin;
    }
    res.json({ success: true, pin: currentWebPin });
});

app.get('/api/web-pin', (req, res) => {
    res.json({ pin: currentWebPin });
});

// Device Security Authorization Endpoints
app.get('/api/security/pending', (req, res) => {
    res.json({ pending: Object.values(pendingAuthRequests) });
});

app.post('/api/security/authorize', (req, res) => {
    const { id, ip, allow, remember } = req.body;
    const targetKey = (ip || id || '').replace(/^::ffff:/, '').trim();
    if (!targetKey) return res.status(400).json({ error: 'Missing target identifier' });

    const pending = pendingAuthRequests[targetKey];
    delete pendingAuthRequests[targetKey];

    if (allow) {
        authorizedDevices[targetKey] = true;
        if (id) authorizedDevices[id] = true;
        if (remember) {
            savedDevices[targetKey] = {
                id: id || targetKey,
                name: pending?.name || 'Authorized Device',
                model: pending?.model || 'Device',
                ip: targetKey,
                authorized: true,
                trusted: true,
                lastSeen: Date.now(),
                autoConnect: true
            };
            persistSavedDevices();
        }
        console.log(`[Security] Authorized device ${targetKey} (${pending?.name || ''}), remember=${!!remember}`);
        return res.json({ success: true, message: 'Device authorized' });
    } else {
        delete authorizedDevices[targetKey];
        if (id) delete authorizedDevices[id];
        blockedDevices[targetKey] = Date.now();
        console.log(`[Security] Denied/blocked device ${targetKey}`);
        return res.json({ success: true, message: 'Device denied' });
    }
});

// Local WebRTC Signaling Room Fallback (100% offline LAN P2P)
let localSignalingRooms = {};

app.post('/api/webrtc/room/:pin/signal', (req, res) => {
    const pin = req.params.pin;
    const { peerId, signal } = req.body;
    if (!localSignalingRooms[pin]) {
        localSignalingRooms[pin] = { signals: [], updatedAt: Date.now() };
    }
    localSignalingRooms[pin].signals.push({
        from: peerId,
        signal: signal,
        timestamp: Date.now()
    });
    localSignalingRooms[pin].updatedAt = Date.now();
    // Prune old signals (> 60s)
    if (localSignalingRooms[pin].signals.length > 50) {
        localSignalingRooms[pin].signals = localSignalingRooms[pin].signals.slice(-30);
    }
    res.json({ success: true });
});

app.get('/api/webrtc/room/:pin/signals', (req, res) => {
    const pin = req.params.pin;
    const peerId = req.query.peer;
    const since = parseInt(req.query.since || '0', 10);
    const room = localSignalingRooms[pin];
    if (!room) {
        return res.json({ signals: [] });
    }
    const filtered = room.signals.filter(s => s.from !== peerId && s.timestamp > since);
    res.json({ signals: filtered, now: Date.now() });
});

app.delete('/api/webrtc/room/:pin', (req, res) => {
    delete localSignalingRooms[req.params.pin];
    res.json({ success: true });
});

const publicDir = (electronApp && typeof electronApp.getAppPath === 'function') 
    ? path.join(electronApp.getAppPath(), 'public') 
    : path.join(__dirname, 'public');
app.use(express.static(publicDir));

app.get('/api/me', (req, res) => {
    const isHost = isLocalHostIp(req.ip);
    res.json({ isHost });
});

app.get('/api/qrcode', (req, res) => {
    let accessUrl = getSecureAccessUrl();
    if (req.query.webpin && /^\d{6}$/.test(String(req.query.webpin).trim())) {
        const cleanPin = String(req.query.webpin).trim();
        accessUrl += (accessUrl.includes('?') ? '&' : '?') + 'webpin=' + encodeURIComponent(cleanPin);
    }
    qrcode.toString(accessUrl, { type: 'svg', margin: 1 }, (err, svg) => {
        if (err) return res.status(500).send('');
        res.type('image/svg+xml').send(svg);
    });
});

const { execSync } = require('child_process');

function getNetworkName(ip) {
    if (ip === '192.168.137.1' || ip === '192.168.173.1') {
        return 'Mobile Hotspot';
    }
    
    if (process.platform === 'win32') {
        try {
            const stdout = execSync('netsh wlan show interfaces', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
            const line = stdout.split('\n').find(l => l.includes('SSID') && !l.includes('BSSID'));
            if (line) {
                const parts = line.split(':');
                if (parts.length > 1) {
                    return `Wi-Fi (${parts[1].trim()})`;
                }
            }
        } catch (e) {
            // netsh command failed or not on Wi-Fi
        }
    }
    
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.address === ip) {
                if (name.toLowerCase().includes('wi-fi') || name.toLowerCase().includes('wireless')) {
                    return 'Wi-Fi';
                }
                if (name.toLowerCase().includes('ethernet')) {
                    return 'Ethernet';
                }
                return name;
            }
        }
    }

    return 'Local Network';
}

app.get('/api/network-url', (req, res) => {
    const activeIp = getActiveIp();
    const networkName = getNetworkName(activeIp);
    const isHotspot = (activeIp === '192.168.137.1' || activeIp === '192.168.173.1' || activeIp.startsWith('192.168.137.'));
    res.json({ url: getSecureAccessUrl(), networkName, activeIp, isHotspot });
});

app.get('/api/connection-info', (req, res) => {
    const activeIp = getActiveIp();
    const isHotspot = (activeIp === '192.168.137.1' || activeIp === '192.168.173.1' || activeIp.startsWith('192.168.137.'));
    res.json({
        hostIp: activeIp,
        port: PORT,
        auth: secretToken,
        networkName: getNetworkName(activeIp),
        isHotspot,
        version: APP_VERSION
    });
});

app.get('/api/network-interfaces', (req, res) => {
    const interfaces = os.networkInterfaces();
    const list = [];
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                const nameLabel = getNetworkName(iface.address);
                list.push({
                    address: iface.address,
                    name: nameLabel,
                    adapter: name
                });
            }
        }
    }
    const activeIp = getActiveIp();
    const isHotspot = (activeIp === '192.168.137.1' || activeIp === '192.168.173.1' || activeIp.startsWith('192.168.137.'));
    res.json({ interfaces: list, selectedIp: activeIp, activeIp, networkName: getNetworkName(activeIp), isHotspot });
});

app.post('/api/select-interface', (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }
    const { ip } = req.body;
    if (ip) {
        const interfaces = os.networkInterfaces();
        let valid = false;
        for (const name of Object.keys(interfaces)) {
            for (const iface of interfaces[name]) {
                if (iface.family === 'IPv4' && iface.address === ip) {
                    valid = true;
                    break;
                }
            }
        }
        if (valid) {
            selectedIp = ip;
            const activeIp = getActiveIp();
            const isHotspot = (activeIp === '192.168.137.1' || activeIp === '192.168.173.1' || activeIp.startsWith('192.168.137.'));
            return res.json({ success: true, url: getSecureAccessUrl(), networkName: getNetworkName(activeIp), activeIp, isHotspot });
        }
    }
    res.status(400).json({ error: 'Invalid IP address' });
});

app.post('/api/open-hotspot-settings', (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }
    try {
        if (shell && typeof shell.openExternal === 'function') {
            shell.openExternal('ms-settings:network-mobilehotspot');
            return res.json({ success: true, method: 'electron-shell' });
        }
        if (process.platform === 'win32') {
            const { exec } = require('child_process');
            exec('start ms-settings:network-mobilehotspot', (err) => {
                if (err) console.error('Failed to open hotspot settings:', err);
            });
            return res.json({ success: true, method: 'win32-cmd' });
        }
        res.json({ success: false, message: 'Not supported on this platform' });
    } catch (e) {
        console.error('Error opening hotspot settings:', e);
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/register-manifest', (req, res) => {
    const files = Array.isArray(req.body.files) ? req.body.files : [];
    const incomingMap = new Map();
    files.forEach(f => {
        if (!f || !f.id) return;
        if (!f.ownerSessionId) {
            f.ownerSessionId = req.sessionId || 'host';
        }
        if (!f.sharedAt) {
            f.sharedAt = Date.now();
        }
        if (!f.downloadUrl) {
            f.downloadUrl = `/api/download/${f.id}`;
        }
        if (!f.uploadedBy) {
            f.uploadedBy = f.ownerSessionId === 'mobile' ? 'Mobile Phone' : 'Host PC';
        }
        if (!f.type) {
            f.type = 'file';
        }
        incomingMap.set(f.id, f);
    });

    const merged = [];
    const seenIds = new Set();
    files.forEach(f => {
        if (f && f.id && incomingMap.has(f.id)) {
            merged.push(incomingMap.get(f.id));
            seenIds.add(f.id);
        }
    });

    fileRegistry.forEach(f => {
        if (f && f.id && !seenIds.has(f.id)) {
            merged.push(f);
            seenIds.add(f.id);
        }
    });

    fileRegistry = merged;
    res.json({ success: true, count: fileRegistry.length });
});

// Register a folder for sharing (Electron host only)
app.post('/api/register-folder', (req, res) => {
    const { folderPath } = req.body;
    if (!folderPath) return res.status(400).json({ error: 'Missing folderPath' });

    try {
        if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
            return res.status(400).json({ error: 'Path is not a valid directory' });
        }

        // Walk directory recursively to count files and total size
        let totalSize = 0;
        let fileCount = 0;
        function walkDir(dir) {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            for (const entry of entries) {
                const fullPath = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    walkDir(fullPath);
                } else if (entry.isFile()) {
                    try {
                        totalSize += fs.statSync(fullPath).size;
                        fileCount++;
                    } catch (e) { /* skip inaccessible files */ }
                }
            }
        }
        walkDir(folderPath);

        const folderName = path.basename(folderPath);
        const id = crypto.randomBytes(8).toString('hex') + Date.now().toString(36);

        let sizeLabel;
        if (totalSize >= 1024 * 1024 * 1024) {
            sizeLabel = (totalSize / (1024 * 1024 * 1024)).toFixed(1) + 'GB';
        } else {
            sizeLabel = (totalSize / (1024 * 1024)).toFixed(1) + 'MB';
        }

        const folderEntry = {
            id: id,
            name: folderName,
            size: totalSize,
            sizeLabel: sizeLabel,
            ext: 'folder',
            type: 'folder',
            path: folderPath,
            fileCount: fileCount,
            sharedAt: Date.now(),
            downloadUrl: `/api/download/${id}`,
            ownerSessionId: req.sessionId || 'host'
        };

        fileRegistry.unshift(folderEntry);
        res.json({ success: true, entry: folderEntry });
    } catch (e) {
        console.error('Folder registration error:', e);
        res.status(500).json({ error: 'Failed to register folder' });
    }
});

app.get('/api/files', (req, res) => {
    const sorted = [...fileRegistry].sort((a, b) => {
        const timeA = Number(a.sharedAt || a.timestamp || a.modified || a.mtime || 0);
        const timeB = Number(b.sharedAt || b.timestamp || b.modified || b.mtime || 0);
        return timeB - timeA;
    });
    res.json(sorted);
});

app.delete('/api/files', (req, res) => {
    fileRegistry = [];
    res.json({ success: true });
});

app.get('/api/poll-streams', (req, res) => {
    const webrtcPending = Object.keys(webrtcSessions).filter(id => !webrtcSessions[id].answer);
    res.json({ 
        requestedIds: Array.from(streamRequests),
        webrtcPending: webrtcPending
    });
});

// WebRTC Signaling Endpoints
app.post('/api/webrtc/signal/:id/initiate', (req, res) => {
    const fileId = req.params.id;
    webrtcSessions[fileId] = {
        offer: req.body.offer,
        answer: null,
        receiverCandidates: [],
        senderCandidates: [],
        timestamp: Date.now()
    };
    res.json({ success: true });
});

app.get('/api/webrtc/signal/:id/offer', (req, res) => {
    const fileId = req.params.id;
    const session = webrtcSessions[fileId];
    if (session && session.offer) {
        return res.json({ offer: session.offer });
    }
    res.status(404).json({ error: 'No offer found' });
});

app.post('/api/webrtc/signal/:id/answer', (req, res) => {
    const fileId = req.params.id;
    const session = webrtcSessions[fileId];
    if (session) {
        session.answer = req.body.answer;
        return res.json({ success: true });
    }
    res.status(404).json({ error: 'Session not found' });
});

app.get('/api/webrtc/signal/:id/answer', (req, res) => {
    const fileId = req.params.id;
    const session = webrtcSessions[fileId];
    if (session && session.answer) {
        return res.json({ answer: session.answer });
    }
    res.json({ answer: null });
});

app.post('/api/webrtc/signal/:id/candidate', (req, res) => {
    const fileId = req.params.id;
    const { candidate, role } = req.body;
    const session = webrtcSessions[fileId];
    if (session) {
        if (candidate && typeof candidate.candidate === 'string') {
            const parts = candidate.candidate.split(' ');
            if (parts.length >= 5) {
                const ipOrHost = parts[4];
                if (ipOrHost.endsWith('.local')) {
                    if (role === 'sender') {
                        parts[4] = localIp;
                    } else {
                        let clientIp = req.ip || '127.0.0.1';
                        if (clientIp.startsWith('::ffff:')) {
                            clientIp = clientIp.substring(7);
                        }
                        if (clientIp === '::1' || clientIp === '127.0.0.1') {
                            clientIp = localIp;
                        }
                        parts[4] = clientIp;
                    }
                    candidate.candidate = parts.join(' ');
                }
            }
        }

        if (role === 'sender') {
            session.senderCandidates.push(candidate);
        } else {
            session.receiverCandidates.push(candidate);
        }
        return res.json({ success: true });
    }
    res.status(404).json({ error: 'Session not found' });
});

app.get('/api/webrtc/signal/:id/candidates', (req, res) => {
    const fileId = req.params.id;
    const role = req.query.role;
    const session = webrtcSessions[fileId];
    if (session) {
        const candidates = (role === 'sender') ? session.receiverCandidates : session.senderCandidates;
        return res.json({ candidates });
    }
    res.json({ candidates: [] });
});

app.delete('/api/webrtc/signal/:id', (req, res) => {
    delete webrtcSessions[req.params.id];
    res.json({ success: true });
});

app.get('/api/download/:id', (req, res) => {
    const fileId = req.params.id;
    const meta = fileRegistry.find(f => f.id === fileId);

    if (!meta) {
        return res.status(404).send('Resource metadata not registered.');
    }

    if (req.socket) {
        req.socket.setTimeout(0);
        req.socket.setKeepAlive(true, 10000);
        req.socket.setNoDelay(true);
    }

    // Handle folder downloads — zip on-the-fly
    if (meta.type === 'folder' && meta.path) {
        try {
            if (!fs.existsSync(meta.path) || !fs.statSync(meta.path).isDirectory()) {
                return res.status(404).send('Folder no longer exists on disk.');
            }

            const zipName = meta.name + '.zip';
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Disposition', `attachment; filename="${zipName}"; filename*=UTF-8''${encodeURIComponent(zipName)}`);
            res.setHeader('Cache-Control', 'no-cache, no-transform');

            const archive = archiver('zip', { zlib: { level: 5 } });

            archive.on('error', (err) => {
                console.error('Archive error:', err);
                if (!res.headersSent) {
                    res.status(500).send('Zip creation failed.');
                }
            });

            archive.pipe(res);
            archive.directory(meta.path, meta.name);
            archive.finalize();
            return;
        } catch (e) {
            console.error('Folder zip stream error:', e);
            return res.status(500).send('Failed to stream folder as zip.');
        }
    }

    if (meta.path) {
        try {
            if (fs.existsSync(meta.path)) {
                const stat = fs.statSync(meta.path);
                const fileSize = stat.size;
                const range = req.headers.range;

                const ext = path.extname(meta.name || meta.path || '').toLowerCase();
                const mimeMap = {
                    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
                    '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
                    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
                    '.avi': 'video/x-msvideo', '.wmv': 'video/x-ms-wmv', '.flv': 'video/x-flv', '.ts': 'video/mp2t',
                    '.m4v': 'video/mp4', '.3gp': 'video/3gpp',
                    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
                    '.aac': 'audio/aac', '.opus': 'audio/opus',
                    '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
                    '.zip': 'application/zip'
                };
                const contentType = mimeMap[ext] || 'application/octet-stream';
                const isMedia = contentType.startsWith('video/') || contentType.startsWith('audio/');
                const isExplicitDownload = req.query.download === '1' || req.query.dl === '1';

                res.setHeader('Accept-Ranges', 'bytes');
                res.setHeader('Cache-Control', 'no-cache, no-transform');
                res.setHeader('Content-Type', contentType);

                if (isExplicitDownload) {
                    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(meta.name)}"; filename*=UTF-8''${encodeURIComponent(meta.name)}`);
                }

                if (range) {
                    const parts = range.replace(/bytes=/, "").split("-");
                    const start = parseInt(parts[0], 10);
                    // Bounded 16MB chunk for open-ended media ranges to ensure instant seeking without socket congestion
                    const maxChunk = (isMedia && !isExplicitDownload) ? (16 * 1024 * 1024) : fileSize;
                    const end = parts[1] ? parseInt(parts[1], 10) : Math.min(start + maxChunk - 1, fileSize - 1);

                    if (start >= fileSize || end >= fileSize || start > end) {
                        res.setHeader('Content-Range', `bytes */${fileSize}`);
                        return res.status(416).send('Requested Range Not Satisfiable');
                    }

                    const chunksize = (end - start) + 1;
                    res.status(206);
                    res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
                    res.setHeader('Content-Length', chunksize);

                    const readStream = fs.createReadStream(meta.path, { start, end });
                    res.on('close', () => { readStream.destroy(); });
                    res.on('error', () => { readStream.destroy(); });
                    readStream.pipe(res);
                    return;
                } else {
                    res.setHeader('Content-Length', fileSize);
                    const readStream = fs.createReadStream(meta.path);
                    res.on('close', () => { readStream.destroy(); });
                    res.on('error', () => { readStream.destroy(); });
                    readStream.pipe(res);
                    return;
                }
            }
        } catch (e) {
            console.error("Local disk stream error:", e);
        }
    }

    pendingDownloads[fileId] = res;
    streamRequests.add(fileId);

    req.on('close', () => {
        streamRequests.delete(fileId);
        delete pendingDownloads[fileId];
    });
});

app.post('/api/stream-ingress/:id', (req, res) => {
    const fileId = req.params.id;
    const clientRes = pendingDownloads[fileId];
    const meta = fileRegistry.find(f => f.id === fileId);

    if (!clientRes || !meta) {
        return res.status(410).json({ error: 'Download pipe disconnected or timed out' });
    }

    streamRequests.delete(fileId);
    delete pendingDownloads[fileId];

    clientRes.setHeader('Content-Type', 'application/octet-stream');
    clientRes.setHeader('Content-Length', meta.size);
    clientRes.setHeader('Content-Disposition', `attachment; filename="${meta.name}"; filename*=UTF-8''${encodeURIComponent(meta.name)}`);

    req.pipe(clientRes);

    req.on('end', () => {
        res.json({ success: true });
    });

    req.on('error', () => {
        if (!clientRes.writableEnded) {
            clientRes.end();
        }
    });
});

app.delete('/api/files/:id', (req, res) => {
    fileRegistry = fileRegistry.filter(f => f.id !== req.params.id);
    res.json({ success: true });
});

// Direct binary stream upload from Phone/Web -> PC downloadFolder + ShareHub registry
app.post('/api/upload', requireClientAuthorized, (req, res) => {
    try {
        const rawName = req.query.name || req.headers['x-file-name'] || `fylo_${Date.now()}.bin`;
        const safeName = path.basename(String(rawName)).replace(/[<>:"/\\|?*]/g, '_');
        if (!fs.existsSync(downloadFolder)) {
            fs.mkdirSync(downloadFolder, { recursive: true });
        }
        let destPath = path.join(downloadFolder, safeName);
        if (fs.existsSync(destPath)) {
            const ext = path.extname(safeName);
            const base = path.basename(safeName, ext);
            destPath = path.join(downloadFolder, `${base}_${Date.now()}${ext}`);
        }
        const finalName = path.basename(destPath);
        const ws = fs.createWriteStream(destPath);
        let writtenBytes = 0;

        req.on('data', (chunk) => {
            writtenBytes += chunk.length;
        });

        req.pipe(ws);

        ws.on('finish', () => {
            const fileId = crypto.randomBytes(8).toString('hex') + Date.now().toString(36);
            let sizeLabel = writtenBytes + ' B';
            if (writtenBytes >= 1024 * 1024 * 1024) sizeLabel = (writtenBytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
            else if (writtenBytes >= 1024 * 1024) sizeLabel = (writtenBytes / (1024 * 1024)).toFixed(1) + ' MB';
            else if (writtenBytes >= 1024) sizeLabel = (writtenBytes / 1024).toFixed(1) + ' KB';

            const ext = finalName.includes('.') ? finalName.split('.').pop().toLowerCase() : '';
            const senderName = req.headers['x-device-name'] || req.query.deviceName || 'Android Phone';
            const entry = {
                id: fileId,
                name: finalName,
                size: writtenBytes,
                sizeLabel,
                ext,
                type: ext === 'zip' ? 'archive' : 'file',
                path: destPath,
                uploadedBy: senderName,
                sharedAt: Date.now(),
                downloadUrl: `/api/download/${fileId}`,
                ownerSessionId: 'mobile'
            };
            fileRegistry.unshift(entry);
            res.json({ success: true, entry, savedPath: destPath });
        });

        ws.on('error', (err) => {
            console.error('Direct upload write error:', err);
            if (!res.headersSent) res.status(500).json({ error: err.message });
        });
    } catch (e) {
        console.error('Upload error:', e);
        if (!res.headersSent) res.status(500).json({ error: e.message });
    }
});

app.get('/api/clipboard', (req, res) => {
    res.json({ text: clipboardText, updatedBy: clipboardUpdatedBy });
});

app.post('/api/clipboard', (req, res) => {
    clipboardText = req.body.text || "";
    const sender = devices[req.sessionId];
    clipboardUpdatedBy = req.body.updatedBy || (sender ? sender.name : "Host Computer");
    
    // Always write to host system clipboard on explicit push from phone/web
    try {
        if (clipboard && typeof clipboard.writeText === 'function') {
            clipboard.writeText(clipboardText);
            lastSystemClipboardText = clipboardText;
        } else if (process.platform === 'win32') {
            const { spawn } = require('child_process');
            const clipProc = spawn('clip.exe');
            clipProc.stdin.end(clipboardText);
        }
    } catch(e) {
        console.warn("Failed to write to host clipboard:", e.message);
    }
    res.json({ success: true, text: clipboardText, updatedBy: clipboardUpdatedBy });
});

let clipboardSyncEnabled = true;
let lastSystemClipboardText = "";
try {
    lastSystemClipboardText = clipboard.readText();
    clipboardText = lastSystemClipboardText;
    clipboardUpdatedBy = "Host Computer";
} catch(e) {}

setInterval(() => {
    if (!clipboardSyncEnabled || isDormant) return;
    try {
        const currentText = clipboard.readText();
        if (currentText && currentText !== lastSystemClipboardText) {
            lastSystemClipboardText = currentText;
            clipboardText = currentText;
            clipboardUpdatedBy = "Host Computer";
        }
    } catch(e) {}
}, 1000);

app.get('/api/devices', (req, res) => {
    const now = Date.now();

    // Map of active native mobile device IPs
    const nativeIps = new Set();
    Object.values(mobileDevices).forEach(m => {
        const cleanIp = (m.ip || '').replace(/^::ffff:/, '').trim();
        if (cleanIp) nativeIps.add(cleanIp);
    });

    const deviceMap = {};

    // 1. Add native mobile devices first (native phone takes highest priority)
    Object.values(mobileDevices).forEach(m => {
        const cleanIp = (m.ip || '').replace(/^::ffff:/, '').trim();
        const key = m.id || cleanIp;
        deviceMap[key] = {
            id: m.id,
            name: m.name || m.model || 'Android Phone',
            kind: 'android',
            ip: cleanIp,
            model: m.model || 'Android Device',
            isHost: false,
            isWebClient: false,
            lastActive: m.lastActive
        };
    });

    // 2. Add other devices from `devices`, deduplicating by IP
    Object.values(devices).forEach(d => {
        const cleanIp = (d.ip || '').replace(/^::ffff:/, '').trim();

        // If an IP has a native mobile device in mobileDevices, DO NOT list any web companion client for that same IP
        if (cleanIp && nativeIps.has(cleanIp) && (d.isWebClient || d.name?.includes('Web Companion') || d.model?.includes('Web Companion'))) {
            return;
        }

        if (deviceMap[d.id]) {
            deviceMap[d.id].lastActive = Math.max(deviceMap[d.id].lastActive || 0, d.lastActive || 0);
            return;
        }

        // Deduplicate non-host remote devices by IP
        if (!d.isHost && cleanIp && cleanIp !== '127.0.0.1' && cleanIp !== 'localhost') {
            const existing = Object.values(deviceMap).find(x => !x.isHost && x.ip === cleanIp);
            if (existing) {
                existing.lastActive = Math.max(existing.lastActive || 0, d.lastActive || 0);
                return;
            }
        }

        deviceMap[d.id] = {
            id: d.id,
            name: d.name || (d.isHost ? 'Host Computer' : 'Remote Client'),
            kind: d.kind,
            ip: cleanIp,
            model: d.model,
            isHost: !!d.isHost,
            isWebClient: !!d.isWebClient,
            lastActive: d.lastActive
        };
    });

    const deviceList = Object.values(deviceMap).map(d => {
        const isOnline = (now - d.lastActive) <= 35000;
        return {
            id: d.id,
            name: d.name,
            kind: d.kind,
            ip: d.ip,
            model: d.model,
            online: isOnline,
            isHost: d.isHost,
            isWebClient: d.isWebClient,
            isSelf: d.id === req.sessionId
        };
    });

    const blockedList = Object.values(blockedDevices);
    res.json({ devices: deviceList, blocked: blockedList });
});

// Universal Heartbeat Endpoint (accepts { sessionId, name, kind })
app.post('/api/heartbeat', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const sessionId = (req.body && (req.body.sessionId || req.body['x-session-id'])) ||
                      req.headers['x-session-id'] ||
                      req.headers['session-id'] ||
                      (req.query && (req.query['x-session-id'] || req.query.sessionId)) ||
                      (cookies && (cookies['x-session-id'] || cookies['sessionId'] || cookies['fylo_session_id'])) ||
                      req.sessionId;

    if (!sessionId) {
        return res.status(400).json({ error: 'Missing sessionId' });
    }

    const { name, kind, model } = req.body || {};
    const existing = devices[sessionId];
    const clientNameHeader = req.headers['x-client-name'];
    let customName = name || '';
    if (!customName && clientNameHeader) {
        try { customName = decodeURIComponent(clientNameHeader).trim(); } catch (e) {}
    } else if (!customName && existing && existing.name && !existing.name.includes('(Web Companion)') && existing.name !== 'Mobile Companion') {
        customName = existing.name;
    }

    const detected = parseDeviceDetails(req.headers['user-agent'] || '', customName);
    const detectedModelName = customName || detected.name;
    const detectedKind = kind || (existing ? existing.kind : detected.kind);
    const isHost = isLocalHostIp(req.ip);
    const isNative = !!(mobileDevices[sessionId]);

    devices[sessionId] = {
        id: sessionId,
        ip: req.ip,
        name: isNative ? (mobileDevices[sessionId].name || detectedModelName) : (detectedModelName || 'Mobile Companion'),
        kind: isNative ? 'android' : detectedKind,
        isHost: isHost,
        lastActive: Date.now(),
        isWebClient: !isNative,
        model: isNative ? (mobileDevices[sessionId].model || detected.model) : (model || detected.model || 'Web Companion')
    };

    if (isNative && mobileDevices[sessionId]) {
        mobileDevices[sessionId].lastActive = Date.now();
        if (name) mobileDevices[sessionId].name = name;
    }

    res.json({ success: true, lastActive: devices[sessionId].lastActive, device: devices[sessionId] });
});

const handleKickDevice = (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }
    const targetId = req.params.id;
    if (!targetId || targetId === req.sessionId) {
        return res.status(400).json({ success: false, error: 'Invalid device ID' });
    }

    const targetMobile = mobileDevices[targetId];
    const targetDevice = devices[targetId];
    const targetIp = (targetMobile?.ip || targetDevice?.ip || '').replace(/^::ffff:/, '').trim();

    if (targetDevice) {
        blockedDevices[targetId] = {
            id: targetId,
            name: targetDevice.name || targetDevice.model || "Unknown Device"
        };
        delete devices[targetId];
    }
    if (mobileDevices[targetId]) {
        delete mobileDevices[targetId];
    }

    // Clean up any remaining records matching this ID or IP
    for (const id of Object.keys(mobileDevices)) {
        if (mobileDevices[id].id === targetId || (targetIp && (mobileDevices[id].ip || '').replace(/^::ffff:/, '').trim() === targetIp)) {
            delete mobileDevices[id];
        }
    }
    for (const id of Object.keys(devices)) {
        if (devices[id].id === targetId || (targetIp && (devices[id].ip || '').replace(/^::ffff:/, '').trim() === targetIp)) {
            delete devices[id];
        }
    }

    return res.json({ success: true, message: 'Device disconnected' });
};

app.post('/api/devices/:id/kick', handleKickDevice);
app.post('/api/mobile/devices/:id/kick', handleKickDevice);

app.post('/api/devices/:id/unblock', (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }
    const targetId = req.params.id;
    if (targetId) {
        delete blockedDevices[targetId];
        return res.json({ success: true });
    }
    res.status(400).json({ success: false });
});

app.get('/api/settings', (req, res) => {
    res.json({ maxFileSizeMB });
});

app.patch('/api/settings', (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }
    if (typeof req.body.maxFileSizeMB === 'number') {
        maxFileSizeMB = req.body.maxFileSizeMB;
    }
    res.json({ maxFileSizeMB });
});

// ==========================================
// Fylo v4: Mobile Device Manager & Proxy Endpoints
// ==========================================

// Register mobile device on QR scan handshake
app.post('/api/mobile/connect', (req, res) => {
    try {
        const { deviceId, deviceName, model, ip, port, authToken, readOnly, storage, battery, allowFullPhoneAccess } = req.body || {};

        if (!deviceId) {
            return res.status(400).json({ error: 'Missing device information' });
        }

        // Resolve real client IP: if mobile provided a valid LAN IP, use it. Otherwise use socket remoteAddress.
        let resolvedIp = ip;
        const socketRemote = (req.socket.remoteAddress || req.ip || '').replace(/^::ffff:/, '');
        if (!resolvedIp || resolvedIp === '127.0.0.1' || resolvedIp === 'Detecting...' || resolvedIp.startsWith('127.')) {
            resolvedIp = socketRemote || '127.0.0.1';
        }

        const phonePort = port ? parseInt(port, 10) : 8080;
        const phoneName = deviceName || model || 'Android Phone';

        // DEDUPLICATION: Look for existing saved or mobile device with the same IP or (model + name)
        let canonicalId = deviceId;
        for (const [existingId, dev] of Object.entries(savedDevices)) {
            if (existingId === deviceId || (resolvedIp && dev.ip === resolvedIp) || (model && dev.model === model && phoneName && dev.name === phoneName)) {
                canonicalId = existingId;
                break;
            }
        }
        if (canonicalId === deviceId) {
            for (const [existingId, dev] of Object.entries(mobileDevices)) {
                if (existingId === deviceId || (resolvedIp && dev.ip === resolvedIp) || (model && dev.model === model && phoneName && dev.name === phoneName)) {
                    canonicalId = existingId;
                    break;
                }
            }
        }

        // Purge any other duplicate IDs matching the same physical phone
        for (const id of Object.keys(savedDevices)) {
            if (id !== canonicalId) {
                const dev = savedDevices[id];
                if ((resolvedIp && dev.ip === resolvedIp) || (model && dev.model === model && phoneName && dev.name === phoneName)) {
                    delete savedDevices[id];
                }
            }
        }
        for (const id of Object.keys(mobileDevices)) {
            if (id !== canonicalId) {
                const dev = mobileDevices[id];
                if ((resolvedIp && dev.ip === resolvedIp) || (model && dev.model === model && phoneName && dev.name === phoneName)) {
                    delete mobileDevices[id];
                }
            }
        }
        for (const id of Object.keys(devices)) {
            if (id !== canonicalId && !devices[id].isHost) {
                const dev = devices[id];
                if ((resolvedIp && dev.ip === resolvedIp) || (phoneName && dev.name === phoneName)) {
                    delete devices[id];
                }
            }
        }

        // Validate token & authorization: allow if matched, or saved/trusted, or on local network
        const isLocalReq = isLocalHostIp(req.ip) ||
                           req.ip === '127.0.0.1' || req.ip === '::1' || 
                           req.ip.includes('192.168.') || req.ip.includes('10.') || req.ip.includes('172.') ||
                           req.ip.includes('::ffff:192.168.') || req.ip.includes('::ffff:10.') ||
                           (resolvedIp && (resolvedIp.startsWith('192.168.') || resolvedIp.startsWith('10.') || resolvedIp.startsWith('172.')));

        const isSavedAndTrusted = (canonicalId && savedDevices[canonicalId] && savedDevices[canonicalId].authorized !== false && !savedDevices[canonicalId].blocked) ||
                                  (resolvedIp && savedDevices[resolvedIp] && savedDevices[resolvedIp].authorized !== false && !savedDevices[resolvedIp].blocked) ||
                                  (authorizedDevices[canonicalId]) ||
                                  (resolvedIp && authorizedDevices[resolvedIp]);

        const isValidToken = (authToken && (authToken === secretToken || (currentWebPin && authToken === currentWebPin) || authToken === 'lan'));

        if (!isValidToken && !isSavedAndTrusted && !isLocalReq) {
            return res.status(403).json({ error: 'Device pairing authorization required. Please scan PC QR code or enter Web PIN.' });
        }
        if (authToken && authToken !== secretToken && authToken !== 'lan' && (!currentWebPin || authToken !== currentWebPin) && !isLocalReq) {
            return res.status(403).json({ error: 'Invalid authentication token. Please scan the QR code on PC.' });
        }

        mobileDevices[canonicalId] = {
            id: canonicalId,
            name: phoneName,
            model: model || 'Android Device',
            ip: resolvedIp,
            port: phonePort,
            readOnly: readOnly !== undefined ? readOnly : true,
            allowFullPhoneAccess: allowFullPhoneAccess !== undefined ? !!allowFullPhoneAccess : true,
            storage: storage || { total: 0, free: 0 },
            battery: battery !== undefined ? battery : null,
            lastActive: Date.now()
        };

        // Mirror to general devices map for global dashboard & devices view
        devices[canonicalId] = {
            id: canonicalId,
            name: phoneName,
            kind: 'android',
            isHost: false,
            ip: resolvedIp,
            lastActive: Date.now()
        };

        // Authorize device for security checks (file explorer, downloads, uploads)
        authorizedDevices[canonicalId] = true;
        if (resolvedIp) authorizedDevices[resolvedIp] = true;

        // Persist to saved devices (only one single entry per phone)
        savedDevices[canonicalId] = {
            id: canonicalId,
            name: phoneName,
            model: model || 'Android Device',
            ip: resolvedIp,
            port: phonePort,
            authorized: true,
            trusted: true,
            lastSeen: Date.now(),
            autoConnect: savedDevices[canonicalId]?.autoConnect !== undefined ? savedDevices[canonicalId].autoConnect : true
        };
        persistSavedDevices();
        refreshAuthorizedDevices();

        console.log(`[Fylo v4] Mobile connected & authorized: ${phoneName} (${resolvedIp}:${phonePort}) [ID: ${canonicalId}], Read-Only: ${readOnly}, Full Phone Access: ${mobileDevices[canonicalId].allowFullPhoneAccess}`);
        res.json({ 
            success: true, 
            message: 'Paired with Fylo PC', 
            hostIp: getActiveIp(),
            hostName: os.hostname(),
            authToken: secretToken 
        });
    } catch (err) {
        console.error('[Fylo v4] Error during mobile connect:', err);
        res.status(500).json({ error: 'Server error during pairing: ' + err.message });
    }
});

// Get connected mobile devices
app.get('/api/mobile/devices', (req, res) => {
    const now = Date.now();
    // Active keepalive probe to phone if screen is locked and heartbeat hasn't arrived in > 15s (throttled to at most once per 20s)
    Object.values(mobileDevices).forEach(d => {
        if ((now - d.lastActive) > 15000 && (now - d.lastActive) <= 60000 && d.ip && d.port && (!d.lastProbe || (now - d.lastProbe) > 20000)) {
            d.lastProbe = now;
            const probeUrl = `http://${d.ip}:${d.port}/api/info?auth=${secretToken}`;
            const probeReq = http.get(probeUrl, (pRes) => {
                if (pRes.statusCode === 200) {
                    let pData = '';
                    pRes.on('data', c => pData += c);
                    pRes.on('end', () => {
                        try {
                            const parsed = JSON.parse(pData);
                            d.lastActive = Date.now();
                            if (parsed.battery !== undefined && parsed.battery >= 0) d.battery = parsed.battery;
                            if (parsed.name) d.name = parsed.name;
                        } catch (e) {}
                    });
                }
            });
            probeReq.on('error', () => {});
            probeReq.setTimeout(2000, () => probeReq.destroy());
        }
    });

    const nativeIps = new Set();
    const list = Object.values(mobileDevices).map(d => {
        const cleanIp = (d.ip || '').replace(/^::ffff:/, '').trim();
        if (cleanIp) nativeIps.add(cleanIp);
        return {
            id: d.id,
            name: d.name,
            model: d.model,
            ip: cleanIp,
            port: d.port,
            readOnly: d.readOnly,
            allowFullPhoneAccess: d.allowFullPhoneAccess !== false,
            storage: d.storage,
            battery: d.battery,
            online: (now - d.lastActive) <= 35000,
            isWebClient: false
        };
    });

    // Include active remote web companion clients (e.g. mobile Chrome / Safari)
    // ONLY IF that same IP is NOT already an active native phone in mobileDevices
    Object.values(devices).forEach(d => {
        if (!d.isHost && (d.isWebClient || d.kind === 'android' || d.kind === 'mobile' || d.kind === 'ios')) {
            const cleanIp = (d.ip || '').replace(/^::ffff:/, '').trim();
            // DO NOT include web companion entries if that same IP is already an active native phone in mobileDevices
            if (cleanIp && nativeIps.has(cleanIp)) {
                return;
            }
            if (list.some(m => m.id === d.id || (cleanIp && m.ip === cleanIp))) {
                return;
            }
            const isOnline = (now - d.lastActive) <= 35000;
            list.push({
                id: d.id,
                name: d.name || 'Mobile Phone',
                model: d.model || 'Web Browser Companion',
                ip: cleanIp,
                port: PORT,
                readOnly: true,
                allowFullPhoneAccess: false,
                storage: { total: 0, free: 0 },
                battery: null,
                online: isOnline,
                isWebClient: true
            });
        }
    });

    res.json(list);
});

// Saved / Remembered Devices Endpoints
app.get('/api/devices/saved', (req, res) => {
    const now = Date.now();
    const list = Object.values(savedDevices).map(d => {
        const active = mobileDevices[d.id];
        const isOnline = active && ((now - active.lastActive) <= 35000);
        return {
            id: d.id,
            name: d.name,
            model: d.model,
            ip: (d.ip || '').replace(/^::ffff:/, ''),
            port: d.port,
            lastSeen: d.lastSeen,
            autoConnect: d.autoConnect !== false,
            online: !!isOnline
        };
    });
    res.json(list);
});

app.post('/api/devices/saved/:id/forget', (req, res) => {
    const { id } = req.params;
    if (savedDevices[id]) {
        delete savedDevices[id];
        persistSavedDevices();
    }
    res.json({ success: true, message: 'Device forgotten' });
});

app.post('/api/devices/saved/:id/connect', async (req, res) => {
    const { id } = req.params;
    const device = savedDevices[id];
    if (!device) {
        return res.status(404).json({ error: 'Device not found in saved list' });
    }
    const success = await probeAndActivateDevice(device);
    if (success) {
        return res.json({ success: true, message: `Connected to ${device.name || 'device'}` });
    } else {
        return res.status(502).json({ error: `Could not reach ${device.name || 'device'} at ${device.ip}:${device.port}. Ensure phone is on the same Wi-Fi with Fylo running.` });
    }
});

app.post('/api/devices/saved/:id/toggle-autoconnect', (req, res) => {
    const { id } = req.params;
    if (!savedDevices[id]) {
        return res.status(404).json({ error: 'Device not found' });
    }
    savedDevices[id].autoConnect = !savedDevices[id].autoConnect;
    persistSavedDevices();
    res.json({ success: true, autoConnect: savedDevices[id].autoConnect });
});

// Active auto-connect daemon:
// Every 10 seconds, for any saved device marked autoConnect: true that is not currently active, probe it and automatically re-link it
setInterval(async () => {
    if (isDormant) return;
    const now = Date.now();
    for (const id in savedDevices) {
        const d = savedDevices[id];
        if (d.autoConnect !== false) {
            const active = mobileDevices[id];
            const isCurrentlyActive = active && ((now - active.lastActive) <= 35000);
            if (!isCurrentlyActive && d.ip && d.port) {
                probeAndActivateDevice(d).catch(() => {});
            }
        }
    }
}, 10000);

// System Settings API Endpoints
app.get('/api/system-settings', (req, res) => {
    res.json({
        success: true,
        settings: systemSettings,
        isDormant,
        isElectron: !!electronApp
    });
});

app.post('/api/system-settings', (req, res) => {
    const { startOnBoot, startMinimized, dormantMode } = req.body || {};
    const updates = {};
    if (typeof startOnBoot === 'boolean') updates.startOnBoot = startOnBoot;
    if (typeof startMinimized === 'boolean') updates.startMinimized = startMinimized;
    if (typeof dormantMode === 'boolean') updates.dormantMode = dormantMode;

    persistSystemSettings(updates);
    if (typeof updateTrayMenu === 'function') updateTrayMenu();
    res.json({ success: true, settings: systemSettings, isDormant });
});

// Update mobile device capabilities (e.g. storage access permission)
app.post(['/api/device/update-capabilities', '/api/mobile/update-capabilities'], (req, res) => {
    const { deviceId, allowFullPhoneAccess } = req.body;
    if (deviceId && mobileDevices[deviceId]) {
        if (allowFullPhoneAccess !== undefined) {
            mobileDevices[deviceId].allowFullPhoneAccess = !!allowFullPhoneAccess;
        }
        mobileDevices[deviceId].lastActive = Date.now();
        console.log(`[Fylo v4] Mobile capabilities updated for ${mobileDevices[deviceId].name}: allowFullPhoneAccess=${mobileDevices[deviceId].allowFullPhoneAccess}`);
        return res.json({ success: true, allowFullPhoneAccess: mobileDevices[deviceId].allowFullPhoneAccess });
    }
    res.json({ success: true });
});

// Mobile heartbeat
app.post('/api/mobile/heartbeat', (req, res) => {
    const { deviceId, battery, storage, readOnly, allowFullPhoneAccess } = req.body;
    if (deviceId && mobileDevices[deviceId]) {
        mobileDevices[deviceId].lastActive = Date.now();
        if (battery !== undefined) mobileDevices[deviceId].battery = battery;
        if (storage) mobileDevices[deviceId].storage = storage;
        if (readOnly !== undefined) mobileDevices[deviceId].readOnly = readOnly;
        if (allowFullPhoneAccess !== undefined) mobileDevices[deviceId].allowFullPhoneAccess = !!allowFullPhoneAccess;
        if (devices[deviceId]) {
            devices[deviceId].lastActive = Date.now();
        }
        return res.json({ success: true });
    }
    if (deviceId && devices[deviceId]) {
        devices[deviceId].lastActive = Date.now();
        return res.json({ success: true });
    }
    res.status(404).json({ error: 'Device not found', needReconnect: true });
});

// Disconnect mobile device
app.post('/api/mobile/disconnect', (req, res) => {
    const { deviceId } = req.body;
    if (deviceId && mobileDevices[deviceId]) {
        delete mobileDevices[deviceId];
    }
    if (deviceId && devices[deviceId]) {
        delete devices[deviceId];
    }
    res.json({ success: true });
});

// Direct APK Download Endpoint
const apkCandidates = [
    path.join(__dirname, 'dist', `fylo-${APP_VERSION}.apk`),
    path.join(__dirname, 'dist', `fylo-v${APP_VERSION}.apk`),
    path.join(__dirname, 'dist', 'fylo-android.apk'),
    path.join(__dirname, 'dist', 'fylo-4.0.0.apk'),
    path.join(__dirname, 'dist', 'fylo-v4.0.0.apk', 'app-release.apk'),
    path.join(__dirname, 'dist', 'fylo-v4.0.0.apk'),
    path.join(__dirname, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
];

function getExistingApkPath() {
    for (const p of apkCandidates) {
        try {
            if (fs.existsSync(p) && fs.statSync(p).isFile()) {
                return p;
            }
        } catch(e) {}
    }
    return null;
}

app.get(['/fylo.apk', '/api/apk/download'], (req, res) => {
    const apkPath = getExistingApkPath();
    if (apkPath) {
        res.setHeader('Content-Type', 'application/vnd.android.package-archive');
        res.setHeader('Content-Disposition', `attachment; filename="fylo-v${APP_VERSION}.apk"`);
        return res.sendFile(apkPath);
    }
    res.status(404).send('Fylo APK file not found on PC host.');
});

// Proxy directory listing from mobile
app.get('/api/mobile/fs/list', (req, res) => {
    const { deviceId, path: dirPath } = req.query;
    let device = deviceId ? mobileDevices[deviceId] : null;
    if (!device) {
        const activeDevices = Object.values(mobileDevices).filter(d => (Date.now() - d.lastActive) <= 60000);
        if (activeDevices.length > 0) {
            device = activeDevices[0];
        }
    }
    if (!device) {
        const webDevice = devices[deviceId];
        if (webDevice) {
            const webFiles = fileRegistry.filter(f => f.uploadedBy === webDevice.name || f.sessionId === deviceId || f.uploadedBy === 'Mobile Companion');
            return res.json({
                isWebCompanion: true,
                path: dirPath || '/storage/emulated/0',
                message: 'Web Companion Mode: Showing files uploaded during this session.',
                items: webFiles.map(f => ({
                    name: f.name,
                    path: f.path || f.name,
                    isDir: false,
                    isDirectory: false,
                    size: f.size,
                    mtime: f.timestamp || Date.now(),
                    isUploaded: true
                }))
            });
        }
        return res.status(404).json({ error: 'Mobile device not connected' });
    }

    if (Date.now() - device.lastActive > 35000) {
        return res.status(503).json({ error: 'Mobile device is offline', offline: true, items: [] });
    }

    if (device.allowFullPhoneAccess === false) {
        return res.status(403).json({
            success: false,
            error: 'Full phone storage sharing is disabled by phone user. Only ShareHub is enabled.',
            storageAccessDisabled: true,
            items: []
        });
    }

    device.lastActive = Date.now();
    const targetUrl = `http://${device.ip}:${device.port}/api/fs/list?path=${encodeURIComponent(dirPath || '')}&auth=${secretToken}`;

    const request = http.get(targetUrl, (remoteRes) => {
        let data = '';
        remoteRes.on('data', chunk => data += chunk);
        remoteRes.on('end', () => {
            try {
                const parsed = JSON.parse(data);
                res.status(remoteRes.statusCode).json(parsed);
            } catch (err) {
                res.status(502).json({ error: 'Invalid response from mobile device' });
            }
        });
    });

    request.on('error', (err) => {
        console.error('Mobile fs/list proxy error:', err.message);
        res.status(502).json({ error: 'Unable to reach mobile device. Verify phone is connected to the same network.' });
    });

    request.setTimeout(12000, () => {
        request.destroy();
        if (!res.headersSent) res.status(504).json({ error: 'Mobile device request timed out.' });
    });
});

// Proxy recent media/files from mobile
app.get('/api/mobile/fs/recent', (req, res) => {
    let { deviceId, limit } = req.query;
    let device = deviceId ? mobileDevices[deviceId] : null;
    if (!device) {
        const activeDevices = Object.values(mobileDevices).filter(d => (Date.now() - d.lastActive) <= 60000);
        if (activeDevices.length > 0) {
            device = activeDevices[0];
        }
    }
    if (!device) {
        return res.status(200).json({ success: false, offline: true, error: 'Mobile device not connected', items: [] });
    }

    if (Date.now() - device.lastActive > 35000) {
        return res.status(200).json({ success: false, offline: true, error: 'Mobile device is offline', items: [] });
    }

    if (device.allowFullPhoneAccess === false) {
        return res.status(200).json({
            success: false,
            permissionRequired: true,
            error: 'Full phone storage sharing is disabled by phone user.',
            items: []
        });
    }

    device.lastActive = Date.now();
    const targetUrl = `http://${device.ip}:${device.port}/api/fs/recent?limit=${encodeURIComponent(limit || 30)}&auth=${secretToken}`;

    const request = http.get(targetUrl, (remoteRes) => {
        let data = '';
        remoteRes.on('data', chunk => data += chunk);
        remoteRes.on('end', () => {
            try {
                const parsed = JSON.parse(data);
                res.status(200).json(parsed);
            } catch (err) {
                res.status(200).json({ success: false, error: 'Invalid response from mobile device', items: [] });
            }
        });
    });

    request.on('error', (err) => {
        console.error('Mobile fs/recent proxy error:', err.message);
        res.status(200).json({ success: false, error: 'Unable to reach mobile device', items: [] });
    });

    request.setTimeout(10000, () => {
        request.destroy();
        if (!res.headersSent) res.status(200).json({ success: false, error: 'Mobile device request timed out.', items: [] });
    });
});

// Proxy file stream from mobile (with Range support)
app.get('/api/mobile/fs/file', (req, res) => {
    const { deviceId, path: filePath, download } = req.query;
    let device = deviceId ? mobileDevices[deviceId] : null;
    if (!device) {
        const activeDevices = Object.values(mobileDevices).filter(d => (Date.now() - d.lastActive) <= 60000);
        if (activeDevices.length > 0) {
            device = activeDevices[0];
        }
    }
    if (!device) {
        return res.status(404).send('Mobile device not connected');
    }

    if (Date.now() - device.lastActive > 35000) {
        return res.status(503).send('Mobile device is offline');
    }

    if (device.allowFullPhoneAccess === false) {
        return res.status(403).send('Full phone storage sharing is disabled by phone user. Only ShareHub is enabled.');
    }

    device.lastActive = Date.now();
    const fileName = path.basename(filePath || 'file');
    const targetUrl = `http://${device.ip}:${device.port}/api/fs/file?path=${encodeURIComponent(filePath)}&auth=${secretToken}`;

    const headers = {};
    if (req.headers.range) {
        headers['range'] = req.headers.range;
    }

    const request = http.get(targetUrl, { headers }, (remoteRes) => {
        res.status(remoteRes.statusCode);

        ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach(h => {
            if (remoteRes.headers[h]) {
                res.setHeader(h, remoteRes.headers[h]);
            }
        });

        if (download === '1') {
            res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
        } else if (remoteRes.headers['content-disposition']) {
            res.setHeader('Content-Disposition', remoteRes.headers['content-disposition']);
        }

        remoteRes.pipe(res);
    });

    request.on('error', (err) => {
        console.error('Mobile fs/file proxy error:', err.message);
        if (!res.headersSent) {
            res.status(502).send('Error streaming file from mobile device.');
        }
    });

    req.on('close', () => {
        request.destroy();
    });
});

// Proxy thumbnail from mobile (Photos & Videos)
app.get('/api/mobile/fs/thumbnail', (req, res) => {
    let { deviceId, path: filePath } = req.query;
    let device = deviceId ? mobileDevices[deviceId] : null;
    if (!device) {
        const activeDevices = Object.values(mobileDevices).filter(d => (Date.now() - d.lastActive) <= 60000);
        if (activeDevices.length > 0) {
            device = activeDevices[0];
            deviceId = device.id;
        }
    }
    if (!device) {
        return res.status(404).send('Mobile device not connected');
    }

    if (Date.now() - device.lastActive > 25000) {
        return res.status(503).send('Mobile device is offline');
    }

    if (device.allowFullPhoneAccess === false) {
        return res.status(403).send('Full phone storage sharing is disabled by phone user.');
    }

    const targetUrl = `http://${device.ip}:${device.port}/api/fs/thumbnail?path=${encodeURIComponent(filePath)}&auth=${secretToken}`;
    const request = http.get(targetUrl, (remoteRes) => {
        res.status(remoteRes.statusCode);
        if (remoteRes.headers['content-type']) {
            res.setHeader('content-type', remoteRes.headers['content-type']);
        }
        res.setHeader('Cache-Control', 'public, max-age=86400');
        remoteRes.pipe(res);
    });

    request.on('error', () => {
        if (!res.headersSent) res.status(404).end();
    });
});

// Direct download from phone into PC download directory (Electron Host feature)
app.post('/api/mobile/fs/download-direct', (req, res) => {
    let { deviceId, path: filePath } = req.body;
    let device = deviceId ? mobileDevices[deviceId] : null;
    if (!device) {
        // Fallback to active mobile device if single phone is linked
        const activeDevices = Object.values(mobileDevices).filter(d => (Date.now() - d.lastActive) <= 60000);
        if (activeDevices.length > 0) {
            device = activeDevices[0];
            deviceId = device.id;
        }
    }
    if (!device) {
        return res.status(404).json({ error: 'Mobile device not connected' });
    }

    if (Date.now() - device.lastActive > 20000) {
        return res.status(503).json({ error: 'Mobile device is offline' });
    }
    device.lastActive = Date.now();

    const fileName = path.basename(filePath);
    // Sanitize filename for Windows filesystem
    const cleanFileName = fileName.replace(/[<>:"/\\|?*]/g, '_');
    try {
        fs.mkdirSync(downloadFolder, { recursive: true });
    } catch (e) {}
    const saveDestination = path.join(downloadFolder, cleanFileName);
    const targetUrl = `http://${device.ip}:${device.port}/api/fs/file?path=${encodeURIComponent(filePath)}&auth=${secretToken}`;

    const fileStream = fs.createWriteStream(saveDestination);
    let entry = null;

    fileStream.on('error', (err) => {
        console.error('[Download-Direct] File write stream error:', err);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Failed to write file: ' + err.message });
        }
    });

    const request = http.get(targetUrl, (remoteRes) => {
        if (remoteRes.statusCode !== 200) {
            try { fileStream.close(); } catch (e) {}
            fs.unlink(saveDestination, () => {});
            return res.status(remoteRes.statusCode).json({ error: 'Failed to download file from phone (HTTP ' + remoteRes.statusCode + ')' });
        }

        remoteRes.pipe(fileStream);

        fileStream.on('finish', () => {
            try { fileStream.close(); } catch (e) {}
            try {
                const stat = fs.existsSync(saveDestination) ? fs.statSync(saveDestination) : null;
                const size = stat ? stat.size : 0;
                let sizeLabel = size + ' B';
                if (size >= 1024 * 1024 * 1024) sizeLabel = (size / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
                else if (size >= 1024 * 1024) sizeLabel = (size / (1024 * 1024)).toFixed(1) + ' MB';
                else if (size >= 1024) sizeLabel = (size / 1024).toFixed(1) + ' KB';
                const ext = cleanFileName.includes('.') ? cleanFileName.split('.').pop().toLowerCase() : '';
                const fileId = crypto.randomBytes(8).toString('hex') + Date.now().toString(36);
                entry = {
                    id: fileId,
                    name: cleanFileName,
                    size: size,
                    sizeLabel: sizeLabel,
                    ext: ext,
                    type: 'file',
                    path: saveDestination,
                    uploadedBy: (device && device.name) || 'Mobile Phone',
                    sharedAt: Date.now(),
                    downloadUrl: `/api/download/${fileId}`,
                    ownerSessionId: req.sessionId || 'mobile'
                };
                const existingIdx = fileRegistry.findIndex(x => (x.path && x.path === saveDestination) || (x.name === cleanFileName && x.size === size));
                if (existingIdx >= 0) {
                    fileRegistry[existingIdx] = entry;
                } else {
                    fileRegistry.unshift(entry);
                }
            } catch (err) {
                console.warn('download-direct registry error:', err);
            }
            if (!res.headersSent) {
                res.json({ success: true, savedPath: saveDestination, fileName: cleanFileName, entry });
            }
        });
    });

    request.on('error', (err) => {
        console.error('[Download-Direct] Request error:', err);
        try { fileStream.close(); } catch (e) {}
        fs.unlink(saveDestination, () => {});
        if (!res.headersSent) {
            res.status(502).json({ error: err.message });
        }
    });
});

// Share event notification from mobile (registers sent or direct shared files to Share Hub)
app.post('/api/files/share-event', (req, res) => {
    try {
        const { files, deviceName, savedPath } = req.body;
        const incoming = Array.isArray(files) ? files : (files ? [files] : (req.body.name ? [req.body] : []));
        for (const f of incoming) {
            if (!f || !f.name) continue;
            const ext = (f.name.lastIndexOf('.') > 0) ? f.name.substring(f.name.lastIndexOf('.') + 1).toLowerCase() : (f.ext || '');
            let size = typeof f.size === 'number' ? f.size : 0;
            const localFilePath = f.savedPath || (f.path && fs.existsSync(f.path) ? f.path : path.join(downloadFolder, f.name));
            if (!size && localFilePath && fs.existsSync(localFilePath)) {
                try { size = fs.statSync(localFilePath).size; } catch (e) {}
            }
            let sizeLabel = f.sizeLabel;
            if (!sizeLabel) {
                if (size >= 1024 * 1024 * 1024) sizeLabel = (size / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
                else if (size >= 1024 * 1024) sizeLabel = (size / (1024 * 1024)).toFixed(1) + ' MB';
                else if (size >= 1024) sizeLabel = (size / 1024).toFixed(1) + ' KB';
                else sizeLabel = size + ' B';
            }

            const fileId = f.id || crypto.randomBytes(8).toString('hex') + Date.now().toString(36);
            const entry = {
                id: fileId,
                name: f.name,
                size: size,
                sizeLabel: sizeLabel,
                ext: ext,
                type: 'file',
                path: localFilePath,
                uploadedBy: f.uploadedBy || deviceName || (req.body.device ? req.body.device.name : 'Mobile Phone'),
                sharedAt: f.sharedAt || Date.now(),
                downloadUrl: f.downloadUrl || `/api/download/${fileId}`,
                ownerSessionId: f.ownerSessionId || req.sessionId || 'mobile'
            };
            const existingIdx = fileRegistry.findIndex(x => (localFilePath && x.path === localFilePath) || (x.name === f.name && x.size === size));
            if (existingIdx >= 0) {
                fileRegistry[existingIdx] = { ...fileRegistry[existingIdx], ...entry, sharedAt: Date.now() };
            } else {
                fileRegistry.unshift(entry);
            }
        }
        res.json({ success: true, count: fileRegistry.length });
    } catch (err) {
        console.error('share-event error:', err);
        res.status(500).json({ error: err.message });
    }
});

// Direct upload/push from PC to Phone (Electron Host feature)
app.post('/api/mobile/fs/upload-direct', (req, res) => {
    const { deviceId, path: filePath, targetDir } = req.body;
    const device = mobileDevices[deviceId];
    if (!device) {
        return res.status(404).json({ error: 'Mobile device not connected' });
    }
    if (!filePath || !fs.existsSync(filePath)) {
        return res.status(400).json({ error: 'File does not exist on PC' });
    }

    try {
        const fileName = path.basename(filePath);
        const stat = fs.statSync(filePath);
        const targetUrl = `http://${device.ip}:${device.port}/api/fs/upload?name=${encodeURIComponent(fileName)}&dir=${encodeURIComponent(targetDir || '')}&auth=${secretToken}`;

        const reqOptions = {
            method: 'POST',
            headers: {
                'Content-Length': stat.size,
                'Content-Type': 'application/octet-stream'
            }
        };

        const uploadReq = http.request(targetUrl, reqOptions, (remoteRes) => {
            let body = '';
            remoteRes.on('data', chunk => body += chunk);
            remoteRes.on('end', () => {
                // Register transferred file in fileRegistry
                try {
                    const fileId = crypto.randomBytes(8).toString('hex') + Date.now().toString(36);
                    let sizeLabel = stat.size + ' B';
                    if (stat.size >= 1024 * 1024 * 1024) sizeLabel = (stat.size / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
                    else if (stat.size >= 1024 * 1024) sizeLabel = (stat.size / (1024 * 1024)).toFixed(1) + ' MB';
                    else if (stat.size >= 1024) sizeLabel = (stat.size / 1024).toFixed(1) + ' KB';
                    const ext = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';
                    const entry = {
                        id: fileId,
                        name: fileName,
                        size: stat.size,
                        sizeLabel: sizeLabel,
                        ext: ext,
                        type: 'file',
                        path: filePath,
                        uploadedBy: 'My PC',
                        sharedAt: Date.now(),
                        downloadUrl: `/api/download/${fileId}`,
                        ownerSessionId: req.sessionId || 'host'
                    };
                    const existingIdx = fileRegistry.findIndex(x => (x.path && x.path === filePath) || (x.name === fileName && x.size === stat.size));
                    if (existingIdx >= 0) {
                        fileRegistry[existingIdx].sharedAt = Date.now();
                    } else {
                        fileRegistry.unshift(entry);
                    }
                } catch (regErr) {
                    console.warn('upload-direct registry error:', regErr);
                }

                try {
                    const parsed = JSON.parse(body);
                    res.json(parsed);
                } catch (e) {
                    res.json({ success: remoteRes.statusCode === 200, fileName });
                }
            });
        });

        uploadReq.on('error', (err) => {
            res.status(502).json({ error: 'Failed to push file to phone: ' + err.message });
        });

        fs.createReadStream(filePath).pipe(uploadReq);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Stream upload for browser-based drag and drop to Phone
app.post('/api/mobile/fs/upload-stream', (req, res) => {
    const deviceId = req.query.deviceId;
    const fileName = req.query.name || 'uploaded_file';
    const targetDir = req.query.targetDir || '';
    const device = mobileDevices[deviceId];
    if (!device) {
        return res.status(404).json({ error: 'Mobile device not connected' });
    }

    const targetUrl = `http://${device.ip}:${device.port}/api/fs/upload?name=${encodeURIComponent(fileName)}&dir=${encodeURIComponent(targetDir)}&auth=${secretToken}`;
    const uploadReq = http.request(targetUrl, {
        method: 'POST',
        headers: {
            'Content-Length': req.headers['content-length'] || 0,
            'Content-Type': 'application/octet-stream'
        }
    }, (remoteRes) => {
        let body = '';
        remoteRes.on('data', chunk => body += chunk);
        remoteRes.on('end', () => {
            // Register in fileRegistry
            try {
                const fileSize = parseInt(req.headers['content-length'] || 0, 10);
                const fileId = crypto.randomBytes(8).toString('hex') + Date.now().toString(36);
                let sizeLabel = fileSize + ' B';
                if (fileSize >= 1024 * 1024 * 1024) sizeLabel = (fileSize / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
                else if (fileSize >= 1024 * 1024) sizeLabel = (fileSize / (1024 * 1024)).toFixed(1) + ' MB';
                else if (fileSize >= 1024) sizeLabel = (fileSize / 1024).toFixed(1) + ' KB';
                const ext = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';
                const entry = {
                    id: fileId,
                    name: fileName,
                    size: fileSize,
                    sizeLabel: sizeLabel,
                    ext: ext,
                    type: 'file',
                    path: null,
                    uploadedBy: 'My PC',
                    sharedAt: Date.now(),
                    downloadUrl: `/api/download/${fileId}`,
                    ownerSessionId: req.sessionId || 'host'
                };
                fileRegistry.unshift(entry);
            } catch (streamErr) {
                console.warn('upload-stream registry error:', streamErr);
            }

            try {
                res.json(JSON.parse(body));
            } catch (e) {
                res.json({ success: remoteRes.statusCode === 200, fileName });
            }
        });
    });

    uploadReq.on('error', (err) => {
        res.status(502).json({ error: 'Failed to stream to phone: ' + err.message });
    });

    req.pipe(uploadReq);
});

// Toggle mobile readOnly mode
app.post('/api/mobile/toggle-readonly', (req, res) => {
    const { deviceId, readOnly } = req.body;
    const device = mobileDevices[deviceId];
    if (!device) {
        return res.status(404).json({ error: 'Mobile device not connected' });
    }

    const postData = JSON.stringify({ readOnly: !!readOnly });
    const reqOptions = {
        hostname: device.ip,
        port: device.port,
        path: `/api/set-readonly?auth=${secretToken}`,
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(postData)
        }
    };

    const request = http.request(reqOptions, (remoteRes) => {
        device.readOnly = !!readOnly;
        res.json({ success: true, readOnly: device.readOnly });
    });

    request.on('error', (err) => {
        res.status(502).json({ error: 'Could not contact mobile to toggle permission: ' + err.message });
    });

    request.write(postData);
    request.end();
});// ==========================================
// Fylo v4: PC File Explorer Endpoints (for Mobile Companion & Host)
// ==========================================

let cachedDriveMetrics = null;
let lastDriveMetricsTime = 0;

function getWindowsDrives() {
    const drives = [];
    const now = Date.now();
    if (cachedDriveMetrics && (now - lastDriveMetricsTime < 20000)) {
        return cachedDriveMetrics;
    }

    let psDrives = {};
    if (process.platform === 'win32') {
        try {
            const stdout = execSync('powershell.exe -NoProfile -Command "Get-PSDrive -PSProvider FileSystem | Select-Object Root, Free, Used | ConvertTo-Json -Compress"', {
                encoding: 'utf8',
                timeout: 3000,
                stdio: ['pipe', 'pipe', 'ignore']
            });
            const parsed = JSON.parse(stdout.trim());
            const list = Array.isArray(parsed) ? parsed : [parsed];
            for (const d of list) {
                if (d && d.Root) {
                    const rootKey = d.Root.toUpperCase();
                    const free = Number(d.Free) || 0;
                    const used = Number(d.Used) || 0;
                    psDrives[rootKey] = {
                        free: free,
                        used: used,
                        total: free + used
                    };
                }
            }
        } catch (e) {}
    }

    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    for (const letter of letters) {
        const root = `${letter}:\\`;
        try {
            if (fs.existsSync(root)) {
                const rootKey = root.toUpperCase();
                const metrics = psDrives[rootKey] || { free: 0, used: 0, total: 0 };
                drives.push({
                    name: `Local Disk (${letter}:)`,
                    label: `Local Disk (${letter}:)`,
                    mount: `${letter}:`,
                    path: root,
                    free: metrics.free,
                    used: metrics.used,
                    total: metrics.total
                });
            }
        } catch (e) {}
    }

    cachedDriveMetrics = drives;
    lastDriveMetricsTime = now;
    return drives;
}

function getQuickAccessShortcuts() {
    const home = os.homedir();
    const candidates = [
        { name: 'Downloads', paths: [path.join(home, 'Downloads')], icon: 'download' },
        { name: 'Pictures', paths: [path.join(home, 'Pictures'), path.join(home, 'OneDrive', 'Pictures')], icon: 'image' },
        { name: 'Screenshots', paths: [
            path.join(home, 'Pictures', 'Screenshots'),
            path.join(home, 'OneDrive', 'Pictures', 'Screenshots'),
            path.join(home, 'Screenshots')
        ], icon: 'camera' },
        { name: 'Desktop', paths: [path.join(home, 'Desktop'), path.join(home, 'OneDrive', 'Desktop')], icon: 'desktop' },
        { name: 'Documents', paths: [path.join(home, 'Documents'), path.join(home, 'OneDrive', 'Documents')], icon: 'file' },
        { name: 'Videos', paths: [path.join(home, 'Videos')], icon: 'video' },
        { name: 'Music', paths: [path.join(home, 'Music')], icon: 'music' }
    ];

    const shortcuts = [];
    for (const item of candidates) {
        for (const p of item.paths) {
            try {
                if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
                    shortcuts.push({ name: item.name, path: p, icon: item.icon });
                    break;
                }
            } catch (e) {}
        }
    }
    return shortcuts;
}

app.get('/api/pc/explorer/quick-access', requireClientAuthorized, (req, res) => {
    res.json({
        drives: getWindowsDrives(),
        shortcuts: getQuickAccessShortcuts()
    });
});

app.get('/api/pc/explorer/list', requireClientAuthorized, (req, res) => {
    let targetPath = req.query.path;
    if (!targetPath || targetPath === 'undefined' || targetPath === 'undefined\\') {
        targetPath = path.join(os.homedir(), 'Downloads');
    }

    // Normalize Windows drive paths like "C:" -> "C:\"
    targetPath = path.normalize(targetPath);
    if (targetPath.length === 2 && targetPath[1] === ':') {
        targetPath += '\\';
    }
    // Remove trailing slash for subdirectories so path.dirname resolves the actual parent
    if (targetPath.length > 3 && (targetPath.endsWith('\\') || targetPath.endsWith('/'))) {
        targetPath = targetPath.slice(0, -1);
    }

    try {
        if (!fs.existsSync(targetPath)) {
            // Fallback to user home directory if target path not found
            targetPath = os.homedir();
        }

        const stat = fs.statSync(targetPath);
        if (!stat.isDirectory()) {
            return res.status(400).json({ error: 'Path is not a directory' });
        }

        const entries = fs.readdirSync(targetPath, { withFileTypes: true });
        const items = [];

        for (const entry of entries) {
            if (entry.name.startsWith('$') || entry.name.startsWith('.')) continue;
            const fullPath = path.join(targetPath, entry.name);
            let size = 0;
            let mtime = 0;
            try {
                const s = fs.statSync(fullPath);
                size = s.size;
                mtime = s.mtimeMs;
            } catch (err) {
                // Inaccessible file / folder
                continue;
            }

            const isDir = entry.isDirectory();
            const ext = isDir ? '' : path.extname(entry.name).replace('.', '').toLowerCase();

            items.push({
                name: entry.name,
                path: fullPath,
                isDir: isDir,
                size: isDir ? 0 : size,
                ext: ext,
                modified: mtime
            });
        }

        items.sort((a, b) => {
            const timeA = Number(a.modified || 0);
            const timeB = Number(b.modified || 0);
            if (timeA !== timeB) return timeB - timeA;
            if (a.isDir && !b.isDir) return -1;
            if (!a.isDir && b.isDir) return 1;
            return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        });

        const isRootDrive = (targetPath.length === 3 && targetPath[1] === ':' && targetPath[2] === '\\');
        const parent = isRootDrive ? '' : path.dirname(targetPath);

        res.json({
            path: targetPath,
            parent: (parent && parent !== targetPath) ? parent : '',
            items: items
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/pc/explorer/file', requireClientAuthorized, (req, res) => {
    const filePath = req.query.path;
    const download = req.query.download === '1';

    if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).send('File not found');
    }

    try {
        const stat = fs.statSync(filePath);
        if (stat.isDirectory()) {
            if (download) {
                const folderName = path.basename(filePath) || 'folder';
                const zipName = folderName + '.zip';
                res.setHeader('Content-Type', 'application/zip');
                res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(zipName)}"; filename*=UTF-8''${encodeURIComponent(zipName)}`);
                res.setHeader('Cache-Control', 'no-cache, no-transform');
                const archive = archiver('zip', { zlib: { level: 5 } });
                archive.on('error', (err) => {
                    console.error('PC Explorer folder zip error:', err);
                    if (!res.headersSent) res.status(500).send('Zip creation failed.');
                });
                archive.pipe(res);
                archive.directory(filePath, folderName);
                archive.finalize();
                return;
            }
            return res.status(400).send('Path is a directory');
        }

        const fileName = path.basename(filePath);
        const fileSize = stat.size;
        const range = req.headers.range;

        const ext = path.extname(filePath).toLowerCase();
        const mimeMap = {
            '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
            '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
            '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
            '.avi': 'video/x-msvideo', '.wmv': 'video/x-ms-wmv', '.flv': 'video/x-flv', '.ts': 'video/mp2t',
            '.m4v': 'video/mp4', '.3gp': 'video/3gpp',
            '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
            '.aac': 'audio/aac', '.opus': 'audio/opus',
            '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
            '.zip': 'application/zip'
        };
        if (mimeMap[ext]) {
            res.setHeader('Content-Type', mimeMap[ext]);
        }

        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        if (download) {
            res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
        }

        if (range) {
            const parts = range.replace(/bytes=/, "").split("-");
            const start = parseInt(parts[0], 10);
            const isMedia = (mimeMap[ext] || '').startsWith('video/') || (mimeMap[ext] || '').startsWith('audio/');
            // Bounded 16MB chunk for open-ended media streaming so seeking responds in milliseconds without pipe congestion
            const maxChunk = (isMedia && !download) ? (16 * 1024 * 1024) : fileSize;
            const end = parts[1] ? parseInt(parts[1], 10) : Math.min(start + maxChunk - 1, fileSize - 1);

            if (start >= fileSize || end >= fileSize || start > end) {
                res.setHeader('Content-Range', `bytes */${fileSize}`);
                return res.status(416).send('Requested Range Not Satisfiable');
            }

            const chunksize = (end - start) + 1;
            res.status(206);
            res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
            res.setHeader('Content-Length', chunksize);

            const stream = fs.createReadStream(filePath, { start, end });
            res.on('close', () => { stream.destroy(); });
            res.on('error', () => { stream.destroy(); });
            stream.pipe(res);
        } else {
            res.setHeader('Content-Length', fileSize);
            const stream = fs.createReadStream(filePath);
            res.on('close', () => { stream.destroy(); });
            res.on('error', () => { stream.destroy(); });
            stream.pipe(res);
        }
    } catch (e) {
        res.status(500).send(e.message);
    }
});

// Download batch of mobile files (Zip stream or direct Electron save)
app.post('/api/mobile/fs/download-batch', async (req, res) => {
    let { deviceId, paths } = req.body;
    let device = deviceId ? mobileDevices[deviceId] : null;
    if (!device) {
        const activeDevices = Object.values(mobileDevices).filter(d => (Date.now() - d.lastActive) <= 60000);
        if (activeDevices.length > 0) {
            device = activeDevices[0];
            deviceId = device.id;
        }
    }
    if (!device) {
        return res.status(404).json({ error: 'Mobile device not connected' });
    }
    if (device.allowFullPhoneAccess === false) {
        return res.status(403).json({ error: 'Full phone storage sharing is disabled by phone user. Only ShareHub is enabled.' });
    }
    if (!Array.isArray(paths) || paths.length === 0) {
        return res.status(400).json({ error: 'No files specified' });
    }

    const zipName = `fylo-batch-${Date.now().toString(36)}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

    const archive = archiver('zip', { zlib: { level: 5 } });
    archive.on('error', err => {
        if (!res.headersSent) res.status(500).send('Zip failed');
    });
    archive.pipe(res);

    for (const filePath of paths) {
        const fileName = path.basename(filePath);
        const targetUrl = `http://${device.ip}:${device.port}/api/fs/file?path=${encodeURIComponent(filePath)}&auth=${secretToken}`;

        await new Promise((resolve) => {
            const getReq = http.get(targetUrl, (fileRes) => {
                if (fileRes.statusCode === 200) {
                    archive.append(fileRes, { name: fileName });
                    fileRes.on('end', resolve);
                    fileRes.on('error', resolve);
                } else {
                    resolve();
                }
            });
            getReq.on('error', resolve);
            getReq.setTimeout(15000, () => {
                getReq.destroy();
                resolve();
            });
        });
    }

    archive.finalize();
});

// Admin Security Lockdown: Host-only access for all /api/admin/* management endpoints
app.use('/api/admin', (req, res, next) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }
    next();
});

// Admin Password Verification
app.post('/api/admin/verify', (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }
    const { password } = req.body;
    if (password && password === adminPassword) {
        return res.json({ valid: true });
    }
    return res.status(401).json({ valid: false, error: 'Incorrect admin password' });
});

// Change Admin Password
app.post('/api/admin/change-password', (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }
    const { currentPassword, newPassword } = req.body;
    if (currentPassword !== adminPassword) {
        return res.status(401).json({ error: 'Current admin password is incorrect' });
    }
    if (!newPassword || newPassword.trim().length < 4) {
        return res.status(400).json({ error: 'Password must be at least 4 characters long' });
    }
    adminPassword = newPassword.trim();
    try {
        fs.writeFileSync(adminPassPath, adminPassword, 'utf8');
    } catch (e) {}
    res.json({ success: true, message: 'Admin password updated successfully' });
});

// Safely move PC file to Windows Recycle Bin (HOST ONLY, NO PASSWORD NEEDED)
app.post('/api/pc/trash-file', async (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Remote clients are strictly read-only and cannot delete or modify host PC files.' });
    }
    const { filePath } = req.body;
    if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'File or directory not found' });
    }
    try {
        await shell.trashItem(filePath);
        res.json({ success: true, trashed: true, message: 'File moved to Recycle Bin' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to move item to Recycle Bin: ' + err.message });
    }
});

// Open PC file with default system application (HOST ONLY)
app.post('/api/pc/open-file', async (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host only' });
    }
    const { filePath } = req.body;
    if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'File not found' });
    }
    try {
        if (shell && typeof shell.openPath === 'function') {
            const errStr = await shell.openPath(filePath);
            if (errStr) {
                return res.status(500).json({ error: errStr });
            }
            return res.json({ success: true, message: 'Opened file with default application' });
        } else {
            const { exec } = require('child_process');
            exec(`start "" "${filePath}"`);
            return res.json({ success: true, message: 'Opened file' });
        }
    } catch (err) {
        res.status(500).json({ error: 'Failed to open file: ' + err.message });
    }
});

// Reveal PC file in File Explorer (HOST ONLY)
app.post('/api/pc/reveal-file', (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host only' });
    }
    const { filePath } = req.body;
    if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'File not found' });
    }
    try {
        if (shell && typeof shell.showItemInFolder === 'function') {
            shell.showItemInFolder(filePath);
            return res.json({ success: true, message: 'Revealed file in File Explorer' });
        } else {
            const { exec } = require('child_process');
            exec(`explorer.exe /select,"${filePath}"`);
            return res.json({ success: true, message: 'Revealed file in File Explorer' });
        }
    } catch (err) {
        res.status(500).json({ error: 'Failed to reveal file: ' + err.message });
    }
});

// Safely move Phone file to Mobile .trash Recycle Bin (HOST ONLY)
app.post('/api/mobile/fs/trash-file', (req, res) => {
    if (!isLocalHostIp(req.ip)) {
        return res.status(403).json({ error: '403 Forbidden: Host Only' });
    }
    const { deviceId, path: filePath } = req.body;
    const device = mobileDevices[deviceId];
    if (!device) {
        return res.status(404).json({ error: 'Mobile device not connected' });
    }
    if (device.allowFullPhoneAccess === false) {
        return res.status(403).json({ error: 'Full phone storage sharing is disabled by phone user. Only ShareHub is enabled.' });
    }

    const postData = JSON.stringify({ path: filePath });
    const reqOptions = {
        hostname: device.ip,
        port: device.port,
        path: `/api/fs/trash?auth=${secretToken}`,
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(postData)
        }
    };

    const request = http.request(reqOptions, (remoteRes) => {
        let data = '';
        remoteRes.on('data', chunk => data += chunk);
        remoteRes.on('end', () => {
            try {
                const parsed = JSON.parse(data);
                res.status(remoteRes.statusCode).json(parsed);
            } catch (e) {
                res.status(remoteRes.statusCode).json({ success: remoteRes.statusCode === 200 });
            }
        });
    });

    request.on('error', (err) => {
        res.status(502).json({ error: 'Could not contact mobile to trash file: ' + err.message });
    });

    request.write(postData);
    request.end();
});


let isDormant = false;
let mainWindow = null;
let appTray = null;
let isQuitting = false;
let beaconTimer = null;

function hasActiveConnections() {
    const activeMobile = Object.keys(mobileDevices || {}).length;
    const activePc = Object.keys(devices || {}).length;
    return (activeMobile + activePc) > 0;
}

function enterDormantMode() {
    if (isDormant) return;
    if (!systemSettings.dormantMode) return;
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) return;
    if (hasActiveConnections()) return;

    isDormant = true;
    if (beaconTimer) {
        clearInterval(beaconTimer);
        beaconTimer = null;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('power-mode-change', 'dormant');
    }
    updateTrayMenu();
    console.log('[Fylo Power] Entered Ultra-Low Power Standby mode (~0% CPU, UDP knock ready)');
}

function wakeServerFromDormancy(sourceName) {
    const wasDormant = isDormant;
    isDormant = false;

    if (!beaconTimer) {
        startBeaconTimer();
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('power-mode-change', 'active');
    }
    updateTrayMenu();

    if (wasDormant) {
        console.log(`[Fylo Power] Woke from Ultra-Low Standby! Source: ${sourceName || 'Device knock'}`);
        if (electronApp && Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
            try {
                if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
                    new Notification({
                        title: 'Fylo Auto-Connected',
                        body: `Seamlessly linked with ${sourceName || 'Android phone'}`,
                        silent: true
                    }).show();
                }
            } catch (e) {}
        }
    }
}

function createTray() {
    if (appTray || !electronApp) return;
    try {
        const iconPath = path.join(electronApp.getAppPath(), 'icon.ico');
        let trayIcon;
        if (fs.existsSync(iconPath)) {
            trayIcon = nativeImage.createFromPath(iconPath);
        } else {
            trayIcon = nativeImage.createEmpty();
        }

        appTray = new Tray(trayIcon);
        appTray.setToolTip('Fylo - Seamless Sharing');

        updateTrayMenu();

        appTray.on('double-click', () => {
            toggleWindowVisibility();
        });

        appTray.on('click', () => {
            toggleWindowVisibility();
        });
    } catch (e) {
        console.warn('[Tray] Failed to create system tray:', e.message);
    }
}

function toggleWindowVisibility() {
    if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow();
        return;
    }
    if (mainWindow.isVisible()) {
        mainWindow.hide();
        if (systemSettings.dormantMode && !hasActiveConnections()) {
            enterDormantMode();
        }
    } else {
        wakeServerFromDormancy('Tray Open');
        mainWindow.show();
        mainWindow.focus();
    }
}

function updateTrayMenu() {
    if (!appTray) return;
    try {
        const connectedCount = Object.keys(mobileDevices || {}).length;
        let statusLabel = '🟢 Status: Active (Listening)';
        if (isDormant) {
            statusLabel = '🌙 Status: Standby (~0% CPU)';
        } else if (connectedCount > 0) {
            statusLabel = `🟢 Status: Connected (${connectedCount} device${connectedCount > 1 ? 's' : ''})`;
        }

        const contextMenu = Menu.buildFromTemplate([
            { label: statusLabel, enabled: false },
            { type: 'separator' },
            {
                label: 'Open Fylo',
                click: () => {
                    wakeServerFromDormancy('Tray Open');
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.show();
                        mainWindow.focus();
                    } else {
                        createWindow();
                    }
                }
            },
            { type: 'separator' },
            {
                label: 'Start with Windows',
                type: 'checkbox',
                checked: !!systemSettings.startOnBoot,
                click: (item) => {
                    persistSystemSettings({ startOnBoot: item.checked });
                }
            },
            {
                label: 'Start Minimized to Tray',
                type: 'checkbox',
                checked: !!systemSettings.startMinimized,
                click: (item) => {
                    persistSystemSettings({ startMinimized: item.checked });
                }
            },
            {
                label: 'Ultra-Low Power Standby',
                type: 'checkbox',
                checked: !!systemSettings.dormantMode,
                click: (item) => {
                    persistSystemSettings({ dormantMode: item.checked });
                    if (!item.checked && isDormant) {
                        wakeServerFromDormancy('Setting disabled');
                    } else if (item.checked && mainWindow && !mainWindow.isVisible() && !hasActiveConnections()) {
                        enterDormantMode();
                    }
                }
            },
            { type: 'separator' },
            {
                label: 'Quit Fylo',
                click: () => {
                    isQuitting = true;
                    teardownConnections();
                    electronApp.quit();
                }
            }
        ]);

        appTray.setContextMenu(contextMenu);
    } catch (e) {
        console.warn('[Tray] Error updating tray menu:', e.message);
    }
}

setInterval(() => {
    const now = Date.now();
    for (const id in devices) {
        if (now - devices[id].lastActive > 60000) {
            delete devices[id];
        }
    }
    for (const id in mobileDevices) {
        if (now - mobileDevices[id].lastActive > 60000) {
            delete mobileDevices[id];
        }
    }
    if (systemSettings.dormantMode && !hasActiveConnections() && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        enterDormantMode();
    }
}, 10000);

function createWindow() {
    const shouldStartHidden = process.argv.includes('--hidden') || !!systemSettings.startMinimized;

    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        show: !shouldStartHidden,
        icon: path.join(electronApp.getAppPath(), 'icon.ico'),
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        }
    });

    if (shouldStartHidden) {
        console.log('[Fylo Startup] Starting hidden in system tray (Ultra-Low Power Standby mode)');
        enterDormantMode();
    }

    mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
        console.log(`[RENDERER] (${level}) ${message} [${sourceId}:${line}]`);
    });

    mainWindow.loadURL(`http://localhost:${PORT}`);

    // Mouse back & forward button navigation in Windows Electron
    mainWindow.on('app-command', (event, cmd) => {
        if (cmd === 'browser-backward') {
            mainWindow.webContents.send('mouse-back');
        } else if (cmd === 'browser-forward') {
            mainWindow.webContents.send('mouse-forward');
        }
    });

    // Prompt user on window close instead of silently hiding to tray
    mainWindow.on('close', (event) => {
        if (!isQuitting) {
            event.preventDefault();

            const choice = dialog.showMessageBoxSync(mainWindow, {
                type: 'question',
                buttons: ['Exit Fylo', 'Minimize to Tray', 'Cancel'],
                defaultId: 0,
                cancelId: 2,
                title: 'Fylo',
                message: 'Do you want to exit Fylo or minimize to the system tray?',
                detail: 'Minimizing to tray keeps Fylo active in the background for instant transfers and phone sync.',
                noLink: true
            });

            if (choice === 0) {
                // Exit Fylo completely
                isQuitting = true;
                teardownConnections();
                electronApp.quit();
            } else if (choice === 1) {
                // Minimize to Tray
                mainWindow.hide();
                if (systemSettings.dormantMode && !hasActiveConnections()) {
                    enterDormantMode();
                }
                if (electronApp && Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
                    try {
                        new Notification({
                            title: 'Fylo Minimized to Tray',
                            body: 'Fylo is running in the background. Click the tray icon anytime to restore.',
                            silent: true
                        }).show();
                    } catch (e) {}
                }
            }
            // choice === 2: Cancel (event.preventDefault was already called, window stays open)
            return false;
        }
    });

    // Custom window close IPC bridge (routes through native window close dialog)
    ipcMain.on('window-close', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.close();
        }
    });

    ipcMain.on('app-close', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.close();
        }
    });

    let activeDownloads = {};

    ipcMain.on('cancel-download', (event, id) => {
        const item = activeDownloads[id];
        if (item) {
            item.cancel();
            delete activeDownloads[id];
        }
    });

    ipcMain.on('trigger-electron-download', (event, url) => {
        mainWindow.webContents.session.downloadURL(url);
    });

    ipcMain.on('toggle-clipboard-sync', (event, enabled) => {
        clipboardSyncEnabled = enabled;
    });

    mainWindow.webContents.session.on('will-download', (event, item, webContents) => {
        const urlParts = item.getURL().split('/');
        let fileIdRaw = urlParts[urlParts.length - 1];
        if (fileIdRaw.includes('?')) {
            fileIdRaw = fileIdRaw.split('?')[0];
        }
        let fileId = decodeURIComponent(fileIdRaw);
        activeDownloads[fileId] = item;
        item.setSavePath(path.join(downloadFolder, item.getFilename()));

        item.on('updated', (event, state) => {
            if (state === 'progressing') {
                mainWindow.webContents.send('download-progress', {
                    id: fileId,
                    received: item.getReceivedBytes(),
                    total: item.getTotalBytes()
                });
            }
        });

        item.once('done', (event, state) => {
            delete activeDownloads[fileId];
            mainWindow.webContents.send('download-done', {
                id: fileId,
                success: state === 'completed',
                savePath: item.getSavePath()
            });
        });
    });

    ipcMain.handle('select-folder', async () => {
        const result = await dialog.showOpenDialog(mainWindow, {
            properties: ['openDirectory']
        });
        if (!result.canceled && result.filePaths.length > 0) {
            downloadFolder = result.filePaths[0];
            return downloadFolder;
        }
        return downloadFolder;
    });

    ipcMain.handle('get-folder', () => {
        return downloadFolder;
    });

    // Select folders to share
    ipcMain.handle('select-folders-to-share', async () => {
        const result = await dialog.showOpenDialog(mainWindow, {
            properties: ['openDirectory', 'multiSelections'],
            title: 'Select Folders to Share'
        });
        if (!result.canceled && result.filePaths.length > 0) {
            return result.filePaths;
        }
        return [];
    });

    ipcMain.handle('show-in-folder', (event, filePath) => {
        if (filePath && fs.existsSync(filePath)) {
            shell.showItemInFolder(filePath);
            return true;
        }
        return false;
    });

    ipcMain.handle('open-path', (event, filePath) => {
        if (filePath && fs.existsSync(filePath)) {
            shell.openPath(filePath);
            return true;
        }
        return false;
    });
}

const DISCOVERY_PORT = 41234;
let udpServer = null;

function startBeaconTimer() {
    if (beaconTimer) clearInterval(beaconTimer);
    beaconTimer = setInterval(() => {
        if (!udpServer || isDormant) return;
        try {
            const beacon = JSON.stringify({
                type: 'FYLO_PC_BEACON',
                name: os.hostname() || 'Windows Host',
                ip: getActiveIp(),
                port: PORT,
                token: secretToken,
                version: APP_VERSION
            });
            const buf = Buffer.from(beacon, 'utf8');
            udpServer.send(buf, 0, buf.length, DISCOVERY_PORT, '255.255.255.255', () => {});
        } catch (e) {}
    }, 3500);
}

function startUdpDiscovery() {
    try {
        udpServer = dgram.createSocket({ type: 'udp4', reuseAddr: true });

        udpServer.on('error', (err) => {
            console.warn('[UDP Discovery] Socket error:', err.message);
            try { udpServer.close(); } catch(e) {}
        });

        udpServer.on('message', (msg, rinfo) => {
            try {
                const str = msg.toString('utf8');
                let parsed = null;
                try {
                    parsed = JSON.parse(str);
                } catch(e) {}

                if (str.includes('FYLO_DISCOVERY_PING') || (parsed && (parsed.type === 'FYLO_DISCOVERY_PING' || parsed.type === 'FYLO_PHONE_BEACON' || parsed.type === 'FYLO_WAKE_KNOCK'))) {
                    const senderIp = (rinfo.address || '').replace(/^::ffff:/, '');
                    const phoneId = parsed?.deviceId || parsed?.id;
                    const phoneName = parsed?.name || parsed?.model || 'Android Phone';
                    const phonePort = parsed?.port ? parseInt(parsed.port, 10) : 8080;

                    // Immediately wake server from standby!
                    wakeServerFromDormancy(phoneName);

                    const beacon = JSON.stringify({
                        type: 'FYLO_PC_BEACON',
                        name: os.hostname() || 'Windows Host',
                        ip: getActiveIp(),
                        port: PORT,
                        token: secretToken,
                        version: APP_VERSION
                    });
                    const buf = Buffer.from(beacon, 'utf8');
                    udpServer.send(buf, 0, buf.length, rinfo.port, rinfo.address, () => {});

                    if (phoneId && savedDevices[phoneId] && savedDevices[phoneId].autoConnect !== false) {
                        savedDevices[phoneId].ip = senderIp;
                        if (phonePort) savedDevices[phoneId].port = phonePort;
                        probeAndActivateDevice(savedDevices[phoneId]).catch(() => {});
                    } else if (senderIp) {
                        // Check if senderIp matches any saved device
                        let matched = false;
                        for (const sId in savedDevices) {
                            if (savedDevices[sId].ip === senderIp && savedDevices[sId].autoConnect !== false) {
                                matched = true;
                                probeAndActivateDevice(savedDevices[sId]).catch(() => {});
                                break;
                            }
                        }
                        // If only 1 saved device exists with autoConnect true, and its IP might have changed, probe this senderIp
                        if (!matched) {
                            const savedList = Object.values(savedDevices).filter(d => d.autoConnect !== false);
                            if (savedList.length === 1 && !mobileDevices[savedList[0].id]) {
                                const candidate = { ...savedList[0], ip: senderIp, port: phonePort || savedList[0].port || 8080 };
                                probeAndActivateDevice(candidate).then(ok => {
                                    if (ok && savedDevices[candidate.id]) {
                                        savedDevices[candidate.id].ip = senderIp;
                                        persistSavedDevices();
                                    }
                                }).catch(() => {});
                            }
                        }
                    }
                }
            } catch (e) {}
        });

        udpServer.bind(DISCOVERY_PORT, () => {
            try {
                udpServer.setBroadcast(true);
                console.log(`[UDP Discovery] Active and listening on port ${DISCOVERY_PORT}`);
            } catch (e) {}
        });

        // Start 3.5s beacon interval
        startBeaconTimer();

    } catch (e) {
        console.warn('[UDP Discovery] Initialization error:', e.message);
    }
}

function tryKillStalePort3000(callback) {
    if (process.platform === 'win32') {
        const { exec } = require('child_process');
        exec('netstat -ano | findstr :3000 | findstr LISTENING', (err, stdout) => {
            if (!err && stdout) {
                const lines = stdout.trim().split('\n');
                const pids = new Set();
                for (const line of lines) {
                    const parts = line.trim().split(/\s+/);
                    const pid = parts[parts.length - 1];
                    if (pid && parseInt(pid, 10) > 0 && parseInt(pid, 10) !== process.pid) {
                        pids.add(pid);
                    }
                }
                if (pids.size > 0) {
                    console.log(`[Port Conflict] Found stale processes occupying port 3000: ${Array.from(pids).join(', ')}. Terminating...`);
                    let killed = 0;
                    for (const pid of pids) {
                        exec(`taskkill /F /PID ${pid}`, () => {
                            killed++;
                            if (killed === pids.size) {
                                setTimeout(callback, 600);
                            }
                        });
                    }
                    return;
                }
            }
            callback();
        });
    } else {
        callback();
    }
}

function startListeningWithRetry(onBound) {
    const srv = http.createServer(app);
    srv.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.warn(`[Server] Port ${PORT} already in use. Attempting automated recovery...`);
            tryKillStalePort3000(() => {
                console.log(`[Server] Retrying listen on port ${PORT}...`);
                srv.listen(PORT, onBound);
            });
        } else {
            console.error('[Server] Fatal listener error:', err);
        }
    });
    srv.listen(PORT, onBound);
    return srv;
}

if (electronApp && typeof electronApp.whenReady === 'function') {
    electronApp.whenReady().then(() => {
        startListeningWithRetry(() => {
            startUdpDiscovery();
            createWindow();
            createTray();
        });
        electronApp.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) createWindow();
        });
    });

    electronApp.on('before-quit', () => {
        isQuitting = true;
        teardownConnections();
    });

    electronApp.on('window-all-closed', () => {
        if (!systemSettings.startOnBoot && !systemSettings.startMinimized && !systemSettings.dormantMode) {
            teardownConnections();
            if (process.platform !== 'darwin') electronApp.quit();
        }
    });
} else if (!module.parent) {
    startListeningWithRetry(() => {
        startUdpDiscovery();
        console.log(`Fylo server running on http://127.0.0.1:${PORT}`);
    });
}

function teardownConnections() {
    for (const id in mobileDevices) {
        const device = mobileDevices[id];
        try {
            const req = http.request({
                hostname: device.ip,
                port: device.port,
                path: `/api/host-disconnect?auth=${secretToken}`,
                method: 'POST',
                timeout: 800
            });
            req.on('error', () => {});
            req.end();
        } catch (e) {}
    }
    mobileDevices = {};
    devices = {};
}

process.on('SIGINT', () => {
    isQuitting = true;
    teardownConnections();
    process.exit(0);
});

process.on('SIGTERM', () => {
    isQuitting = true;
    teardownConnections();
    process.exit(0);
});

module.exports = app;