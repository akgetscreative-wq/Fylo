export const apiFetch = (url, options = {}, timeoutMs = 8000) => {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(id));
};

export const safeJson = async (res) => {
  try {
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};

export const formatBytes = (bytes) => {
  const b = Number(bytes || 0);
  if (!b || b <= 0) return '0 B';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

export const getExt = (name = '') => {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
};

export const isImageFile = (name = '') =>
  ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'].includes(getExt(name));

export const isVideoFile = (name = '') =>
  ['mp4', 'mkv', 'webm', 'mov', 'avi', '3gp', 'm4v', 'ts'].includes(getExt(name));

export const isAudioFile = (name = '') =>
  ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus'].includes(getExt(name));

export const getMimeType = (name = '') => {
  const ext = getExt(name);
  const map = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', heic: 'image/heic',
    mp4: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', mov: 'video/quicktime',
    avi: 'video/x-msvideo', '3gp': 'video/3gpp', m4v: 'video/mp4',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac',
    pdf: 'application/pdf', txt: 'text/plain', json: 'application/json',
    zip: 'application/zip', rar: 'application/x-rar-compressed', apk: 'application/vnd.android.package-archive',
  };
  return map[ext] || 'application/octet-stream';
};

export const getFileVisual = (name = '', isDir = false) => {
  if (isDir) return { icon: '📁', color: '#FBBF24', bg: 'rgba(251, 191, 36, 0.14)' };
  if (isImageFile(name)) return { icon: '🖼️', color: '#22D3EE', bg: 'rgba(34, 211, 238, 0.14)' };
  if (isVideoFile(name)) return { icon: '🎬', color: '#A78BFA', bg: 'rgba(167, 139, 250, 0.14)' };
  if (isAudioFile(name)) return { icon: '🎵', color: '#34D399', bg: 'rgba(52, 211, 153, 0.14)' };
  const ext = getExt(name);
  if (ext === 'pdf') return { icon: '📕', color: '#FB7185', bg: 'rgba(251, 113, 133, 0.14)' };
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return { icon: '📦', color: '#F59E0B', bg: 'rgba(245, 158, 11, 0.14)' };
  if (ext === 'apk') return { icon: '🤖', color: '#34D399', bg: 'rgba(52, 211, 153, 0.14)' };
  if (['doc', 'docx', 'txt', 'md', 'csv', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext))
    return { icon: '📄', color: '#60A5FA', bg: 'rgba(96, 165, 250, 0.14)' };
  return { icon: '📄', color: '#94A3B8', bg: 'rgba(148, 163, 184, 0.12)' };
};
