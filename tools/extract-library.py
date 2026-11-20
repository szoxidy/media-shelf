"""Read ebook metadata/covers; never copy ebook files into the web project."""
import argparse
import hashlib
import html
import io
import json
import posixpath
import re
import struct
import zipfile
from pathlib import Path
from urllib.parse import unquote
from xml.etree import ElementTree as ET

from PIL import Image, ImageOps, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
NS = {'c': 'urn:oasis:names:tc:opendocument:xmlns:container', 'o': 'http://www.idpf.org/2007/opf', 'd': 'http://purl.org/dc/elements/1.1/'}


def plain(value):
    value = re.sub(r'<[^>]*>', ' ', value or '')
    value = html.unescape(value)
    return re.sub(r'\s+', ' ', value).strip()


def fallback_name(file):
    title = re.split(r'\s*[（(]', file.stem, maxsplit=1)[0].strip()
    title = re.sub(r'^\[[^]]+\]\s*', '', title)
    return title.replace('_', ' ').strip()


def epub_metadata(file):
    with zipfile.ZipFile(file) as archive:
        container = ET.fromstring(archive.read('META-INF/container.xml'))
        opf_path = container.find('.//c:rootfile', NS).attrib['full-path']
        opf = ET.fromstring(archive.read(opf_path))
        metadata = opf.find('o:metadata', NS)
        if metadata is None:
            raise ValueError('Missing OPF metadata')
        text = lambda name: plain(' / '.join(''.join(element.itertext()) for element in metadata.findall('d:' + name, NS)))
        manifest = opf.findall('o:manifest/o:item', NS)
        cover_id = next((meta.get('content') for meta in metadata.findall('o:meta', NS) if meta.get('name') == 'cover'), None)
        cover = next((item for item in manifest if item.get('id') == cover_id or 'cover-image' in item.get('properties', '').split()), None)
        if cover is None:
            cover = next((item for item in manifest if 'cover' in (item.get('id', '') + item.get('href', '')).lower() and item.get('media-type', '').startswith('image/')), None)
        image = None
        if cover is not None:
            image_path = posixpath.normpath(posixpath.join(posixpath.dirname(opf_path), unquote(cover.attrib['href'])))
            image = archive.read(image_path)
        return {'title': text('title'), 'creator': text('creator'), 'summary': text('description')[:700], 'publisher': text('publisher'), 'year': (re.search(r'\d{4}', text('date')) or [''])[0]}, image


def pdf_metadata(file):
    from pypdf import PdfReader
    import pypdfium2 as pdfium
    pdf = PdfReader(file)
    info = pdf.metadata or {}
    document = pdfium.PdfDocument(str(file))
    page = document[0]
    bitmap = page.render(scale=min(1.5, 900 / page.get_width()))
    image = bitmap.to_pil()
    buffer = io.BytesIO()
    image.save(buffer, format='PNG')
    bitmap.close()
    page.close()
    document.close()
    title = plain(str(info.get('/Title', '')))
    if not title or re.search(r'\.pdf$|Microsoft Word|^untitled|^[A-Z0-9_ .-]{8,}$', title, re.I):
        title = fallback_name(file)
    return {'title': title, 'creator': plain(str(info.get('/Author', ''))), 'summary': '', 'publisher': '', 'year': ''}, buffer.getvalue()


