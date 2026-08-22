export class ViewerCore {
  constructor(processor, uiCallbacks) {
    this.processor = processor;
    this.callbacks = uiCallbacks;
    this.currentPage = 0;
    this.totalPages = 0;
    this.isRTL = true;
    this.isDoublePage = false;
  }

  loadBook(pageCount) {
    this.totalPages = pageCount;
    this.currentPage = 0;
    this.updateUI();
  }

  nextPage() {
    const step = this.isDoublePage ? 2 : 1;
    if (this.currentPage + step < this.totalPages) {
      this.currentPage += step;
      this.updateUI();
    }
  }

  prevPage() {
    const step = this.isDoublePage ? 2 : 1;
    if (this.currentPage - step >= 0) {
      this.currentPage -= step;
      this.updateUI();
    }
  }

  setPage(index) {
    if (index >= 0 && index < this.totalPages) {
      // Ensure we jump to an even page if in double page mode?
      // For simplicity, just set it.
      this.currentPage = index;
      if (this.isDoublePage && this.currentPage % 2 !== 0 && this.currentPage > 0) {
        // Adjust for double page viewing alignment (optional logic, skip for now)
      }
      this.updateUI();
    }
  }

  toggleDirection() {
    this.isRTL = !this.isRTL;
    this.updateUI();
  }

  toggleMode() {
    this.isDoublePage = !this.isDoublePage;
    this.updateUI();
  }

  updateUI() {
    if (this.totalPages === 0) return;

    this.callbacks.onRender({
      currentPage: this.currentPage + 1,
      totalPages: this.totalPages,
      pageIndex: this.currentPage,
      isRTL: this.isRTL,
      isDoublePage: this.isDoublePage
    });
  }
}
