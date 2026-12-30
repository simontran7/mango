// An image scaled down to fit its box. A click switches between that and full size.

export class ImageView {
  private readonly img = document.createElement("img");

  constructor(
    private readonly host: HTMLElement,
    url: string,
    alt: string,
    onError: () => void,
  ) {
    this.img.alt = alt;
    this.img.draggable = false;
    this.img.addEventListener("error", onError);
    this.img.addEventListener("click", (e) => this.toggleZoom(e));
    // The box may have been resized since the pointer last came by.
    for (const event of ["load", "mouseenter"]) this.img.addEventListener(event, () => this.updateZoomable());
    this.img.src = url;
    host.replaceChildren(this.img);
    host.scrollTo(0, 0);
  }

  destroy(): void {
    this.img.remove();
  }

  /** Notes whether the image is drawn smaller than it is, so a click has something to do. */
  private updateZoomable(): boolean {
    return this.img.classList.toggle("zoomable", this.img.naturalWidth > this.img.clientWidth + 1);
  }

  private toggleZoom(e: MouseEvent): void {
    if (this.img.classList.contains("full")) {
      this.img.classList.remove("full");
      this.updateZoomable();
    } else if (this.updateZoomable()) {
      this.zoomAt(e.clientX, e.clientY);
    }
  }

  /** Shows the image at full size, keeping the point at `x`, `y` where it is. */
  private zoomAt(x: number, y: number): void {
    const before = this.img.getBoundingClientRect();
    this.img.classList.add("full");
    const after = this.img.getBoundingClientRect();
    const scale = after.width / before.width;
    this.host.scrollBy(after.left + (x - before.left) * scale - x, after.top + (y - before.top) * scale - y);
  }
}
