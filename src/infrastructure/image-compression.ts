export async function compressImageFile(file: File, maxWidth = 420, quality = .84) {
  if (!/^image\/(?:webp|png|jpeg)$/.test(file.type)) throw Error('封面仅支持 PNG、JPG 或 WebP 图片。')
  if (typeof Image === 'undefined' || typeof document === 'undefined') throw Error('当前浏览器无法处理封面图片。')
  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(Error('图片读取失败，请重试。'))
    reader.onerror = () => reject(Error('图片读取失败，请重试。'))
    reader.readAsDataURL(file)
  })
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image()
    element.onload = () => resolve(element)
    element.onerror = () => reject(Error('图片无法打开，请更换后重试。'))
    element.src = source
  })
  const ratio = Math.min(1, maxWidth / image.naturalWidth)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
  const context = canvas.getContext('2d')
  if (!context) throw Error('当前浏览器无法处理封面图片。')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', quality)
}
