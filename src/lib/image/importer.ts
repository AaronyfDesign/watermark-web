import { decodePreview } from './decode'
import type { LoadedPhoto } from './decode'

/** Owns pending jobs only. The recipient owns accepted photos and must release them. */
export class PhotoImporter {
  private version = 0
  private controller?: AbortController
  constructor(private readonly decode = decodePreview) {}

  cancel() {
    this.version += 1
    this.controller?.abort()
  }

  async load(file: File, callbacks: {
    start: (id: number) => void
    success: (id: number, photo: LoadedPhoto) => void
    failure: (id: number, message: string) => void
  }) {
    this.cancel()
    const id = this.version
    const controller = new AbortController()
    this.controller = controller
    callbacks.start(id)
    try {
      const photo = await this.decode(file, controller.signal)
      if (id !== this.version || controller.signal.aborted) photo.release()
      else callbacks.success(id, photo)
    } catch (error) {
      if (id === this.version && !controller.signal.aborted) {
        callbacks.failure(id, error instanceof Error ? error.message : '图片加载失败，请重试。')
      }
    }
  }
}
