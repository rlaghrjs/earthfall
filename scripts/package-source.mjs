import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
// 출력은 public 아래에 두고, 모든 ZIP을 제외해 출력 파일이 다시 포함되지 않게 한다.
const dest = path.resolve('public/earthfall-source.zip');
fs.mkdirSync('public', { recursive: true });
const code = `
import pathlib
import zipfile

root = pathlib.Path.cwd()
excluded_dirs = {'node_modules', '.git', 'dist', '.sites-runtime', '.openai'}

with zipfile.ZipFile(${JSON.stringify(dest)}, 'w', zipfile.ZIP_DEFLATED) as archive:
    for file in root.rglob('*'):
        relative_path = file.relative_to(root)
        if not file.is_file() or excluded_dirs.intersection(relative_path.parts):
            continue
        if file.name.startswith('.env') or file.suffix in {'.zip', '.tsbuildinfo'}:
            continue
        if file.name == '.sites-checkout':
            continue
        archive.write(file, pathlib.Path('earthfall') / relative_path)
`;
execFileSync('python3', ['-c', code]);
console.log('Source archive ready:', dest);
