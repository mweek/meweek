"""Спільне для всіх скриптів: робоча папка фільму, сценарій, розклад слів, поділ на субтитри.

Робоча папка фільму береться зі змінної VID (або поточна папка). У ній лежать:
  config.json, script.py, plan.py, record.js  — пише агент;
  rec/ voice/ ui/ out/ sheets/                — створюють скрипти.
Моделі й віртуальне середовище Python — у VID_TOOLS (типово ~/.cache/product-video).
"""
import difflib
import hashlib
import importlib.util
import json
import os
import re
from pathlib import Path

import numpy as np

VID = Path(os.environ.get('VID', '.')).resolve()
TOOLS = Path(os.environ.get('VID_TOOLS', Path.home() / '.cache' / 'product-video')).resolve()
MODELS = TOOLS / 'models'

FPS = 60
W_, H_ = 2560, 1440            # розмір фільму
VW, VH, BAR = 1600, 780, 42    # сторінка під час запису і висота шапки вікна
SW, SHT = 1600 / .9, 1000.     # «сцена» 16:9: вікно з полями, унизу місце для субтитрів
OX, OY = (SW - VW) / 2, 34.    # де на сцені стоїть вікно


def _load(name):
    path = VID / f'{name}.py'
    if not path.exists():
        raise SystemExit(f'немає {path}')
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def read_json(path, default=None):
    path = Path(path)
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else default


def write_json(path, data):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')


CFG = read_json(VID / 'config.json', {})
LANG = CFG.get('lang', 'ru')
LINES = _load('script').LINES  # [(код, текст диктора з позначками |, текст субтитра або None)]
VOICE = read_json(VID / 'voice' / 'lines.json', {})  # код → {file, dur, words}
TEXT = {k: t for k, t, _ in LINES}
CAPTION = {k: (t.replace('|', '') if c is None else c) for k, t, c in LINES}


def norm(s):
    return re.sub(r'[\W_]', '', s.lower().replace('ё', 'е'))


def key(s):
    return hashlib.md5(s.encode()).hexdigest()[:12]


def tokens(text):
    return [w for w in text.replace('|', ' | ').split() if w == '|' or norm(w)]


def dur(k):
    if k not in VOICE:
        raise SystemExit(f'немає голосу для репліки {k}: спершу voice.py say, потім voice.py check')
    return VOICE[k]['dur']


def word_times(k):
    """Коли починається кожне слово сценарію (за розпізнаним записом)."""
    dur(k)
    v = VOICE[k]
    words = [w for w in tokens(TEXT[k]) if w != '|']
    a, b = [norm(w) for w in words], [norm(w[0]) for w in v['words']]
    t = [None] * len(a)
    for m in difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks():
        for i in range(m.size):
            t[m.a + i] = v['words'][m.b + i][1]
    length = np.cumsum([0] + [len(x) + 1 for x in a])
    known = [(0, 0. if t[0] is None else t[0])]
    known += [(i, x) for i, x in enumerate(t) if x is not None and i] + [(len(a), v['dur'])]
    xs, ys = [length[i] for i, _ in known], [x for _, x in known]
    return words, [float(x) if x is not None else float(np.interp(length[i], xs, ys)) for i, x in enumerate(t)]


def marks(k):
    """Час кожної позначки | у репліці: у цю мить курсор має бути на місці."""
    _, t = word_times(k)
    out, i = [], 0
    for w in tokens(TEXT[k]):
        if w == '|':
            out.append(t[min(i, len(t) - 1)])
        else:
            i += 1
    return out


def word(k, prefix):
    words, t = word_times(k)
    for w, x in zip(words, t):
        if norm(w).startswith(norm(prefix)):
            return x
    raise SystemExit(f'немає слова «{prefix}» у репліці {k}')


SMALL = {'и', 'или', 'а', 'что', 'но', 'і', 'й', 'або', 'що', 'та', '—', 'and', 'or', 'but', 'that'}


def chunks(k, limit=62):
    """Субтитри: короткі фрази з часом появи; не рве після прийменників."""
    text = CAPTION[k]
    if not text:
        return []
    words, t = word_times(k)
    parts = []
    for sentence in re.findall(r'[^.?!]+[.?!]+»?(?:\s|$)|.+$', text):
        ws = sentence.split()
        n = len(' '.join(ws))
        q = int(np.ceil(n / limit))
        while q > 1:
            best = None
            for i in range(1, len(ws)):
                left = len(' '.join(ws[:i]))
                penalty = abs(left - n / q)
                if re.search(r'[,:;]$', ws[i - 1]):
                    penalty -= 14
                elif ws[i] in SMALL:
                    penalty -= 9
                if len(norm(ws[i - 1])) <= 3 and not re.search(r'[,:;]$', ws[i - 1]):
                    penalty += 40
                if left > limit:
                    penalty += 60
                if best is None or penalty < best[0]:
                    best = (penalty, i)
            i = best[1]
            parts.append(ws[:i])
            ws = ws[i:]
            n = len(' '.join(ws))
            q = int(np.ceil(n / limit))
        if parts and len(' '.join(ws)) < 14 and len(' '.join(parts[-1] + ws)) <= limit + 4:
            parts[-1] = parts[-1] + ws
        else:
            parts.append(ws)
    out, i, a = [], 0, [norm(x) for x in words]
    for p in parts:
        first = next((norm(x) for x in p if norm(x)), '')
        j = next((q for q in range(i, len(a)) if a[q] == first), min(i, len(a) - 1))
        out.append((t[j] if out else 0., ' '.join(p)))
        i = j + 1
    return out


def speech_bounds(y, sr):
    """Де в записі починається й закінчується мова (відліки)."""
    import librosa
    e = librosa.feature.rms(y=y, frame_length=1024, hop_length=256)[0]
    on = np.where(e > max(.006, e.max() * .03))[0]
    if not len(on):
        raise SystemExit('у записі тиша')
    return max(0, on[0] * 256 - int(.05 * sr)), min(len(y), on[-1] * 256 + int(.16 * sr))


def bgr(hex_color):
    h = hex_color.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (4, 2, 0))


COLORS = {'bg': '#1E4D3A', 'text': '#FFFFFF', 'muted': '#CFE9DC', 'accent': '#8FE0B8', 'ring': '#1F8A5B', 'bar': '#22261F',
          **CFG.get('colors', {})}
CHAPTERS = CFG.get('chapters', [])
CARDS = CFG.get('cards', {})
