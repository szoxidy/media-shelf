"""Prepare OFL reader fonts from public font sources; never reads ebook content."""
import argparse
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument('--serif', type=Path, required=True)
parser.add_argument('--sans', type=Path, required=True)
parser.add_argument('--wenkai', type=Path, required=True)
parser.add_argument('--fonttools-path', type=Path)
args = parser.parse_args()
if args.fonttools_path:
    sys.path.insert(0, str(args.fonttools_path.resolve()))
from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parent.parent
output = root / 'src/assets/fonts'
output.mkdir(parents=True, exist_ok=True)
work = root / 'output/font-preparation'
work.mkdir(parents=True, exist_ok=True)
characters = set(range(0x20, 0x100)) | set(range(0x2000, 0x2070)) | set(range(0x3000, 0x3100)) | set(range(0xFF00, 0xFFF0))
for lead in range(0xA1, 0xF8):
    for trail in range(0xA1, 0xFF):
        try:
            characters.add(ord(bytes([lead, trail]).decode('gb2312')))
        except UnicodeDecodeError:
            pass  # Unassigned GB2312 positions.

def reduce_font(font):
    options = subset.Options()
    options.hinting = True
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=characters)
    subsetter.subset(font)
    return font

fonts = {'serif': TTFont(args.serif), 'sans': TTFont(args.sans)}
with tempfile.TemporaryDirectory(prefix='wenkai-', dir=work) as temp:
    assert Path(temp).resolve().is_relative_to(work.resolve())
    parts = []
    with tarfile.open(args.wenkai) as archive:
        for entry in archive.getmembers():
            if not (entry.name.endswith('.woff2') and 'regular' in entry.name):
                continue
            font = TTFont(io.BytesIO(archive.extractfile(entry).read()))
            if not characters.intersection(font.getBestCmap()):
                continue
            font = reduce_font(font)
            font.flavor = None
            target = Path(temp) / f'{len(parts)}.ttf'
            font.save(target)
            parts.append(str(target))
    fonts['wenkai'] = Merger().merge(parts)

summary = []
for key, font in fonts.items():
    font = reduce_font(font)
    family = f'Shelf Reader {key.title()}'
    for name in font['name'].names:
        if name.nameID in (1, 3, 4, 6, 16, 21):
            value = family.replace(' ', '') if name.nameID == 6 else family
            name.string = value.encode(name.getEncoding())
    font.flavor = 'woff2'
    target = output / f'reader-{key}.woff2'
    font.save(target)
    summary.append({'font': key, 'bytes': target.stat().st_size, 'characters': len(font.getBestCmap()), 'variable': 'fvar' in font})
(root / 'output/checks/reader-fonts.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
print(json.dumps(summary))
