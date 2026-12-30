const encoder = new TextEncoder()

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function u16le(value: number) {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setUint16(0, value, true)
  return bytes
}

function u32le(value: number) {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, true)
  return bytes
}

export function createStoreZip(entries: ReadonlyArray<readonly [string, Uint8Array | string]>): Uint8Array<ArrayBuffer> {
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const [name, raw] of entries) {
    const nameBytes = encoder.encode(name)
    const data = typeof raw === 'string' ? encoder.encode(raw) : raw
    const checksum = crc32(data)
    const local = new Uint8Array(30 + nameBytes.length + data.length)
    local.set(u32le(0x04034b50), 0)
    local.set(u16le(20), 4)
    local.set(u16le(0x800), 6)
    local.set(u32le(checksum), 14)
    local.set(u32le(data.length), 18)
    local.set(u32le(data.length), 22)
    local.set(u16le(nameBytes.length), 26)
    local.set(nameBytes, 30)
    local.set(data, 30 + nameBytes.length)

    const central = new Uint8Array(46 + nameBytes.length)
    central.set(u32le(0x02014b50), 0)
    central.set(u16le(20), 4)
    central.set(u16le(20), 6)
    central.set(u16le(0x800), 8)
    central.set(u32le(checksum), 16)
    central.set(u32le(data.length), 20)
    central.set(u32le(data.length), 24)
    central.set(u16le(nameBytes.length), 28)
    central.set(u32le(offset), 42)
    central.set(nameBytes, 46)

    locals.push(local)
    centrals.push(central)
    offset += local.length
  }
  const centralOffset = offset
  const centralSize = centrals.reduce((sum, item) => sum + item.length, 0)
  const end = new Uint8Array(22)
  end.set(u32le(0x06054b50), 0)
  end.set(u16le(entries.length), 8)
  end.set(u16le(entries.length), 10)
  end.set(u32le(centralSize), 12)
  end.set(u32le(centralOffset), 16)

  const total = centralOffset + centralSize + end.length
  const out = new Uint8Array(new ArrayBuffer(total))
  let cursor = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, cursor)
    cursor += part.length
  }
  return out
}

export function createTestEpubBytes(options: {
  title: string
  creator?: string
  publisher?: string
  description?: string
  chapters?: Array<{ id: string; href: string; title: string; body: string }>
  coverBytes?: Uint8Array
  fillerSize?: number
}): Uint8Array<ArrayBuffer> {
  const chapters = options.chapters ?? [
    { id: 'chapter1', href: 'chapter1.xhtml', title: '第一章', body: '<h1 id="first">第一章</h1><p>这是一段用于回归测试的中文正文内容。</p>' },
  ]
  const manifestItems = [
    ...chapters.map(ch => `<item id="${ch.id}" href="${ch.href}" media-type="application/xhtml+xml"/>`),
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    ...(options.coverBytes ? ['<item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>'] : []),
  ].join('')
  const spineItems = chapters.map(ch => `<itemref idref="${ch.id}"/>`).join('')
  const navPoints = chapters.map((ch, i) =>
    `<navPoint id="${ch.id}" playOrder="${i + 1}"><navLabel><text>${ch.title}</text></navLabel><content src="${ch.href}"/></navPoint>`,
  ).join('')
  const entries: Array<[string, Uint8Array | string]> = [
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ['OEBPS/content.opf', `<?xml version="1.0"?><package version="2.0" unique-identifier="id" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">test-ebook</dc:identifier><dc:title>${options.title}</dc:title>${options.creator ? `<dc:creator>${options.creator}</dc:creator>` : ''}${options.publisher ? `<dc:publisher>${options.publisher}</dc:publisher>` : ''}${options.description ? `<dc:description>${options.description}</dc:description>` : ''}<dc:language>zh-CN</dc:language></metadata><manifest>${manifestItems}</manifest><spine toc="ncx">${spineItems}</spine></package>`],
    ['OEBPS/toc.ncx', `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="test-ebook"/></head><docTitle><text>${options.title}</text></docTitle><navMap>${navPoints}</navMap></ncx>`],
    ...chapters.map(ch => [
      `OEBPS/${ch.href}`,
      `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${ch.title}</title></head><body>${ch.body}</body></html>`,
    ] as [string, string]),
  ]
  if (options.coverBytes) entries.push(['OEBPS/cover.jpg', options.coverBytes])
  if (options.fillerSize) entries.push(['large.bin', new Uint8Array(options.fillerSize)])
  return createStoreZip(entries)
}

