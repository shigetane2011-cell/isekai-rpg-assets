#!/usr/bin/env python3
"""data/backgrounds.json に載っている絵から、画面で使う大きさの絵を作る。

使い方: python3 tools/make-images.py        まだ無いものだけ作る
        python3 tools/make-images.py --all  全部作り直す
新しい絵は、リポジトリ直下に置いて backgrounds.json に足してから実行する。Pillow が必要。

- backgrounds  { id, file, label }  画面用（img/wide、幅は最大2048）と札用（img/thumb、480×300）。wide と thumb の欄は、このスクリプトが書き足す
- heroes       { id, file, label }  主人公の後ろ姿。縦長の札用（img/hero、480×720）
- faces        { id, file, label }  脇役の顔。顔のまわりを正方形に切り抜く（img/face、256×256）。
                                    切り抜く所を変えたいときは "crop": [中心の横%, 中心の縦%, 一辺%] を足す
"""
import json
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIST = os.path.join(ROOT, 'data/backgrounds.json')
FACE_CROP = [53, 39, 78]


def save(im, path, quality=80):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.save(path, quality=quality, optimize=True, progressive=True)
    return f'{os.path.getsize(path) // 1024}KB'


def crop_to(im, ratio, at=0.45):
    """横:縦 = ratio に切り抜く。縦に余る分は、at の割合だけ上から落とす。"""
    w, h = im.size
    if w / h > ratio:
        cw = int(h * ratio)
        left = (w - cw) // 2
        return im.crop((left, 0, left + cw, h))
    ch = int(w / ratio)
    top = int((h - ch) * at)
    return im.crop((0, top, w, top + ch))


def crop_face(im, box):
    w, h = im.size
    x, y, size = (v / 100 for v in box)
    side = min(w, h) * size
    left = min(max(0, w * x - side / 2), w - side)
    top = min(max(0, h * y - side / 2), h - side)
    return im.crop(tuple(round(v) for v in (left, top, left + side, top + side)))


def main():
    redo = '--all' in sys.argv
    with open(LIST, encoding='utf-8') as f:
        data = json.load(f)

    def todo(*paths):
        return redo or not all(os.path.exists(os.path.join(ROOT, p)) for p in paths)

    def read(item):
        return Image.open(os.path.join(ROOT, item['file'])).convert('RGB')

    for b in data['backgrounds']:
        b['wide'] = f"img/wide/{b['id']}.jpg"
        b['thumb'] = f"img/thumb/{b['id']}.jpg"
        if not todo(b['wide'], b['thumb']):
            continue
        im = read(b)
        big = im.copy()
        big.thumbnail((2048, 2048), Image.LANCZOS)
        a = save(big, os.path.join(ROOT, b['wide']))
        c = save(crop_to(im, 16 / 10).resize((480, 300), Image.LANCZOS), os.path.join(ROOT, b['thumb']))
        print(f"{b['id']}: {a} / {c}")
    for x in data.get('heroes', []):
        path = f"img/hero/{x['id']}.jpg"
        if todo(path):
            print(f"{x['id']}: {save(crop_to(read(x), 2 / 3).resize((480, 720), Image.LANCZOS), os.path.join(ROOT, path))}")
    for x in data.get('faces', []):
        path = f"img/face/{x['id']}.jpg"
        if todo(path):
            print(f"{x['id']}: {save(crop_face(read(x), x.get('crop', FACE_CROP)).resize((256, 256), Image.LANCZOS), os.path.join(ROOT, path), 82)}")
    with open(LIST, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')


if __name__ == '__main__':
    main()
