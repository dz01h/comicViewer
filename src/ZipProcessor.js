import * as zip from '@zip.js/zip.js';

// Configure zip.js globally to use 4MB chunks for data splitting,
// preventing it from defaulting to 64KB chunks during extraction.
zip.configure({
  chunkSize: 4 * 1024 * 1024,
  maxWorkers: 1 // Restrict decompression worker to 1 to reduce CPU spikes
});

class CachedWebDAVReader extends zip.Reader {
  constructor(url, headers, fileSize) {
    super();
    this.url = url;
    this.headers = headers;
    this.size = fileSize; 
    this.chunkSize = 4 * 1024 * 1024; // 4MB
    this.cache = new Map();
    this.priorityQueue = [];
    this.masterQueue = [];
    this.queuePointer = 0;
    this.activeFetches = 0;
    this.maxConcurrent = 4;
    this.abortController = new AbortController();
    
    // Wait for the ZIP central directory to be parsed before building the queue
  }
  
  setBackgroundQueue(blocks) {
    this.masterQueue = blocks;
    this.queuePointer = 0;
    this.processQueue();
  }
  
  async init() {
     super.init();
     this.size = this.size;
     this.processQueue(); 
  }
  
  abort() {
     this.abortController.abort();
     this.cache.clear();
     this.priorityQueue = [];
     this.masterQueue = [];
     this.queuePointer = 0;
  }
  
  async readUint8Array(offset, length) {
     if (length === 0) return new Uint8Array(0);
     const startBlock = Math.floor(offset / this.chunkSize);
     const endBlock = Math.floor((offset + length - 1) / this.chunkSize);
     
     const promises = [];
     for (let i = startBlock; i <= endBlock; i++) {
         promises.push(this.requestBlock(i, true));
     }
     
     const blocksData = await Promise.all(promises);
     
     const result = new Uint8Array(length);
     let currentOffset = offset;
     let resultOffset = 0;
     
     for (let i = startBlock; i <= endBlock; i++) {
         const blockData = blocksData[i - startBlock];
         const blockStart = i * this.chunkSize;
         const copyStart = currentOffset - blockStart;
         const copyLength = Math.min(blockData.length - copyStart, length - resultOffset);
         
         result.set(blockData.subarray(copyStart, copyStart + copyLength), resultOffset);
         
         currentOffset += copyLength;
         resultOffset += copyLength;
     }
     
     return result;
  }
  
  requestBlock(index, isPriority) {
     if (this.cache.has(index)) return this.cache.get(index);
     
     let resolvePromise, rejectPromise;
     const promise = new Promise((resolve, reject) => { 
       resolvePromise = resolve; 
       rejectPromise = reject;
     });
     this.cache.set(index, promise);
     
     const task = { index, resolvePromise, rejectPromise };
     
     if (isPriority) {
        this.priorityQueue.push(task);
        if (this.masterQueue) {
           const foundIdx = this.masterQueue.indexOf(index);
           if (foundIdx !== -1) {
              this.queuePointer = foundIdx;
           }
        }
     }
     
     this.processQueue();
     return promise;
  }
  
  processQueue() {
     if (this.activeFetches >= this.maxConcurrent) return;
     
     let task = this.priorityQueue.shift();
     if (!task && this.masterQueue && this.masterQueue.length > 0) {
        let looped = 0;
        const total = this.masterQueue.length;
        while (looped < total) {
           const bgIndex = this.masterQueue[this.queuePointer];
           this.queuePointer = (this.queuePointer + 1) % total;
           looped++;
           
           if (!this.cache.has(bgIndex)) {
              let resolvePromise, rejectPromise;
              const promise = new Promise((resolve, reject) => { 
                resolvePromise = resolve;
                rejectPromise = reject;
              });
              this.cache.set(bgIndex, promise);
              task = { index: bgIndex, resolvePromise, rejectPromise };
              break;
           }
        }
     }
     
     if (task) {
        this.activeFetches++;
        this.fetchBlock(task.index).then(data => {
           task.resolvePromise(data);
        }).catch(e => {
           if (e.name !== 'AbortError') console.error("[CachedWebDAVReader] Fetch block error", e);
           this.cache.delete(task.index); 
           task.rejectPromise(e);
        }).finally(() => {
           this.activeFetches--;
           this.processQueue();
        });
        
        this.processQueue();
     }
  }
  
  async fetchBlock(index) {
     const start = index * this.chunkSize;
     const end = Math.min(start + this.chunkSize - 1, this.size - 1);
     console.log(`[CachedWebDAVReader] Fetching block ${index}: ${start}-${end}`);
     
     const res = await fetch(this.url, {
        headers: {
           ...this.headers,
           Range: `bytes=${start}-${end}`
        },
        signal: this.abortController.signal
     });
     
     if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
     const arrayBuffer = await res.arrayBuffer();
     return new Uint8Array(arrayBuffer);
  }
}

