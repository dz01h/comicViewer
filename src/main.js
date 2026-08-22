import './style.css';
import { LibarchiveProcessor } from './LibarchiveProcessor.js';
import { ZipProcessor } from './ZipProcessor.js';
import { FolderProcessor } from './FolderProcessor.js';
import { ViewerCore } from './ViewerCore.js';
import * as webdavManager from './webdavManager.js';
import { dom } from './js/dom.js';
import { state } from './js/state.js';
import { loadPackerPlugin } from './js/plugin.js';

loadPackerPlugin();

// Dropdown logic
dom.sourceDropdownBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const isHidden = dom.sourceDropdownMenu.style.display === 'none';
  dom.sourceDropdownMenu.style.display = isHidden ? 'flex' : 'none';
});
document.addEventListener('click', (e) => {
  if (!dom.sourceDropdownMenu.contains(e.target) && e.target !== dom.sourceDropdownBtn) {
    dom.sourceDropdownMenu.style.display = 'none';
  }
});

















































function initCore() {
  // Setup thumbnail strip
  dom.thumbStrip.innerHTML = '';
  state.thumbElements = [];
  
  // Intersection Observer for Lazy Loading Thumbnails
  if (state.thumbObserver) state.thumbObserver.disconnect();
  state.thumbObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      const thumbDiv = entry.target;
      if (entry.isIntersecting) {
        thumbDiv.dataset.intersecting = "true";
        const index = parseInt(thumbDiv.dataset.index, 10);
        const img = thumbDiv.querySelector('img');
        if (!img.src && !thumbDiv._loading) {
          thumbDiv._loading = true;
          thumbDiv._abortController = new AbortController();
          
          // Prioritize main image by delaying thumbnail requests slightly unless it's the current page
          const isCurrent = state.currentRenderState && (index === state.currentRenderState.pageIndex || (state.currentRenderState.isDoublePage && index === state.currentRenderState.pageIndex + 1));
          const delay = isCurrent ? 0 : 100;
          
          thumbDiv._timeoutId = setTimeout(() => {
            state.processor.getThumbnailUrl(index, { signal: thumbDiv._abortController.signal }).then(url => {
              thumbDiv._loading = false;
              if (url) img.src = url;
            }).catch(e => {
              thumbDiv._loading = false;
            });
          }, delay);
        }
      } else {
        thumbDiv.dataset.intersecting = "false";
        clearTimeout(thumbDiv._timeoutId);
        if (thumbDiv._abortController) {
          thumbDiv._abortController.abort();
          thumbDiv._abortController = null;
          thumbDiv._loading = false;
        }
      }
    });
  }, {
    root: dom.thumbStripContainer,
    rootMargin: '500px 0px', // Load thumbnails a bit ahead of scroll
    threshold: 0
  });

  // Populate strip with empty img tags inside div wrappers
  for (let i = 0; i < state.processor.images.length; i++) {
    const thumbDiv = document.createElement('div');
    thumbDiv.className = 'thumb';
    thumbDiv.dataset.index = i;
    thumbDiv.dataset.intersecting = "false";
    
    const span = document.createElement('span');
    span.textContent = state.processor.images[i].name.split('/').pop();
    thumbDiv.appendChild(span);
    
    const img = document.createElement('img');
    thumbDiv.appendChild(img);
    
    thumbDiv.addEventListener('click', () => {
      state.core.setPage(i);
    });
    
    dom.thumbStrip.appendChild(thumbDiv);
    state.thumbElements.push(thumbDiv);
    state.thumbObserver.observe(thumbDiv);
  }

  // Sync background extraction with UI
  state.processor.onFileExtracted = (index) => {
    if (state.currentRenderState) requestRender();
    
    const thumbDiv = state.thumbElements[index];
    if (thumbDiv && thumbDiv.dataset.intersecting === "true" && !thumbDiv._loading) {
      const img = thumbDiv.querySelector('img');
      if (!img.src) {
        thumbDiv._loading = true;
        thumbDiv._abortController = new AbortController();
        
        const isCurrent = state.currentRenderState && (index === state.currentRenderState.pageIndex || (state.currentRenderState.isDoublePage && index === state.currentRenderState.pageIndex + 1));
        const delay = isCurrent ? 0 : 100;
        
        thumbDiv._timeoutId = setTimeout(() => {
          state.processor.getThumbnailUrl(index, { signal: thumbDiv._abortController.signal }).then(url => {
            thumbDiv._loading = false;
            if (url) img.src = url;
          }).catch(e => {
            thumbDiv._loading = false;
          });
        }, delay);
      }
    }
  };

  state.core = new ViewerCore(state.processor, {
    onRender: (renderState) => {
      state.currentRenderState = renderState;
      
      // Update the background worker's target index!
      state.processor.setWorkIndex(renderState.pageIndex);
      
      requestRender();

      // Update RTL direction for thumbnail container
      dom.thumbStripContainer.dir = renderState.isRTL ? 'rtl' : 'ltr';
      
      // Highlight active thumbnail and smoothly scroll it into center
      state.thumbElements.forEach((img, i) => {
        if (i === renderState.currentPage - 1) {
          img.classList.add('active');
          img.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        } else {
          img.classList.remove('active');
        }
      });

      // Update Bottom Progress Thumb
      // Calculate thumb width dynamically based on visible strip ratio
      // Assuming 140px width + 4px gap = ~144px per item.
      const visibleItems = dom.thumbStripContainer.clientWidth / 144;
      const widthPct = Math.min(100, (visibleItems / renderState.totalPages) * 100);
      
      const zeroBasedPage = renderState.currentPage - 1;
      const positionPct = (zeroBasedPage / renderState.totalPages) * 100;
      
      dom.progressThumb.style.width = `${widthPct}%`;
      
      if (renderState.isRTL) {
        dom.progressThumb.style.left = 'auto';
        dom.progressThumb.style.right = `${positionPct}%`;
      } else {
        dom.progressThumb.style.right = 'auto';
        dom.progressThumb.style.left = `${positionPct}%`;
      }
      
      dom.pageIndicator.textContent = `${renderState.currentPage} / ${renderState.totalPages}`;
      dom.toggleDirBtn.textContent = renderState.isRTL ? 'RTL' : 'LTR';
      dom.toggleModeBtn.textContent = renderState.isDoublePage ? 'Double' : 'Single';
    }
  });
}

