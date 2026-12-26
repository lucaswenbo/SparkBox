"""Check the actual installable archive: the toolkit can log errors and exit zero."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

manifest = json.loads(Path('src/manifest.json').read_text())
rpk = Path('dist') / f"{manifest['package']}.debug.{manifest['versionName']}.rpk"
assert rpk.is_file(), f'Missing RPK: {rpk}'
with ZipFile(rpk) as package:
    assert package.testzip() is None, 'RPK archive CRC check failed'
    packed = json.loads(package.read('manifest.json'))
    assert packed['versionCode'] == manifest['versionCode']
    assert any(f['name'] == 'system.alarm' for f in packed['features'])
    assert 'pages/agenda' in packed['router']['pages']
    entries = package.namelist()
    assert len([p for p in entries if p.startswith('pages/') and p.endswith('.jsc')]) == len(manifest['router']['pages'])
    for route, config in manifest['router']['pages'].items():
        assert len(package.read(f"{route}/{config['component']}.jsc")) > 512
    assert package.read('META-INF/CERT'), 'Missing signature metadata'
sha = hashlib.sha256(rpk.read_bytes()).hexdigest()
Path('dist/SHA256SUMS.txt').write_text(f'{sha}  {rpk.name}\n')
print(f'Verified {rpk}: {rpk.stat().st_size} bytes, {len(manifest["router"]["pages"])} JSC pages')
print(f'SHA256 {sha}')
