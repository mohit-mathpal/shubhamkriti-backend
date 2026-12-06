import { ImageStorage } from '../../src/features/catalogue/image-storage.service.js';
export class MemoryImages extends ImageStorage {
  readonly images = new Map<string, Buffer>();
  async put(key: string, data: Buffer) {
    this.images.set(key, data);
  }
  async get(key: string) {
    return this.images.get(key) ?? null;
  }
  async exists(key: string) {
    return this.images.has(key);
  }
  async remove(key: string) {
    this.images.delete(key);
  }
  async keysBefore(_date: Date) {
    return [...this.images.keys()];
  }
}