function requestRender() {
  if (!state.animationFrameId) {
    state.animationFrameId = requestAnimationFrame(renderImages);
  }
}

let currentImageAbortController = null;

async function renderImages() {
  state.animationFrameId = null;
  if (!state.currentRenderState) return;
  
  if (currentImageAbortController) {
    currentImageAbortController.abort();
  }
  currentImageAbortController = new AbortController();
  const signal = currentImageAbortController.signal;
  
  const renderState = state.currentRenderState;
  const { pageIndex, isDoublePage, isRTL } = renderState;
  
  // Show loading indicator only if it takes more than 100ms
  const loadingTimeout = setTimeout(() => {
    dom.viewerImg1.style.display = 'none';
    dom.viewerImg2.style.display = 'none';
    dom.viewerLoading.style.display = 'flex';
  }, 100);
  
  try {
    const img1 = await state.processor.getImage(pageIndex, { signal });
    if (state.currentRenderState !== renderState) {
       clearTimeout(loadingTimeout);
       return; // Stale render due to fast scrolling
    }
    
    let img2 = null;
    if (isDoublePage && pageIndex + 1 < renderState.totalPages) {
      img2 = await state.processor.getImage(pageIndex + 1, { signal });
      if (state.currentRenderState !== renderState) {
         clearTimeout(loadingTimeout);
         return;
      }
    }

    clearTimeout(loadingTimeout);
    dom.viewerLoading.style.display = 'none';

    dom.pagesContainer.style.flexDirection = isRTL ? 'row-reverse' : 'row';

    if (!isDoublePage || pageIndex + 1 >= state.totalPages) {
      if (img1) {
        dom.viewerImg1.src = img1.src;
        dom.viewerImg1.style.display = 'block';
        dom.viewerImg1.style.maxWidth = '100%';
      }
      dom.viewerImg2.style.display = 'none';
    } else {
      if (img1) {
        dom.viewerImg1.src = img1.src;
        dom.viewerImg1.style.display = 'block';
        dom.viewerImg1.style.maxWidth = '50%';
      }
      
      if (img2) {
        dom.viewerImg2.src = img2.src;
        dom.viewerImg2.style.display = 'block';
        dom.viewerImg2.style.maxWidth = '50%';
      } else {
        dom.viewerImg2.style.display = 'none';
      }
    }
  } catch (err) {
    clearTimeout(loadingTimeout);
    if (err.name === 'AbortError') return;
    console.error("renderImages error:", err);
  }
}