def mobi_cover(file):
    data = file.read_bytes()
    count = struct.unpack_from('>H', data, 76)[0]
    offsets = [struct.unpack_from('>I', data, 78 + i * 8)[0] for i in range(count)] + [len(data)]
    record = data[offsets[0]:offsets[1]]
    mobi = record.find(b'MOBI')
    exth = record.find(b'EXTH')
    if mobi < 0 or exth < 0:
        return None
    first_image = struct.unpack_from('>I', record, mobi + 92)[0]
    pointer = exth + 12
    for _ in range(struct.unpack_from('>I', record, exth + 8)[0]):
        record_type, length = struct.unpack_from('>II', record, pointer)
        if length < 8 or pointer + length > len(record):
            raise ValueError('Invalid MOBI EXTH record')
        if record_type == 201:
            cover = first_image + int.from_bytes(record[pointer + 8:pointer + length], 'big')
            if cover < count:
                return data[offsets[cover]:offsets[cover + 1]]
        pointer += length
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('directory', type=Path)
    args = parser.parse_args()
    if not args.directory.is_dir():
        raise SystemExit('Book directory does not exist')
    covers = ROOT / 'public/covers'
    covers.mkdir(parents=True, exist_ok=True)
    output = ROOT / 'output'
    output.mkdir(exist_ok=True)
    items, inventory, errors = [], [], []
    seen = set()
    for file in sorted(args.directory.rglob('*')):
        if not file.is_file() or file.suffix.lower() not in {'.epub', '.pdf', '.mobi'}:
            continue
        metadata, image, source = {'title': fallback_name(file), 'creator': '', 'summary': '', 'publisher': '', 'year': ''}, None, '文件名，信息待核实'
        try:
            if file.suffix.lower() == '.epub':
                metadata, image = epub_metadata(file)
                source = '电子书内嵌元数据'
            elif file.suffix.lower() == '.pdf':
                metadata, image = pdf_metadata(file)
                source = 'PDF 元数据 / 首页'
            elif file.suffix.lower() == '.mobi':
                image = mobi_cover(file)
                source = 'MOBI 文件名 / 内嵌封面'
        except Exception as error:
            errors.append({'file': file.name, 'error': type(error).__name__ + ': ' + str(error)[:160]})
        metadata['title'] = metadata['title'] or fallback_name(file)
        identity = metadata['title'] + '|' + metadata['creator'] + '|' + metadata['publisher']
        identifier = 'book-' + hashlib.sha256(identity.encode()).hexdigest()[:14]
        if identifier in seen:
            inventory.append({'filename': file.name, 'id': identifier, 'duplicateMetadata': True})
            continue
        seen.add(identifier)
        item = {'id': identifier, 'kind': 'book', 'status': 'unmarked', **{key: value for key, value in metadata.items() if value}, 'tags': [], 'metadataSource': source}
        if image:
            try:
                with Image.open(io.BytesIO(image)) as original:
                    thumbnail = ImageOps.exif_transpose(original).convert('RGBA')
                    thumbnail.thumbnail((600, 850))
                    thumbnail.save(covers / f'{identifier}.webp', 'WEBP', quality=85)
                item['cover'] = f'/covers/{identifier}.webp'
            except Exception as error:
                errors.append({'file': file.name, 'error': 'Cover: ' + str(error)[:120]})
        items.append(item)
        inventory.append({'filename': file.name, 'id': identifier, 'bytes': file.stat().st_size, 'format': file.suffix, 'hasCover': bool(item.get('cover')), 'metadataSource': source})
    (output / 'library-extracted.json').write_text(json.dumps({'items': items}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    (output / 'library-inventory.json').write_text(json.dumps({'files': inventory, 'errors': errors}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    tiles = []
    for item in items:
        tile = Image.new('RGB', (170, 250), '#eff1f2')
        if item.get('cover'):
            with Image.open(ROOT / 'public' / item['cover'].lstrip('/')) as image:
                thumbnail = ImageOps.contain(image, (150, 215))
                tile.paste(thumbnail, ((170-thumbnail.width)//2, 5))
        ImageDraw.Draw(tile).text((10, 226), item['id'][-8:], fill='#263534')
        tiles.append(tile)
    sheet = Image.new('RGB', (170*7, 250*((len(tiles)+6)//7)), '#ffffff')
    for i, tile in enumerate(tiles):
        sheet.paste(tile, ((i%7)*170, (i//7)*250))
    sheet.save(output / 'cover-contact-sheet.jpg', quality=88)
    print(json.dumps({'files': len(inventory), 'items': len(items), 'covers': sum(bool(item.get('cover')) for item in items), 'errors': errors, 'metadata': [{'id': item['id'], 'title': item['title'], 'creator': item.get('creator', ''), 'summaryChars': len(item.get('summary', '')), 'cover': bool(item.get('cover'))} for item in items]}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
