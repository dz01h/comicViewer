import { Archive } from 'libarchive.js';

Archive.init({
  workerUrl: '/libarchive.js/worker-bundle.js'
});

export class LibarchiveProcessor {
  constructor() {
    this.images = [];
    this.prepackedThumbsData = new Map();
    this.imageCache = new Map();
    
    this.workIndex = 0;
    this.isProcessingLoop = false;
    this.totalExtracted = 0;
    this.onFileExtracted = null;
  }

  async processFile(fileOrWebDAV) {
    this.cleanup();
    
    let file = fileOrWebDAV;
    if (fileOrWebDAV.isWebDAV) {
      console.log(`[LibarchiveProcessor] Downloading WebDAV file: ${fileOrWebDAV.name} (${(fileOrWebDAV.size / 1024 / 1024).toFixed(2)} MB)`);
      if (this.onDownloadStart) this.onDownloadStart();
      
      // Use native fetch + blob to prevent ArrayBuffer RAM overflow on large files
      const response = await fetch(fileOrWebDAV.url, {
        headers: fileOrWebDAV.client.getHeaders()
      });
      
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      
      const fallbackBlob = await response.blob();
      file = new File([fallbackBlob], fileOrWebDAV.name);
      
      console.log(`[LibarchiveProcessor] Download complete.`);
    }
    
    console.log(`[ArchiveProcessor] Starting to process file: ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)`);
    
    console.time('[ArchiveProcessor] Archive.open()');
    const archive = await Archive.open(file);
    console.timeEnd('[ArchiveProcessor] Archive.open()');
    
    console.time('[ArchiveProcessor] archive.getFilesObject()');
    const filesObj = await archive.getFilesObject();
    console.timeEnd('[ArchiveProcessor] archive.getFilesObject()');
    
    console.time('[ArchiveProcessor] Flatten & Sort');
    const filesArray = this._flattenFiles(filesObj);
    
    this.images = [];
    this.prepackedThumbsData.clear();
    
    filesArray.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
    
    for (const item of filesArray) {
      const filename = item.path;
      const compressedFile = item.compressedFile;
      if (filename.match(/\.(jpg|jpeg|png|webp|gif)$/i)) {
        if (filename.includes('__MACOSX')) continue;
        
        if (filename.includes('.thumbs/')) {
          const basename = filename.split('/').pop();
          this.prepackedThumbsData.set(basename, compressedFile);
        } else {
          this.images.push({ 
            name: filename, 
            compressedFile: compressedFile, 
            extractedFile: null, 
            url: null 
          });
        }
      }
    }
    
    console.timeEnd('[ArchiveProcessor] Flatten & Sort');
    console.log(`[ArchiveProcessor] Found ${this.images.length} images.`);
    
    this.startBackgroundExtraction();
    return this.images.length;
  }

  _flattenFiles(obj, path = '') {
    let result = [];
    for (const [key, value] of Object.entries(obj)) {
      const fullPath = path ? `${path}/${key}` : key;
      if (value && typeof value.extract === 'function') {
        result.push({ path: fullPath, compressedFile: value });
      } else if (typeof value === 'object' && value !== null) {
        result = result.concat(this._flattenFiles(value, fullPath));
      }
    }
    return result;
  }

  setWorkIndex(index) {
    if (index >= 0 && index < this.images.length) {
      this.workIndex = index;
    }
  }

  async startBackgroundExtraction() {
    if (this.isProcessingLoop) return;
    this.isProcessingLoop = true;
    
    while (this.totalExtracted < this.images.length && this.isProcessingLoop) {
      const currentObj = this.images[this.workIndex];
      
      if (!currentObj.extractedFile) {
        try {
          const t0 = performance.now();
          const fileObj = await currentObj.compressedFile.extract();
          const t1 = performance.now();
          console.log(`[Worker] Extracted [${this.workIndex}] ${currentObj.name} in ${(t1 - t0).toFixed(2)}ms`);
          
          currentObj.extractedFile = fileObj;
          currentObj.url = URL.createObjectURL(fileObj);
          this.totalExtracted++;
          
          if (this.onFileExtracted) {
            this.onFileExtracted(this.workIndex);
          }
        } catch (e) {
          console.error('Failed to extract file:', currentObj.name, e);
          currentObj.extractedFile = 'failed';
          this.totalExtracted++;
        }
      }
      
      this.workIndex++;
      if (this.workIndex >= this.images.length) {
        this.workIndex = 0;
      }
    }
    
    this.isProcessingLoop = false;
  }

  async getImage(index) {
    if (index < 0 || index >= this.images.length) return null;
    
    const imgInfo = this.images[index];
    if (!imgInfo.url) {
      return null;
    }
    
    if (this.imageCache.has(index)) {
      return this.imageCache.get(index);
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

  async getThumbnailUrl(index) {
    if (index < 0 || index >= this.images.length) return null;
    
    const imgInfo = this.images[index];
    const basename = imgInfo.name.split('/').pop();
    
    if (this.prepackedThumbsData.has(basename)) {
      const compressedThumb = this.prepackedThumbsData.get(basename);
      if (!compressedThumb._cachedUrl) {
         try {
           const file = await compressedThumb.extract();
           compressedThumb._cachedUrl = URL.createObjectURL(file);
         } catch (e) {
           return imgInfo.url;
         }
      }
      return compressedThumb._cachedUrl;
    }
    
    return imgInfo.url;
  }

  cleanup() {
    this.isProcessingLoop = false;
    this.imageCache.clear();
    for (const img of this.images) {
      if (img.url) URL.revokeObjectURL(img.url);
    }
    for (const thumb of this.prepackedThumbsData.values()) {
      if (thumb._cachedUrl) URL.revokeObjectURL(thumb._cachedUrl);
    }
    this.prepackedThumbsData.clear();
    this.images = [];
    this.totalExtracted = 0;
    this.workIndex = 0;
  }
}