// File Loading

window.currentOpenedFile = null;

async function loadFile(fileOrFolderInfo) {
  state.isCurrentFileWebDAV = !!fileOrFolderInfo.isWebDAV;
  window.currentOpenedFile = fileOrFolderInfo;
  
  if (fileOrFolderInfo.isWebDAV && fileOrFolderInfo.isFolder) {
    state.processor = new FolderProcessor();
  } else if (fileOrFolderInfo.isLocalFolder) {
    state.processor = new FolderProcessor();
  } else {
    const name = fileOrFolderInfo.name;
    const extension = name.split('.').pop().toLowerCase();
    if (extension === 'zip' || extension === 'cbz') {
      state.processor = new ZipProcessor();
    } else {
      state.processor = new LibarchiveProcessor();
    }
  }

  // Show loading indicator in case of download or heavy extraction
  dom.loadingIndicator.style.display = 'flex';
  
  dom.loadingText.textContent = 'Opening archive...';
  
  state.processor.onDownloadStart = () => {
    dom.loadingText.textContent = 'Downloading remote file (Range not supported)...';
  };

  try {
    const pageCount = await state.processor.processFile(fileOrFolderInfo);
    
    dom.loadingIndicator.style.display = 'none';
    dom.welcomeScreen.style.display = 'none';
    if (!state.isCurrentFileWebDAV && !fileOrFolderInfo.openedFromSidebar) {
      dom.leftSidebar.style.display = 'none';
    }
    dom.sourceDropdownMenu.style.display = 'none';
    dom.bookTitle.textContent = fileOrFolderInfo.title || fileOrFolderInfo.name;
    
    // Viewer must be visible before initCore is called,
    // otherwise boundingClientRect will be 0x0.
    dom.viewer.style.display = 'block';
    
    initCore();
    state.core.loadBook(pageCount);
    
    // Jump to initial index if provided (for folder images)
    if (fileOrFolderInfo.initialIndex !== undefined) {
      state.core.setPage(fileOrFolderInfo.initialIndex);
    }
  } catch (err) {
    console.error(err);
    dom.loadingIndicator.style.display = 'none';
    alert('Failed to load. See console for details.');
  }
}

function closeCurrentFile() {
  window.currentOpenedFile = null;
  state.processor = null;
  state.core = null;
  dom.welcomeScreen.style.display = 'flex';
  dom.viewer.style.display = 'none';
  dom.bookTitle.textContent = 'ComicViewer';
  dom.viewerImg1.src = '';
  dom.viewerImg1.style.display = 'none';
  dom.viewerImg2.src = '';
  dom.viewerImg2.style.display = 'none';
  
  // Show all UI overlays again
  document.getElementById('global-header').style.opacity = '1';
  document.getElementById('controls-bottom').style.opacity = '1';
  document.getElementById('left-sidebar').style.opacity = '1';
  document.getElementById('global-header').style.pointerEvents = 'auto';
  document.getElementById('controls-bottom').style.pointerEvents = 'auto';
  document.getElementById('left-sidebar').style.pointerEvents = 'auto';
}
window.closeCurrentFile = closeCurrentFile;

// Event Listeners
dom.openBtn.addEventListener('click', () => dom.fileInput.click());
dom.fileInput.addEventListener('change', (e) => {
  if (e.target.files.length > 0) loadFile(e.target.files[0]);
});

