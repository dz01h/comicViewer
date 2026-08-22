import { createClient } from 'webdav';

const STORAGE_KEY = 'comicviewer_webdav_sites';

export function getSavedSites() {
  const data = localStorage.getItem(STORAGE_KEY);
  return data ? JSON.parse(data) : [];
}

export function saveSite(site) {
  const sites = getSavedSites();
  site.id = site.id || Date.now().toString();
  const existingIndex = sites.findIndex(s => s.id === site.id);
  if (existingIndex >= 0) {
    sites[existingIndex] = site;
  } else {
    sites.push(site);
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(sites));
  return site;
}

export function deleteSite(id) {
  const sites = getSavedSites();
  const filtered = sites.filter(s => s.id !== id);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
}

let activeClient = null;
let activeSite = null;

export function connect(site) {
  activeSite = site;
  // Make sure URL ends with / if it's the base
  let url = site.url;
  if (!url.endsWith('/')) url += '/';
  
  activeClient = createClient(url, {
    username: site.username,
    password: site.password
  });
  return activeClient;
}

let rootLocalHandle = null;

export async function connectLocal(handle) {
  activeSite = { name: handle.name, isLocal: true };
  rootLocalHandle = handle;
  
  activeClient = {
    getDirectoryContents: async (path) => {
      let current = rootLocalHandle;
      if (path !== '/' && path !== '') {
        const parts = path.split('/').filter(Boolean);
        for (const part of parts) {
          current = await current.getDirectoryHandle(part);
        }
      }
      const contents = [];
      for await (const [name, childHandle] of current.entries()) {
        const type = childHandle.kind === 'directory' ? 'directory' : 'file';
        let childPath = path.endsWith('/') ? path + name : path + '/' + name;
        if (!childPath.startsWith('/')) childPath = '/' + childPath;
        contents.push({
          type,
          basename: name,
          filename: childPath,
          handle: childHandle
        });
      }
      return contents;
    },
    getFileContents: async () => { throw new Error("Use native file API for local handles"); },
    getHeaders: () => ({})
  };
  return activeClient;
}

export async function getDirectoryContents(path = '/') {
  if (!activeClient) throw new Error("Not connected");
  const contents = await activeClient.getDirectoryContents(path);
  
  // Sort: Directories first, then files
  contents.sort((a, b) => {
    if (a.type === 'directory' && b.type !== 'directory') return -1;
    if (a.type !== 'directory' && b.type === 'directory') return 1;
    return a.basename.localeCompare(b.basename);
  });
  
  return contents;
}

export function getActiveSite() {
  return activeSite;
}

export function getActiveClient() {
  return activeClient;
}

export async function getFileBlob(path) {
  if (!activeClient) throw new Error("Not connected");
  const buffer = await activeClient.getFileContents(path);
  return new Blob([buffer]);
}
