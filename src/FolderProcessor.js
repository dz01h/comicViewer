export class FolderProcessor {
  constructor() {
    this.images = []; // [{ name, path, file? }]
    this.isWebDAV = false;
    this.client = null;
    this.webdavUrlBase = '';
    this.onFileExtracted = null;
    this.onDownloadStart = null;
    this.blobUrls = new Map();
  }

  async processFile(folderInfo) {
    this.cleanup();
    
    this.isWebDAV = !!folderInfo.isWebDAV;
    const supportedExts = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp', 'gif'];
    
    if (this.isWebDAV) {
      this.client = folderInfo.client;
      this.webdavUrlBase = folderInfo.urlBase; 
      
      const contents = await this.client.getDirectoryContents(folderInfo.path);
      for (const item of contents) {
        if (item.type === 'file') {
          const ext = item.basename.split('.').pop().toLowerCase();
          if (supportedExts.includes(ext)) {
            let itemPath = item.filename;
            if (!itemPath.startsWith('/')) itemPath = '/' + itemPath;
            this.images.push({
              name: item.basename,
              path: itemPath,
              url: this.webdavUrlBase + itemPath
            });
          }
        }
      }
    } else {
      // Local files
      const files = folderInfo.files; // Array of File objects
      for (const file of files) {
        const ext = file.name.split('.').pop().toLowerCase();
        if (supportedExts.includes(ext)) {
          this.images.push({
            name: file.name,
            file: file
          });
        }
      }
    }

    // Natural sort by name
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    this.images.sort((a, b) => collator.compare(a.name, b.name));

    return this.images.length;
  }

  setWorkIndex(index) {
    // For folders, we could implement prefetching here if desired.
  }

  async getImage(index) {
    if (index < 0 || index >= this.images.length) return null;
    
    if (this.blobUrls.has(index)) {
      return this._loadImage(this.blobUrls.get(index));
    }
    
    const item = this.images[index];
    let blobUrl;
    
    if (this.isWebDAV) {
      const response = await fetch(item.url, { headers: this.client.getHeaders() });
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const blob = await response.blob();
      blobUrl = URL.createObjectURL(blob);
    } else {
      blobUrl = URL.createObjectURL(item.file);
    }
    
    this.blobUrls.set(index, blobUrl);
    
    // Simulate background extraction event so thumbnail UI updates
    if (this.onFileExtracted) {
      setTimeout(() => this.onFileExtracted(index), 0);
    }
    
    return this._loadImage(blobUrl);
  }

  async getThumbnailUrl(index) {
    if (index < 0 || index >= this.images.length) return null;
    
    if (this.blobUrls.has(index)) {
      return this.blobUrls.get(index);
    }
    
    // Fetch lazily for thumbnails
    const item = this.images[index];
    let blobUrl;
    if (this.isWebDAV) {
       const response = await fetch(item.url, { headers: this.client.getHeaders() });
       const blob = await response.blob();
       blobUrl = URL.createObjectURL(blob);
    } else {
       blobUrl = URL.createObjectURL(item.file);
    }
    this.blobUrls.set(index, blobUrl);
    return blobUrl;
  }

  _loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = url;
    });
  }

  cleanup() {
    for (const url of this.blobUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.blobUrls.clear();
    this.images = [];
  }
}