dom.openFolderBtn.addEventListener('click', async () => {
  if ('showDirectoryPicker' in window) {
    try {
      const handle = await window.showDirectoryPicker({ mode: 'read' });
      await webdavManager.connectLocal(handle);
      openWebdavBrowser({ name: handle.name, isLocal: true });
    } catch(e) {
      console.log('User cancelled or error', e);
    }
  } else {
    dom.folderInput.click();
  }
});
dom.folderInput.addEventListener('change', (e) => {
  if (e.target.files.length > 0) {
    // files is a FileList of all files in the folder
    const filesArray = Array.from(e.target.files);
    // Get folder name from the first file's webkitRelativePath
    const folderName = filesArray[0].webkitRelativePath.split('/')[0];
    loadFile({
      isLocalFolder: true,
      files: filesArray,
      title: folderName
    });
  }
});

// WebDAV UI Logic
function renderWebdavSites() {
  const sites = webdavManager.getSavedSites();
  dom.webdavSitesContainer.innerHTML = '';
  sites.forEach(site => {
    const btn = document.createElement('div');
    btn.className = 'site-btn';
    
    const nameSpan = document.createElement('span');
    nameSpan.textContent = '☁️ ' + site.name;
    
    const delBtn = document.createElement('button');
    delBtn.className = 'delete-btn';
    delBtn.textContent = '🗑️';
    delBtn.onclick = (e) => {
      e.stopPropagation();
      webdavManager.deleteSite(site.id);
      renderWebdavSites();
    };
    
    btn.appendChild(nameSpan);
    btn.appendChild(delBtn);
    
    btn.onclick = () => openWebdavBrowser(site);
    dom.webdavSitesContainer.appendChild(btn);
  });

}
renderWebdavSites();

dom.addWebdavBtn.addEventListener('click', () => {
  dom.webdavDialog.style.display = 'flex';
});

dom.webdavCancelBtn.addEventListener('click', () => {
  dom.webdavDialog.style.display = 'none';
});

dom.webdavSaveBtn.addEventListener('click', () => {
  const name = dom.webdavNameInput.value.trim();
  const url = dom.webdavUrlInput.value.trim();
  const username = dom.webdavUserInput.value;
  const password = dom.webdavPassInput.value;
  if (!name || !url) {
    alert('Name and URL are required');
    return;
  }
  webdavManager.saveSite({ name, url, username, password });
  dom.webdavNameInput.value = '';
  dom.webdavUrlInput.value = '';
  dom.webdavUserInput.value = '';
  dom.webdavPassInput.value = '';
  dom.webdavDialog.style.display = 'none';
  renderWebdavSites();
});

async function openWebdavBrowser(site) {
  dom.leftSidebar.style.display = 'flex';
  dom.sourceDropdownMenu.style.display = 'none';
  if (dom.viewer.style.display === 'none') {
    dom.welcomeScreen.style.display = 'flex';
  }
  if (!site.isLocal) {
    webdavManager.connect(site);
    document.body.removeAttribute('data-is-local-sidebar');
  } else {
    document.body.setAttribute('data-is-local-sidebar', 'true');
  }
  state.currentBrowserPath = '/';
  await loadBrowserDirectory(state.currentBrowserPath);
}

// Intercept custom event from Plugin to open temporary WebDAV connection without polluting localStorage
window.addEventListener('comicpacker-connect', (e) => {
  openWebdavBrowser({
    id: 'packer-local',
    name: 'ComicPacker (Local)',
    url: e.detail.url,
    username: '',
    password: ''
  });
});

 // name, date, size
 // asc, desc