export class ZipProcessor {
  constructor() {
    this.images = [];
    this.prepackedThumbsData = new Map();
    this.imageCache = new Map();
    this.thumbCache = new Map();
    this.onFileExtracted = null;
    this._activeRangeReader = null;
    this.thumbQueue = [];
    this.activeThumbTasks = 0;
  }
  
  enqueueThumbTask(taskFn, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        return reject(new DOMException("Aborted", "AbortError"));
      }
      
      const task = { taskFn, resolve, reject, signal };
      this.thumbQueue.push(task);
      
      if (signal) {
        signal.addEventListener('abort', () => {
          const idx = this.thumbQueue.indexOf(task);
          if (idx !== -1) {
            this.thumbQueue.splice(idx, 1);
            reject(new DOMException("Aborted", "AbortError"));
          }
        }, { once: true });
      }
      
      this.processThumbQueue();
    });
  }
  
  processThumbQueue() {
    if (this.activeThumbTasks >= 1 || this.thumbQueue.length === 0) return;
    this.activeThumbTasks++;
    const task = this.thumbQueue.shift();
    
    // Check abort again just in case
    if (task.signal?.aborted) {
      this.activeThumbTasks--;
      task.reject(new DOMException("Aborted", "AbortError"));
      this.processThumbQueue();
      return;
    }
    
    task.taskFn().then(task.resolve).catch(task.reject).finally(() => {
      this.activeThumbTasks--;
      this.processThumbQueue();
    });
  }

  async processFile(fileOrWebDAV) {
    this.cleanup();
    
    let zipReader;
    let filename;
    
    if (fileOrWebDAV.isWebDAV) {
      console.log(`[ZipProcessor] Starting WebDAV stream: ${fileOrWebDAV.name} (${(fileOrWebDAV.size / 1024 / 1024).toFixed(2)} MB)`);
      console.time('[ZipProcessor] read remote directory');
      
      const headers = fileOrWebDAV.client.getHeaders();
      const rangeReader = new CachedWebDAVReader(fileOrWebDAV.url, headers, fileOrWebDAV.size);
      this._activeRangeReader = rangeReader;
      
      try {
        zipReader = new zip.ZipReader(rangeReader);
        // Force an early read to test if Range is supported
        await zipReader.getEntries();
        // If we get here, HttpRangeReader works! We need to recreate the reader because we already consumed it, or just use the entries
        filename = fileOrWebDAV.name;
      } catch (err) {
        if (err.message && err.message.includes('HTTP Range not supported')) {
          console.warn('[ZipProcessor] HTTP Range not supported by server. Falling back to full download...');
          if (this.onDownloadStart) this.onDownloadStart();
          
          // Use native fetch + blob to prevent ArrayBuffer RAM overflow on large files
          const response = await fetch(fileOrWebDAV.url, {
            headers: fileOrWebDAV.client.getHeaders()
          });
          
          if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
          
          const fallbackBlob = await response.blob();
          const fallbackFile = new File([fallbackBlob], fileOrWebDAV.name);
          
          console.log(`[ZipProcessor] Fallback download complete.`);
          zipReader = new zip.ZipReader(new zip.BlobReader(fallbackFile));
          filename = fileOrWebDAV.name;
        } else {
          throw err;
        }
      }
    } else {
      const file = fileOrWebDAV;
      filename = file.name;
      console.log(`[ZipProcessor] Starting to process file: ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)`);
      console.time('[ZipProcessor] read directory');
      zipReader = new zip.ZipReader(new zip.BlobReader(file));
    }
    
    // If entries were already fetched in the try block, we can't fetch them again if the reader state changed, but getEntries caches them
    const entries = await zipReader.getEntries();
    
    if (fileOrWebDAV.isWebDAV) console.timeEnd('[ZipProcessor] read remote directory');
    else console.timeEnd('[ZipProcessor] read directory');
    
    this.images = [];
    this.prepackedThumbsData.clear();
    
    entries.sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true, sensitivity: 'base' }));
    
    for (const entry of entries) {
      if (!entry.directory) {
        const filename = entry.filename;
        if (filename.match(/\.(jpg|jpeg|png|webp|gif)$/i)) {
          if (filename.includes('__MACOSX')) continue;
          
          if (filename.includes('.thumbs/')) {
            const basename = filename.split('/').pop();
            this.prepackedThumbsData.set(basename, entry);
          } else {
            this.images.push({ 
              name: filename, 
              entry: entry,
              url: null 
            });
          }
        }
      }
    }
    
    // Reorder background prefetch queue based on actual image presentation order
    if (this._activeRangeReader) {
      const orderedBlocks = new Set();
      for (const imgInfo of this.images) {
        const entry = imgInfo.entry;
        if (entry.offset !== undefined && entry.compressedSize !== undefined) {
          // Add a buffer (e.g. 1024 bytes) for the local file header length
          const startBlock = Math.floor(entry.offset / this._activeRangeReader.chunkSize);
          const endBlock = Math.floor((entry.offset + entry.compressedSize + 1024) / this._activeRangeReader.chunkSize);
          for (let i = startBlock; i <= endBlock; i++) {
            orderedBlocks.add(i);
          }
        }
      }
      
      // Add any remaining blocks that weren't explicitly required by images
      const totalBlocks = Math.ceil(this._activeRangeReader.size / this._activeRangeReader.chunkSize);
      for (let i = 0; i < totalBlocks; i++) {
        orderedBlocks.add(i);
      }
      
      this._activeRangeReader.setBackgroundQueue(Array.from(orderedBlocks));
    }
    
    console.log(`[ZipProcessor] Found ${this.images.length} images.`);
    return this.images.length;
  }

  setWorkIndex(index) {
    // No-op for ZipProcessor because extraction is on-demand instantly
  }

  async _extractEntry(entry, options = {}) {
    const extension = entry.filename.split('.').pop().toLowerCase();
    const mimeType = `image/${extension === 'jpg' ? 'jpeg' : extension}`;
    const t0 = performance.now();
    try {
      const extractOptions = { ...options, chunkSize: 4 * 1024 * 1024 };
      const blob = await entry.getData(new zip.BlobWriter(mimeType), extractOptions);
      const t1 = performance.now();
      console.log(`[ZipProcessor] Extracted ${entry.filename} in ${(t1 - t0).toFixed(2)}ms`);
      return URL.createObjectURL(blob);
    } catch (e) {
      if (e.name === 'AbortError') {
        console.log(`[ZipProcessor] Aborted extraction of ${entry.filename}`);
        return null;
      }
      throw e;
    }
  }

  async getImage(index, options = {}) {
    if (index < 0 || index >= this.images.length) return null;
    
    if (this.imageCache.has(index)) {
      return this.imageCache.get(index);
    }
    
    const imgInfo = this.images[index];
    if (!imgInfo.url) {
      const url = await this._extractEntry(imgInfo.entry, options);
      if (!url) return null; // Aborted
      imgInfo.url = url;
      if (this.onFileExtracted) this.onFileExtracted(index);
    }
    
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        this.imageCache.set(index, img);
        resolve(img);
      };
      img.onerror = reject;
      img.src = imgInfo.url;
    });
  }

  async getThumbnailUrl(index, options = {}) {
    if (index < 0 || index >= this.images.length) return null;
    
    if (this.thumbCache.has(index)) {
      return this.thumbCache.get(index);
    }
    
    return this.enqueueThumbTask(async () => {
      // Check cache again inside the queue task
      if (this.thumbCache.has(index)) return this.thumbCache.get(index);
      
      const imgInfo = this.images[index];
      const basename = imgInfo.name.split('/').pop();
      
      let url;
      if (this.prepackedThumbsData.has(basename)) {
        const thumbEntry = this.prepackedThumbsData.get(basename);
        if (!thumbEntry._cachedUrl) {
           console.log(`[ZipProcessor] 準備解碼縮圖: ${basename}`);
           const extracted = await this._extractEntry(thumbEntry, options);
           if (extracted) thumbEntry._cachedUrl = extracted;
        }
        url = thumbEntry._cachedUrl;
      }
      
      if (!url) {
        if (!imgInfo.url) {
           console.log(`[ZipProcessor] 準備解碼原圖(作為縮圖): ${imgInfo.name}`);
           const extracted = await this._extractEntry(imgInfo.entry, options);
           if (extracted) imgInfo.url = extracted;
        }
        url = imgInfo.url;
      }
      
      if (url) {
        this.thumbCache.set(index, url);
      }
      return url;
    }, options.signal);
  }

  cleanup() {
    this.thumbQueue = []; // Clear pending thumbnails
    
    if (this._activeRangeReader) {
      this._activeRangeReader.abort();
      this._activeRangeReader = null;
    }
    
    this.imageCache.clear();
    for (const img of this.images) {
      if (img.url) URL.revokeObjectURL(img.url);
    }
    for (const thumb of this.prepackedThumbsData.values()) {
      if (thumb._cachedUrl) URL.revokeObjectURL(thumb._cachedUrl);
    }
    for (const url of this.thumbCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.thumbCache.clear();
    this.prepackedThumbsData.clear();
    this.images = [];
  }
}