export function createTestMobiBytes(options: {
  title: string
  creator?: string
  publisher?: string
  description?: string
  published?: string
  html?: string
  encryption?: number
  coverBytes?: Uint8Array
}): Uint8Array<ArrayBuffer> {
  const titleBytes = encoder.encode(options.title)
  const htmlBytes = encoder.encode(options.html ?? '<html><body><h1>第一章</h1><p>这是一本测试用 MOBI 电子书。</p><mbp:pagebreak/><h1>第二章</h1><p>第二章正文内容。</p></body></html>')

  const exthRecords: Uint8Array[] = []
  const pushExthText = (type: number, value: string | undefined) => {
    if (!value) return
    const data = encoder.encode(value)
    const rec = new Uint8Array(8 + data.length)
    const view = new DataView(rec.buffer)
    view.setUint32(0, type, false)
    view.setUint32(4, rec.length, false)
    rec.set(data, 8)
    exthRecords.push(rec)
  }
  const pushExthUint32 = (type: number, value: number) => {
    const rec = new Uint8Array(12)
    const view = new DataView(rec.buffer)
    view.setUint32(0, type, false)
    view.setUint32(4, 12, false)
    view.setUint32(8, value, false)
    exthRecords.push(rec)
  }

  pushExthText(503, options.title)
  pushExthText(100, options.creator)
  pushExthText(101, options.publisher)
  pushExthText(103, options.description)
  pushExthText(106, options.published)
  if (options.coverBytes) pushExthUint32(201, 0)

  const exthBodyLen = exthRecords.reduce((sum, r) => sum + r.length, 0)
  const exthLen = 12 + exthBodyLen
  const exthPad = (4 - (exthLen % 4)) % 4
  const exthTotal = exthLen + exthPad
  const mobiHeaderLen = 232
  const titleOffset = 16 + mobiHeaderLen + exthTotal
  const record0 = new Uint8Array(titleOffset + titleBytes.length + 2)
  const r0 = new DataView(record0.buffer)

  // PalmDOC header (16 bytes)
  r0.setUint16(0, 1, false) // compression = 1 (none)
  r0.setUint32(4, htmlBytes.length, false) // text length
  r0.setUint16(8, 1, false) // numTextRecords = 1
  r0.setUint16(10, Math.max(4096, htmlBytes.length), false)
  r0.setUint16(12, options.encryption ?? 0, false)

  // MOBI header (232 bytes at offset 16)
  record0.set(encoder.encode('MOBI'), 16)
  r0.setUint32(20, mobiHeaderLen, false)
  r0.setUint32(24, 2, false) // Mobipocket Book
  r0.setUint32(28, 65001, false) // UTF-8
  r0.setUint32(32, 0x12345678, false)
  r0.setUint32(36, 6, false) // MOBI version 6
  r0.setUint32(84, titleOffset, false)
  r0.setUint32(88, titleBytes.length, false)
  r0.setUint8(94, 8)
  r0.setUint8(95, 4) // zh-CN
  r0.setUint32(108, 2, false) // resourceStart = record 2
  r0.setUint32(128, 0x40, false) // has EXTH
  r0.setUint32(240, 0, false) // trailingFlags = 0
  r0.setUint32(244, 0xffffffff, false) // no INDX

  // EXTH header at offset 248
  const exthStart = 16 + mobiHeaderLen
  record0.set(encoder.encode('EXTH'), exthStart)
  r0.setUint32(exthStart + 4, exthTotal, false)
  r0.setUint32(exthStart + 8, exthRecords.length, false)
  let exthCursor = exthStart + 12
  for (const rec of exthRecords) {
    record0.set(rec, exthCursor)
    exthCursor += rec.length
  }
  record0.set(titleBytes, titleOffset)

  const records: Uint8Array[] = [record0, htmlBytes]
  if (options.coverBytes) records.push(options.coverBytes)

  const headerSize = 78 + records.length * 8 + 2
  const totalSize = headerSize + records.reduce((sum, r) => sum + r.length, 0)
  const out = new Uint8Array(new ArrayBuffer(totalSize))
  const view = new DataView(out.buffer)
  out.set(encoder.encode('TestMobi').subarray(0, 31), 0)
  out.set(encoder.encode('BOOKMOBI'), 60)
  view.setUint16(76, records.length, false)

  let dataOffset = headerSize
  for (let i = 0; i < records.length; i++) {
    view.setUint32(78 + i * 8, dataOffset, false)
    out.set(records[i], dataOffset)
    dataOffset += records[i].length
  }
  return out
}