function formatSize(bytes) {
  if (bytes === 0) return '0 B';
  if (!bytes) return '';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  return date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function renderBrowserList() {
  dom.browserList.innerHTML = '';
  
  let items = [...state.currentBrowserContents];
  
  if (dom.filterInput && dom.filterInput.value.trim() !== '') {
    const tokens = dom.filterInput.value.trim().toLowerCase().split(/\s+/);
    items = items.filter(item => {
      const lowerName = item.basename.toLowerCase();
      return tokens.some(token => lowerName.includes(token));
    });
  }

  // Sort the filtered items based on state.currentSortField and state.currentSortOrder
  const sorted = items.sort((a, b) => {
    // Directories always first
    if (a.type === 'directory' && b.type !== 'directory') return -1;
    if (a.type !== 'directory' && b.type === 'directory') return 1;
    
    let res = 0;
    if (state.currentSortField === 'name') {
      res = a.basename.localeCompare(b.basename);
    } else if (state.currentSortField === 'date') {
      const timeA = new Date(a.lastmod || 0).getTime();
      const timeB = new Date(b.lastmod || 0).getTime();
      res = timeA - timeB;
    } else if (state.currentSortField === 'size') {
      res = (a.size || 0) - (b.size || 0);
    }
    
    return state.currentSortOrder === 'asc' ? res : -res;
  });


  sorted.forEach(item => {
    const el = document.createElement('div');
    el.className = 'browser-item';
    
    const icon = document.createElement('span');
    icon.className = 'browser-icon';
    icon.textContent = item.type === 'directory' ? '📁' : '📘';
    
    const name = document.createElement('span');
    name.className = 'browser-name';
    name.textContent = item.basename;
    name.title = item.basename;
    
    const meta = document.createElement('div');
    meta.className = 'browser-meta';
    
    const sizeSpan = document.createElement('span');
    sizeSpan.textContent = item.type === 'directory' ? '' : formatSize(item.size);
    
    const dateSpan = document.createElement('span');
    dateSpan.textContent = formatDate(item.lastmod);
    
    meta.appendChild(sizeSpan);
    meta.appendChild(dateSpan);
    
    el.appendChild(icon);
    el.appendChild(name);
    el.appendChild(meta);
    
    if (item.type === 'directory') {
      el.onclick = () => {
        state.currentBrowserPath = item.filename;
        loadBrowserDirectory(state.currentBrowserPath);
      };
    } else {
      const ext = item.basename.split('.').pop().toLowerCase();
      if (['cbz', 'zip', 'cbr', 'rar', 'cb7', '7z'].includes(ext)) {
        el.onclick = async () => {
          const site = webdavManager.getActiveSite();
          if (site.isLocal) {
            const file = await item.handle.getFile();
            file.openedFromSidebar = true;
            loadFile(file);
          } else {
            let siteUrl = site.url;
            if (siteUrl.endsWith('/')) siteUrl = siteUrl.slice(0, -1);
            let itemPath = item.filename;
            if (!itemPath.startsWith('/')) itemPath = '/' + itemPath;
            
            loadFile({
              isWebDAV: true,
              name: item.basename,
              title: item.basename,
              path: item.filename,
              url: siteUrl + itemPath,
              size: item.size,
              client: webdavManager.getActiveClient()
            });
          }
        };
      } else if (['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp', 'gif'].includes(ext)) {
        // It's an image. Load the whole folder!
        el.onclick = async () => {
          const site = webdavManager.getActiveSite();
          
          // We need to calculate initialIndex by filtering the current `contents`
          const supportedExts = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp', 'gif'];
          const imageItems = state.currentBrowserContents.filter(c => c.type === 'file' && supportedExts.includes(c.basename.split('.').pop().toLowerCase()));
          
          // Natural sort
          const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
          imageItems.sort((a, b) => collator.compare(a.basename, b.basename));
          
          const initialIndex = imageItems.findIndex(c => c.basename === item.basename);
          const folderTitle = state.currentBrowserPath === '/' ? site.name : state.currentBrowserPath.split('/').pop();
          
          if (site.isLocal) {
            const files = [];
            for (const imgItem of imageItems) {
              const file = await imgItem.handle.getFile();
              files.push(file);
            }
            loadFile({
              isLocalFolder: true,
              files: files,
              title: folderTitle,
              initialIndex: Math.max(0, initialIndex),
              openedFromSidebar: true
            });
          } else {
            let siteUrl = site.url;
            if (!siteUrl.endsWith('/')) siteUrl = siteUrl + '/';
            loadFile({
              isWebDAV: true,
              isFolder: true,
              path: state.currentBrowserPath,
              urlBase: siteUrl,
              title: folderTitle,
              client: webdavManager.getActiveClient(),
              initialIndex: Math.max(0, initialIndex)
            });
          }
        };
      } else {
        el.style.opacity = '0.5';
        el.style.cursor = 'not-allowed';
      }
    }
    
    dom.browserList.appendChild(el);
  });
}

async function loadBrowserDirectory(dirPath) {
  state.currentBrowserPath = dirPath;
  if (dom.browserPathEl) dom.browserPathEl.textContent = dirPath;
  
  if (dom.browserLoading) dom.browserLoading.style.display = 'block';
  if (dom.browserList) dom.browserList.innerHTML = '';
  
  try {
    const contents = await webdavManager.getDirectoryContents(dirPath);
    state.currentBrowserContents = contents;
    renderBrowserList();
  } catch (err) {
    console.error('Failed to load directory:', err);
    if (dom.browserList) dom.browserList.innerHTML = `<div style="padding:16px;color:red;">Error: ${err.message}</div>`;
  } finally {
    if (dom.browserLoading) dom.browserLoading.style.display = 'none';
  }
}
window.loadBrowserDirectory = loadBrowserDirectory;

// Set up filter input

if (dom.browserFilterInput) {
  dom.browserFilterInput.addEventListener('input', () => {
    renderBrowserList();
  });
}

// Set up sort buttons

dom.sortBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const sort = btn.getAttribute('data-sort');
    if (state.currentSortField === sort) {
      state.currentSortOrder = state.currentSortOrder === 'asc' ? 'desc' : 'asc';
    } else {
      state.currentSortField = sort;
      state.currentSortOrder = 'asc';
    }
    
    dom.sortBtns.forEach(b => {
      b.classList.remove('active');
      const span = b.querySelector('span');
      if (span) span.textContent = '';
    });
    
    btn.classList.add('active');
    const activeSpan = btn.querySelector('span');
    if (activeSpan) {
      activeSpan.textContent = state.currentSortOrder === 'asc' ? '▲' : '▼';
    }
    
    renderBrowserList();
  });
});

