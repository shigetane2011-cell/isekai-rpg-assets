#!/usr/bin/env python3
"""data/backgrounds.json に載っている絵から、画面用（幅は最大2048）と札用（480×300）を作る。

使い方: python3 tools/make-images.py        まだ無いものだけ作る
        python3 tools/make-images.py --all  全部作り直す
新しい絵は、リポジトリ直下に置いて backgrounds.json に { id, file, label } を足してから実行する。
wide と thumb の欄は、このスクリプトが書き足す。Pillow が必要。
"""
import json
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIST = os.path.join(ROOT, 'data/backgrounds.json')


def main():
    redo = '--all' in sys.argv
    with open(LIST, encoding='utf-8') as f:
        data = json.load(f)
    for b in data['backgrounds']:
        b['wide'] = f"img/wide/{b['id']}.jpg"
        b['thumb'] = f"img/thumb/{b['id']}.jpg"
        wide, thumb = os.path.join(ROOT, b['wide']), os.path.join(ROOT, b['thumb'])
        if not redo and os.path.exists(wide) and os.path.exists(thumb):
            continue
        os.makedirs(os.path.dirname(wide), exist_ok=True)
        os.makedirs(os.path.dirname(thumb), exist_ok=True)
        im = Image.open(os.path.join(ROOT, b['file'])).convert('RGB')
        big = im.copy()
        big.thumbnail((2048, 2048), Image.LANCZOS)
        big.save(wide, quality=80, optimize=True, progressive=True)
        # 札は 16:10。少し上寄りで切り抜く
        w, h = im.size
        ch = min(h, int(w * 10 / 16))
        top = int((h - ch) * 0.45)
        im.crop((0, top, w, top + ch)).resize((480, 300), Image.LANCZOS).save(thumb, quality=80, optimize=True, progressive=True)
        print(f"{b['id']}: {os.path.getsize(wide) // 1024}KB / {os.path.getsize(thumb) // 1024}KB")
    with open(LIST, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')


if __name__ == '__main__':
    main()