dom.browserUpBtn.addEventListener('click', () => {
  if (state.currentBrowserPath === '/') return;
  const parts = state.currentBrowserPath.replace(/\/$/, '').split('/');
  parts.pop(); // remove last dir
  // if parts is empty, we go to root
  let newPath = parts.join('/');
  if (!newPath || newPath === '') newPath = '/';
  state.currentBrowserPath = newPath;
  loadBrowserDirectory(state.currentBrowserPath);
});

window.addEventListener('comicpacker-refresh-dir', () => {
  if (dom.viewer.style.display !== 'none') {
    dom.backBtn.click();
    if (state.currentBrowserPath) loadBrowserDirectory(state.currentBrowserPath);
  } else if (dom.leftSidebar.style.display !== 'none') {
    if (state.currentBrowserPath) loadBrowserDirectory(state.currentBrowserPath);
  }
});

// Drag and Drop
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  dom.welcomeScreen.style.borderColor = 'var(--accent-color)';
});
document.addEventListener('dragleave', () => {
  dom.welcomeScreen.style.borderColor = 'var(--glass-border)';
});

async function scanFiles(item) {
  return new Promise((resolve) => {
    if (item.isFile) {
      item.file(file => resolve([file]));
    } else if (item.isDirectory) {
      const reader = item.createReader();
      reader.readEntries(async (entries) => {
        let files = [];
        for (let entry of entries) {
          const entryFiles = await scanFiles(entry);
          files = files.concat(entryFiles);
        }
        resolve(files);
      });
    } else {
      resolve([]);
    }
  });
}

document.addEventListener('drop', async (e) => {
  e.preventDefault();
  dom.welcomeScreen.style.borderColor = 'var(--glass-border)';
  
  if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
    const item = e.dataTransfer.items[0].webkitGetAsEntry();
    if (item.isDirectory) {
      const files = await scanFiles(item);
      loadFile({
        isLocalFolder: true,
        files: files,
        title: item.name
      });
    } else {
      loadFile(e.dataTransfer.files[0]);
    }
  } else if (e.dataTransfer.files.length > 0) {
    loadFile(e.dataTransfer.files[0]);
  }
});

// UI Controls
// dom.prevBtn is the physical Left button (←), dom.nextBtn is the Right button (→)
dom.prevBtn.addEventListener('click', () => state.core.isRTL ? state.core.nextPage() : state.core.prevPage());
dom.nextBtn.addEventListener('click', () => state.core.isRTL ? state.core.prevPage() : state.core.nextPage());
// Progress Bar Logic
function getPageFromEvent(e) {
  if (!state.core) return 0;
  const rect = dom.progressContainer.getBoundingClientRect();
  let x = e.clientX - rect.left;
  if (x < 0) x = 0;
  if (x > rect.width) x = rect.width;
  
  let percentage = x / rect.width;
  if (state.core.isRTL) {
    percentage = 1 - percentage;
  }
  
  let pageIndex = Math.floor(percentage * state.core.totalPages);
  if (pageIndex >= state.core.totalPages) pageIndex = state.core.totalPages - 1;
  return pageIndex;
}

dom.progressContainer.addEventListener('click', (e) => {
  state.core.setPage(getPageFromEvent(e));
});

let isDraggingProgress = false;
dom.progressContainer.addEventListener('mousedown', () => isDraggingProgress = true);
document.addEventListener('mouseup', () => isDraggingProgress = false);
document.addEventListener('mousemove', (e) => {
  if (isDraggingProgress) {
    state.core.setPage(getPageFromEvent(e));
  }
});



dom.toggleDirBtn.addEventListener('click', () => state.core.toggleDirection());
dom.toggleModeBtn.addEventListener('click', () => state.core.toggleMode());

dom.backBtn.addEventListener('click', () => {
  dom.viewer.style.display = 'none';
  dom.welcomeScreen.style.display = 'flex';
  if (state.processor) state.processor.cleanup();
  dom.fileInput.value = '';
});

// Keyboard Navigation
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if (!state.core) return;
  if (e.key === 'ArrowRight') {
    state.core.isRTL ? state.core.prevPage() : state.core.nextPage();
  } else if (e.key === 'ArrowLeft') {
    state.core.isRTL ? state.core.nextPage() : state.core.prevPage();
  } else if (e.key === 'Escape') {
    dom.backBtn.click();
  }
});


dom.mainContent.addEventListener('click', (e) => {
  if (e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT' || e.target.closest('.progress-wrapper')) {
    return;
  }

  const rect = dom.mainContent.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const third = rect.width / 3;

  // Only turn pages if dom.viewer is actually visible
  if (dom.viewer.style.display !== 'none' && state.core) {
    if (x < third) {
      state.core.isRTL ? state.core.nextPage() : state.core.prevPage();
      return;
    } else if (x > third * 2) {
      state.core.isRTL ? state.core.prevPage() : state.core.nextPage();
      return;
    }
  }
  
  // Middle 1/3 (or anywhere if no book is open) toggles the UI
  document.body.classList.toggle('controls-active');
});

// Fullscreen
function toggleFullScreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(err => console.log(err));
  } else {
    document.exitFullscreen();
  }
}
dom.toggleFsBtn.addEventListener('click', toggleFullScreen);
dom.viewer.addEventListener('dblclick', (e) => {
  if (e.target.tagName !== 'BUTTON' && e.target.tagName !== 'INPUT' && !e.target.closest('.custom-progress')) {
    toggleFullScreen();
    // Prevent double-click from toggling controls visibility multiple times
    window.getSelection().removeAllRanges();
  }
});

// Mouse Wheel Navigation
let wheelCooldown = false;
dom.viewer.addEventListener('wheel', (e) => {
  if (wheelCooldown || !state.core) return;
  if (e.deltaY > 0) {
    state.core.nextPage();
  } else if (e.deltaY < 0) {
    state.core.prevPage();
  }
  wheelCooldown = true;
  setTimeout(() => { wheelCooldown = false; }, 250);
});

// PWA File Handling (launchQueue API)
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (launchParams) => {
    if (!launchParams.files.length) return;
    const fileHandle = launchParams.files[0];
    const file = await fileHandle.getFile();
    loadFile(file);
  });
}

// Register Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(err => {
      console.log('SW registration failed: ', err);
    });
  });
}

// Isolate overlays from main viewer events
[dom.leftSidebar, document.getElementById('global-header'), document.getElementById('controls-bottom')].forEach(el => {
  if (el) {
    el.addEventListener('click', e => e.stopPropagation());
    el.addEventListener('wheel', e => e.stopPropagation());
    el.addEventListener('keydown', e => e.stopPropagation());
    el.addEventListener('keyup', e => e.stopPropagation());
  }
});
